/**
 *
 * Copyright (c) 2025-2026 Analog Devices, Inc.
 *
 * Licensed under the Apache License, Version 2.0 (the "License");
 * you may not use this file except in compliance with the License.
 *
 * Unless required by applicable law or agreed to in writing, software
 * distributed under the License is distributed on an "AS IS" BASIS,
 * WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
 * See the License for the specific language governing permissions and
 * limitations under the License.
 *
 */
import { execFileSync } from "node:child_process";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";

export const BUILD_TIMEOUT_MS = 600000;
export const PKG_TIMEOUT_MS = 300000;
export const AI_BUILD_TIMEOUT_MS = 900000;
export const VALIDATE_TIMEOUT_MS = 120000;
export const BUILD_TEST_TIMEOUT_MS = 0;

// `cfsutil validate config` reports this when it cannot load the SoC data model
// the .cfsconfig declares. It is only a warning and the command still exits 0,
// but it means the run fell back to schema checking alone — see validateConfig.
const DATA_MODEL_UNAVAILABLE = "data-model-unavailable";

export const LOCAL_PACKAGE_TIMEOUT_MS = 600000;
const LOCAL_BUILD_METADATA = "local";
const NO_PACKAGES_TO_DELETE = "No local packages found matching pattern";
const LOWER_BOUND_RANGE = /^(?:\^|~|>=)(\S+)$/;
const PINNABLE_LOWER_BOUND = /^(\d+\.\d+\.(?:\d+-(?:[0-9A-Za-z-]+\.)*)?)(\d+)$/;
const RECIPE_REQUIREMENT = /self\.requires\(\s*["']([^/"']+)\/([^"']+)["']/g;
const REQUIREMENT_STUB =
  'from conan import ConanFile\n\n\nclass Stub(ConanFile):\n    package_id_unknown_mode = "unrelated_mode"\n';

/**
 * Pins a `^`, `~` or `>=` range to the builds of its lower bound, by
 * incrementing the bound's last number: `^2.5.1-b.1` becomes
 * `>=2.5.1-b.1 <2.5.1-b.2`. Other versions are unchanged. The reasons are in
 * `tests/README.md` under "Dependency reconcile".
 */
function pinnedRange({ name, version }: DeclaredPackage): string {
  const lowerBound = LOWER_BOUND_RANGE.exec(version)?.[1];
  if (lowerBound === undefined) {
    return version;
  }
  const pinnable = PINNABLE_LOWER_BOUND.exec(lowerBound);
  if (pinnable === null) {
    throw new Error(
      `Cannot pin ${name}/${version}: the lower bound must be a full ` +
        "version ending in a dot-separated number, such as 2.5.0 or " +
        "2.5.1-b.1.",
    );
  }
  const [, head, last] = pinnable;
  return `>=${lowerBound} <${head}${Number(last) + 1}`;
}

interface DeclaredPackage {
  name: string;
  version: string;
}

interface LocalRecipe {
  directory: string;
  name: string;
  original?: DeclaredPackage;
}

// `cfsutil validate` emits one of two JSON shapes on stdout: the report below
// when validation actually ran, or CfsUtilError when the command could not run
// at all (e.g. the path holds no .cfs directory).
interface ValidateDiagnostic {
  severity?: string;
  ruleId?: string;
  message?: string;
  instancePath?: string;
}

interface ValidateConfigReport {
  valid?: boolean;
  results?: {
    path?: string;
    valid?: boolean;
    diagnostics?: ValidateDiagnostic[];
  }[];
}

interface DependencyStatus {
  name: string;
  requiredVersion?: string;
  installedVersion?: string;
  status?: string;
  reasonCode?: string;
}

interface DependencyReport {
  manifestPath: string;
  valid?: boolean;
  packages: DependencyStatus[];
}

interface DependencyManifest {
  packages: DeclaredPackage[];
}

interface CfsUtilRecovery {
  suggestion?: string;
  run?: string;
}

interface CfsUtilError {
  level?: string;
  msg?: string;
  recovery?: CfsUtilRecovery;
}

interface CfsConfigProjects {
  Projects?: { AIModels?: { Enabled?: string | boolean }[] }[];
}

export interface BuildConfig {
  runBuild: boolean;
  cfsUtil: string | undefined;
  buildWorkspaceLocation: string;
}

// Found, built and installed at most once per test process, then shared by
// every service instance: each build test creates its own WorkspaceBuildService.
let localRecipes: LocalRecipe[] | Error | undefined;
const localPackages = new Map<string, DeclaredPackage | Error>();

export class WorkspaceBuildService {
  private readonly validatedWorkspaces = new Set<string>();
  private readonly reconciledWorkspaces = new Set<string>();

  /**
   * Reads the build-test environment configuration (`CFS_RUN_BUILD`,
   * `CFS_UTIL_CMD`, `CFS_BUILD_WORKSPACE_DIR`).
   *
   * @param defaultWorkspaceLocation - Fallback workspace location (the plugin's
   *   in-repo `data` dir) used when `CFS_BUILD_WORKSPACE_DIR` is not set.
   */
  public static getBuildConfig(defaultWorkspaceLocation: string): BuildConfig {
    return {
      runBuild: process.env.CFS_RUN_BUILD === "true",
      cfsUtil: process.env.CFS_UTIL_CMD,
      buildWorkspaceLocation:
        process.env.CFS_BUILD_WORKSPACE_DIR || defaultWorkspaceLocation,
    };
  }

  /**
   * Guard for the `before()` hook: fails fast with a clear message if the build
   * test is enabled but no cfsutil command was configured, rather than an
   * opaque `execFileSync` error deep in the first test case.
   */
  public static assertBuildEnabled(cfsUtil: string | undefined): void {
    if (!cfsUtil) {
      throw new Error(
        "CFS_RUN_BUILD=true but CFS_UTIL_CMD is not set. " +
          'Set CFS_UTIL_CMD to the cfsutil command (e.g. "cfsutil").',
      );
    }
  }

  /**
   * Installs the packages the generated workspace declares, without building.
   *
   * Call this after `generateWorkspace` but before code generation whenever the
   * generated output depends on an installed package. The Zephyr `boardDts`
   * input is the case that matters: it is parsed from the *installed* Zephyr
   * package, so if code generation runs first it can read the board devicetree
   * of whatever Zephyr happens to be installed — a stale or simply different
   * version — and the overlay is then generated from the wrong board. The
   * reconcile inside `buildProject` runs too late to repair that, since the
   * overlay already exists by then.
   *
   * Safe to call before `buildProject`: a workspace is reconciled once per
   * service instance, so `buildProject` skips the second pass and keeps owning
   * the contract for callers that don't need this ordering.
   *
   * Also schema-validates the generated config here, which is the earliest
   * point it can be checked meaningfully (see `validateConfig`).
   *
   * @param cfsUtil - The resolved cfsutil command.
   * @param workspaceDir - Absolute path to the generated workspace directory.
   */
  public prepareDependencies(cfsUtil: string, workspaceDir: string): void {
    this.reconcileDependencies(cfsUtil, workspaceDir);
    this.validateConfig(cfsUtil, workspaceDir);
  }

  /**
   * Reconciles the installed CFS packages to match the workspace's generated
   * `.cfsdependencies`, schema-validates the generated config (see
   * `validateConfig`), compiles any declared AI model into source (see
   * `ensureAiSources`), then compiles the project via
   * `cfsutil tasks run build`. The reconcile is described in
   * `tests/README.md` under "Dependency reconcile". Uses an argument array
   * (no shell on Linux/CI, a shell on Windows for the `.cmd`) so paths with
   * spaces are passed literally, and inherits stdio so the real toolchain
   * error surfaces on failure. Prints labeled markers so parallel
   * (`mocha --parallel`) runs stay traceable.
   *
   * @param cfsUtil - The resolved cfsutil command.
   * @param workspaceDir - Absolute path to the generated workspace directory.
   * @param projectPath - Absolute path to the project to build.
   */
  public buildProject(
    cfsUtil: string,
    workspaceDir: string,
    projectPath: string,
  ): void {
    this.reconcileDependencies(cfsUtil, workspaceDir);
    this.validateConfig(cfsUtil, workspaceDir);
    this.ensureAiSources(cfsUtil, workspaceDir);
    const label = workspaceDir.split(/[\\/]/).filter(Boolean).pop();
    console.log(`[build:start] ${label}`);
    execFileSync(cfsUtil, ["tasks", "run", "build", "-w", projectPath], {
      cwd: workspaceDir,
      stdio: "inherit",
      timeout: BUILD_TIMEOUT_MS,
      shell: process.platform === "win32",
    });
    console.log(`[build:ok] ${label}`);
  }

  /**
   * Checks the generated `.cfsconfig` against the CFS schema with
   * `cfsutil validate config`, closing the gap the file-shape assertions leave:
   * a config that is well-formed JSON with every expected file present can
   * still violate the schema, which is how such defects have reached releases
   * before — found by hand rather than by this suite.
   *
   * Runs *after* the reconcile, not before it. The validator resolves the SoC
   * data model from an installed package, and when it cannot it does not fail —
   * it reports a `data-model-unavailable` warning, exits 0 and has checked the
   * schema alone. Validating before the reconcile would therefore check against
   * whichever packages the previous test happened to leave installed, silently
   * weakening the check. Running afterwards costs nothing extra: the build
   * needs those packages regardless, and this still runs before code generation
   * and long before the compile.
   *
   * Validated once per workspace (`prepareDependencies` and `buildProject` both
   * call it) because code generation only reads the config and never rewrites
   * it, so a second run would re-check identical bytes. Only a *successful*
   * check is remembered: caching a rejection would let a retry of the same
   * workspace skip the validator and pass on the same invalid config.
   *
   * @param cfsUtil - The resolved cfsutil command.
   * @param workspaceDir - Absolute path to the generated workspace directory.
   */
  private validateConfig(cfsUtil: string, workspaceDir: string): void {
    const resolved = path.resolve(workspaceDir);
    if (this.validatedWorkspaces.has(resolved)) {
      return;
    }

    const label = path.basename(resolved);
    // Not every workspace plugin emits a .cfsconfig - a library plugin such as
    // msdk-single-core-library-generate deliberately ships none. There is
    // nothing to schema-check in that case, and cfsutil treats the absence as a
    // hard error, so skip rather than fail. The reconcile has already proven
    // the .cfs directory itself exists, since it reads .cfsdependencies there.
    if (this.findCfsConfig(resolved) === undefined) {
      this.validatedWorkspaces.add(resolved);
      console.log(`[validate:config] ${label} skipped — no .cfsconfig`);
      return;
    }

    const { stdout, failed } = this.runValidate(cfsUtil, [
      "validate",
      "config",
      "-w",
      resolved,
      "-f",
      "json",
    ]);
    const report = this.parseValidateJson<ValidateConfigReport & CfsUtilError>(
      stdout,
    );
    if (report === undefined) {
      throw new Error(this.validationFailure(label, [], stdout));
    }

    const diagnostics = (report.results ?? []).flatMap(
      (result) => result.diagnostics ?? [],
    );
    const problems = this.describeCommandError(report).concat(
      diagnostics
        .filter((diagnostic) => diagnostic.severity !== "warning")
        .map((diagnostic) => this.describeDiagnostic(diagnostic)),
    );

    // A report that omits `valid` is the error shape, not a pass: fail closed.
    // Marked validated only past this point, so a rejection is never cached:
    // a retry of the same workspace must re-run the validator, not skip it.
    if (failed || !report.valid || problems.length > 0) {
      throw new Error(this.validationFailure(label, problems, stdout));
    }
    this.validatedWorkspaces.add(resolved);

    for (const diagnostic of diagnostics) {
      console.log(
        `[validate:config] ${label} warn — ${this.describeDiagnostic(diagnostic)}`,
      );
    }
    if (
      diagnostics.some(
        (diagnostic) => diagnostic.ruleId === DATA_MODEL_UNAVAILABLE,
      )
    ) {
      console.log(
        `[validate:config] ${label} degraded — schema only, the declared SoC data model did not load`,
      );
    }
    console.log(`[validate:config] ${label} ok`);
  }

  /**
   * Runs a `cfsutil validate` subcommand, separating a validation verdict from
   * a failure to run at all. A non-zero exit is a verdict and is returned with
   * the JSON payload cfsutil writes to stdout; anything without an exit status
   * (spawn failure, timeout) is re-thrown, since that is a broken environment
   * rather than an invalid workspace.
   */
  private runValidate(
    cfsUtil: string,
    args: string[],
  ): { stdout: string; failed: boolean } {
    try {
      return {
        stdout: execFileSync(cfsUtil, args, {
          stdio: "pipe",
          timeout: VALIDATE_TIMEOUT_MS,
          shell: process.platform === "win32",
          encoding: "utf-8",
        }),
        failed: false,
      };
    } catch (error) {
      const execError = error as { status?: number | null; stdout?: string };
      if (typeof execError.status !== "number") {
        throw error;
      }
      return { stdout: execError.stdout ?? "", failed: true };
    }
  }

  private parseValidateJson<T>(stdout: string): T | undefined {
    try {
      return JSON.parse(stdout) as T;
    } catch {
      return undefined;
    }
  }

  private describeCommandError(report: CfsUtilError): string[] {
    if (report.msg === undefined) {
      return [];
    }
    const described = [`${report.level ?? "ERROR"}: ${report.msg}`];
    const recovery: CfsUtilRecovery = report.recovery ?? {};
    if (recovery.suggestion !== undefined) {
      described.push(`Suggestion: ${recovery.suggestion}`);
    }
    return described;
  }

  private describeDiagnostic(diagnostic: ValidateDiagnostic): string {
    const origin = [diagnostic.severity, diagnostic.ruleId]
      .filter(Boolean)
      .join("/");
    const where =
      diagnostic.instancePath === undefined || diagnostic.instancePath === ""
        ? ""
        : ` at ${diagnostic.instancePath}`;
    return `${origin}${where}: ${diagnostic.message}`;
  }

  private validationFailure(
    label: string,
    problems: string[],
    stdout: string,
  ): string {
    const detail =
      problems.length > 0 ? problems : [stdout.trim() || "(no output)"];
    return [`cfsutil validate config rejected ${label}:`, ...detail].join(
      "\n  ",
    );
  }

  /**
   * Build-test-only: compiles the workspace's declared AI models into C/C++
   * sources with `cfsutil ai build`, the step the plugin API cannot perform.
   *
   * Generating a workspace is two steps in every product path — the plugin
   * emits its files, then cfsutil's AI backend turns each declared `.tflite`
   * into source (`src/adi_tflm/*` for the `tflm` backend).
   * Both the IDE (workspace creation and System
   * Planner) and `cfsutil generate` run the pair; the harness calls only the
   * plugin, so without this the generated `aimodels.mk` points `-I`/`VPATH` at
   * a directory nobody created and the compile fails on a missing
   * `adi_tflm.hpp`. Applicability mirrors the product: run only when some
   * project declares a model that is not explicitly disabled. Opt-in to the
   * build path (codegen validation keeps asserting the plugin's own output,
   * which must not include these files) and cheap for every other plugin,
   * which returns on the model check.
   */
  private ensureAiSources(cfsUtil: string, workspaceDir: string): void {
    const configPath = this.findCfsConfig(workspaceDir);
    if (configPath === undefined || !this.declaresEnabledAiModel(configPath)) {
      return;
    }

    console.log(`[ai:build] ${path.basename(workspaceDir)}`);
    execFileSync(cfsUtil, ["ai", "build", "--config", configPath], {
      cwd: workspaceDir,
      stdio: "inherit",
      timeout: AI_BUILD_TIMEOUT_MS,
      shell: process.platform === "win32",
    });
  }

  private findCfsConfig(workspaceDir: string): string | undefined {
    const configDir = path.join(workspaceDir, ".cfs");
    try {
      const match = readdirSync(configDir).find((entry) =>
        entry.endsWith(".cfsconfig"),
      );
      return match === undefined ? undefined : path.join(configDir, match);
    } catch {
      return undefined;
    }
  }

  private declaresEnabledAiModel(configPath: string): boolean {
    let config: CfsConfigProjects;
    try {
      config = JSON.parse(
        readFileSync(configPath, "utf-8"),
      ) as CfsConfigProjects;
    } catch (error) {
      // A workspace always generates a parseable .cfsconfig, so a malformed one
      // is a real defect. Swallowing it here would re-mask exactly the class of
      // gap this method exists to close.
      throw new Error(
        `Failed to read or parse ${configPath}: ${(error as Error).message}`,
      );
    }

    return (config.Projects ?? []).some((project) =>
      (project.AIModels ?? []).some(
        (model) => String(model.Enabled).toLowerCase() !== "false",
      ),
    );
  }

  private reconcileDependencies(cfsUtil: string, workspaceDir: string): void {
    const resolved = path.resolve(workspaceDir);
    if (this.reconciledWorkspaces.has(resolved)) {
      return;
    }

    const recipes = this.findLocalRecipes(cfsUtil, resolved);
    const [rootRecipe, ...packageRecipes] = recipes;
    const localNames = new Set(recipes.map((recipe) => recipe.name));
    this.ensureLocalPackage(
      cfsUtil,
      resolved,
      rootRecipe,
      this.rootLocalVersion(),
    );
    const manifests = this.findDependencyManifests(resolved);
    const declared = manifests.flatMap(
      (manifestPath) => this.readManifest(manifestPath).packages,
    );
    const builtNames = new Set(
      this.builtLocalPackages().map((local) => local.name),
    );
    const declaredRecipes = packageRecipes.filter((recipe) =>
      declared.some((pkg) => pkg.name === recipe.name),
    );
    const pending = declaredRecipes.filter(
      (recipe) => !builtNames.has(recipe.name),
    );
    const declaredNames = new Set([
      ...builtNames,
      ...declared.map((pkg) => pkg.name),
    ]);
    const pinnedDir = this.writePinnedCopies(resolved, manifests);
    try {
      // cfsutil fails outright on a declared package it can find neither
      // installed nor published, so the check waits for any local build that
      // is still pending. Such a reconcile installs anyway, and the
      // re-validation below covers everything.
      let pinnedReports =
        pending.length > 0
          ? []
          : this.validateDependencies(cfsUtil, ["-w", pinnedDir]);
      const unmet = pinnedReports.flatMap((report) =>
        report.packages.filter((pkg) => pkg.status !== "installed"),
      );
      this.assertLocalBuildsSatisfy(resolved, unmet);
      const undeclared = this.listInstalledPackages(cfsUtil).filter(
        (pkg) => !declaredNames.has(pkg.name),
      );
      if (unmet.length > 0 || undeclared.length > 0 || pending.length > 0) {
        this.removeUndeclaredPackages(cfsUtil, declaredNames);

        for (const pkg of unmet) {
          console.log(`[deps:install] ${pkg.name}/${pkg.requiredVersion}`);
        }
        const installDir = this.writePinnedCopies(
          resolved,
          manifests,
          localNames,
        );
        try {
          for (const manifestPath of this.findDependencyManifests(installDir)) {
            this.runPackageCommand(cfsUtil, [
              "pkg",
              "install",
              manifestPath,
              "--acceptLicense",
            ]);
          }
        } finally {
          rmSync(installDir, { recursive: true, force: true });
        }
        for (const recipe of declaredRecipes) {
          this.ensureLocalPackage(
            cfsUtil,
            resolved,
            recipe,
            this.declaredLocalVersion(recipe, declared),
          );
        }

        pinnedReports = this.validateDependencies(cfsUtil, ["-w", pinnedDir]);
        const failures = pinnedReports
          .flatMap((report) => report.packages)
          .filter((pkg) => pkg.status !== "installed");
        if (failures.length > 0) {
          throw new Error(
            [
              `cfsutil validate dependencies rejected ${path.basename(resolved)} after install, pinned to the lower bounds:`,
              ...failures.map((pkg) => this.describeDependency(pkg)),
            ].join("\n  "),
          );
        }
        for (const local of this.builtLocalPackages()) {
          this.assertLocalPackageInstalled(cfsUtil, local);
        }
      }

      const versions = new Set([
        ...this.builtLocalPackages().map(
          (local) => `${local.name}/${local.version}`,
        ),
        ...pinnedReports.flatMap((report) =>
          report.packages.map((pkg) => `${pkg.name}/${pkg.installedVersion}`),
        ),
      ]);
      console.log(
        `[deps:installed] ${path.basename(resolved)} ${[...versions].join(" ")}`,
      );
    } finally {
      rmSync(pinnedDir, { recursive: true, force: true });
    }
    this.reconciledWorkspaces.add(resolved);
  }

  /**
   * Lists the workspace's dependency manifests the way
   * `cfsutil validate dependencies -w` finds them: `.cfs/.cfsdependencies` at
   * the workspace root and in each folder directly inside it.
   */
  private findDependencyManifests(workspaceDir: string): string[] {
    const folders = readdirSync(workspaceDir)
      .sort()
      .map((name) => path.join(workspaceDir, name));
    return [workspaceDir, ...folders]
      .map((folder) => path.join(folder, ".cfs", ".cfsdependencies"))
      .filter((manifestPath) => existsSync(manifestPath));
  }

  private readManifest(manifestPath: string): DependencyManifest {
    return JSON.parse(
      readFileSync(manifestPath, "utf-8"),
    ) as DependencyManifest;
  }

  /**
   * Copies the workspace's dependency manifests into a temporary folder laid
   * out like the workspace, with each lower-bound range pinned to its bound
   * (see `pinnedRange`), so that cfsutil's own validation and installs hold
   * every dependency to the release the branch targets.
   *
   * The templates stay the only list of versions: a lower bound that is not
   * raised for a new release holds that dependency on the older release.
   * Packages named in `omit` are left out, and a manifest left with no
   * packages is not written. The caller deletes the copy.
   */
  private writePinnedCopies(
    workspaceDir: string,
    manifests: string[],
    omit = new Set<string>(),
  ): string {
    const copyDir = mkdtempSync(
      path.join(path.dirname(workspaceDir), "cfs-pinned-"),
    );
    try {
      const marker = path.join(".cfs", ".cfsworkspace");
      mkdirSync(path.join(copyDir, ".cfs"));
      copyFileSync(path.join(workspaceDir, marker), path.join(copyDir, marker));
      for (const manifestPath of manifests) {
        const manifest = this.readManifest(manifestPath);
        manifest.packages = manifest.packages
          .filter((pkg) => !omit.has(pkg.name))
          .map((pkg) => ({ ...pkg, version: pinnedRange(pkg) }));
        if (manifest.packages.length === 0) {
          continue;
        }
        const target = path.join(
          copyDir,
          path.relative(workspaceDir, manifestPath),
        );
        mkdirSync(path.dirname(target), { recursive: true });
        writeFileSync(target, JSON.stringify(manifest, null, 2));
      }
      return copyDir;
    } catch (error) {
      rmSync(copyDir, { recursive: true, force: true });
      throw error;
    }
  }

  /**
   * Packages this repo's plugins from `plugins/dist` with one of the repo's
   * Conan recipes (the root `conanfile.py`, or one under `packages/`), the same
   * way its publish workflow does, and installs the result with
   * `cfsutil pkg install --tar`. Runs at most once per recipe and test process:
   * the root recipe on the first reconcile, any other on the first reconcile
   * whose manifests declare its package, so only build tests pay for it.
   *
   * The build reads files from the installed package rather than from the
   * repo (for example `cfsutil ai build` looks up `cfsai/backends/*.ini` across
   * installed packages), so without this every build would run against the
   * last published build instead of the plugins under test. The root build is
   * versioned `<package.json version>+local`, any other
   * `<declared lower bound>+local`, so logs show which one was used.
   * `export-pkg` resolves the recipe's requirements although the package does
   * not depend on them, and the temporary Conan home has no remotes, so an
   * empty recipe stands in for each requirement at its lower bound. Like the
   * CFS recipes it declares `package_id_unknown_mode = "unrelated_mode"`:
   * without it Conan folds the requirement into the package ID, and
   * `pkg install` then rejects the package against the real requirement.
   * `cache save` stores only the package itself, and
   * `pkg install --tar`, which uses no remote, then resolves the real
   * requirement against what the reconcile has just installed.
   * A failure is remembered and re-thrown for every later build test, since a
   * branch that cannot package its own plugins is broken. When the process
   * exits, including on SIGINT or SIGTERM, the local build is uninstalled and
   * deleted from the CFS cache, and the build installed before the run started
   * (if any) is reinstalled, so the IDE goes back to the developer's own
   * plugins. Other packages are left as the last reconcile installed them. A
   * `+local` build left by a killed run is removed instead, since it cannot be
   * reinstalled.
   */
  private ensureLocalPackage(
    cfsUtil: string,
    workspaceDir: string,
    recipe: LocalRecipe,
    version: string,
  ): DeclaredPackage {
    let local = localPackages.get(recipe.name);
    if (local === undefined) {
      try {
        local = this.installLocalPackage(
          cfsUtil,
          workspaceDir,
          recipe,
          version,
        );
      } catch (error) {
        local = error as Error;
      }
      localPackages.set(recipe.name, local);
    }
    if (local instanceof Error) {
      throw local;
    }
    return local;
  }

  private installLocalPackage(
    cfsUtil: string,
    workspaceDir: string,
    recipe: LocalRecipe,
    version: string,
  ): DeclaredPackage {
    if (!existsSync(path.resolve("plugins", "dist"))) {
      throw new Error(
        "plugins/dist is missing: run `yarn build` before the build tests.",
      );
    }
    const { name } = recipe;
    const reference = `${name}/${version}`;

    return this.withConan(workspaceDir, (runConan, workDir) => {
      runConan(["profile", "detect", "--exist-ok"]);
      this.exportRequirementStubs(runConan, workDir, recipe.directory);
      console.log(`[deps:local] packaging ${reference} from plugins/dist`);
      runConan([
        "export-pkg",
        recipe.directory,
        "--version",
        version,
        "--skip-binaries",
        "--output-folder",
        path.join(workDir, "out"),
      ]);
      const tarball = path.join(workDir, `${name}.tgz`);
      runConan([
        "cache",
        "save",
        "--no-source",
        "--file",
        tarball,
        `${reference}:*`,
      ]);

      const previous = this.listInstalledPackages(cfsUtil).find(
        (pkg) => pkg.name === name,
      );
      const replaced =
        recipe.original !== undefined && !this.isLocalBuild(recipe.original)
          ? recipe.original
          : undefined;
      const installed = { name, version };
      process.once("exit", () => {
        this.restoreReplacedPackage(cfsUtil, installed, replaced);
      });
      process.once("SIGINT", () => process.exit(130));
      process.once("SIGTERM", () => process.exit(143));
      if (previous !== undefined) {
        if (!this.tryUninstallPackage(cfsUtil, name)) {
          throw new Error(
            `Cannot replace ${name}/${previous.version}: another installed package requires it.`,
          );
        }
        if (this.isLocalBuild(previous)) {
          this.tryDeletePackage(cfsUtil, `${name}/${previous.version}`);
        }
      }
      this.tryDeletePackage(cfsUtil, reference);
      this.runPackageCommand(cfsUtil, ["pkg", "install", "--tar", tarball]);
      this.assertLocalPackageInstalled(cfsUtil, installed);
      console.log(`[deps:local] installed ${reference}`);
      return installed;
    });
  }

  private exportRequirementStubs(
    runConan: (args: string[]) => string,
    workDir: string,
    directory: string,
  ): void {
    const source = readFileSync(
      path.resolve(directory, "conanfile.py"),
      "utf-8",
    );
    const requirements = [...source.matchAll(RECIPE_REQUIREMENT)];
    if (requirements.length === 0) {
      return;
    }
    const stubDir = path.join(workDir, "stub");
    mkdirSync(stubDir);
    writeFileSync(path.join(stubDir, "conanfile.py"), REQUIREMENT_STUB);
    for (const [, name, range] of requirements) {
      const lowerBound = range
        .replace(/^\[/, "")
        .split(/[\s,\]]/)[0]
        .replace(/^[~^>=]+/, "");
      runConan(["export", stubDir, "--name", name, "--version", lowerBound]);
    }
  }

  /**
   * Lists this repo's Conan recipes, the root `conanfile.py` first and then one
   * per folder under `packages/`, with each package's name and the version
   * installed when the test process started, which is the one the exit hook
   * reinstalls. Done once per test process.
   */
  private findLocalRecipes(
    cfsUtil: string,
    workspaceDir: string,
  ): LocalRecipe[] {
    if (localRecipes === undefined) {
      try {
        localRecipes = this.inspectLocalRecipes(cfsUtil, workspaceDir);
      } catch (error) {
        localRecipes = error as Error;
      }
    }
    if (localRecipes instanceof Error) {
      throw localRecipes;
    }
    return localRecipes;
  }

  private inspectLocalRecipes(
    cfsUtil: string,
    workspaceDir: string,
  ): LocalRecipe[] {
    const packagesDir = path.resolve("packages");
    const directories = [
      ".",
      ...(existsSync(packagesDir)
        ? readdirSync(packagesDir)
            .map((entry) => path.join("packages", entry))
            .filter((directory) =>
              existsSync(path.resolve(directory, "conanfile.py")),
            )
        : []),
    ];
    const installed = this.listInstalledPackages(cfsUtil);
    return this.withConan(workspaceDir, (runConan) =>
      directories.map((directory) => {
        const { name } = JSON.parse(
          runConan(["inspect", directory, "--format", "json"]),
        ) as { name: string };
        return {
          directory,
          name,
          original: installed.find((pkg) => pkg.name === name),
        };
      }),
    );
  }

  private withConan<T>(
    workspaceDir: string,
    use: (runConan: (args: string[]) => string, workDir: string) => T,
  ): T {
    const workDir = mkdtempSync(
      path.join(path.dirname(workspaceDir), "cfs-local-pkg-"),
    );
    try {
      const conan = this.resolveConan();
      const conanEnv = {
        ...process.env,
        CONAN_HOME: path.join(workDir, "conan"),
      };
      return use(
        (args) =>
          execFileSync(conan, args, {
            cwd: path.resolve("."),
            env: conanEnv,
            stdio: ["ignore", "pipe", "inherit"],
            timeout: LOCAL_PACKAGE_TIMEOUT_MS,
            encoding: "utf-8",
          }),
        workDir,
      );
    } finally {
      rmSync(workDir, { recursive: true, force: true });
    }
  }

  private rootLocalVersion(): string {
    const { version } = JSON.parse(
      readFileSync(path.resolve("package.json"), "utf-8"),
    ) as { version: string };
    return `${version}+${LOCAL_BUILD_METADATA}`;
  }

  private declaredLocalVersion(
    recipe: LocalRecipe,
    declared: DeclaredPackage[],
  ): string {
    const pkg = declared.find((candidate) => candidate.name === recipe.name);
    const requiredVersion = pkg === undefined ? "" : pkg.version;
    const lowerBound = LOWER_BOUND_RANGE.exec(requiredVersion)?.[1];
    if (lowerBound === undefined) {
      throw new Error(
        `${recipe.name} is built from ${recipe.directory}, so manifests must declare it with a caret, tilde or >= range, not "${requiredVersion}".`,
      );
    }
    return `${lowerBound}+${LOCAL_BUILD_METADATA}`;
  }

  private assertLocalBuildsSatisfy(
    workspaceDir: string,
    declared: DependencyStatus[],
  ): void {
    const builtNames = new Set(
      this.builtLocalPackages().map((local) => local.name),
    );
    const rejected = declared.filter(
      (pkg) => builtNames.has(pkg.name) && pkg.status !== "installed",
    );
    if (rejected.length > 0) {
      throw new Error(
        [
          `${path.basename(workspaceDir)} declares a version the local build does not satisfy:`,
          ...rejected.map((pkg) => this.describeDependency(pkg)),
        ].join("\n  "),
      );
    }
  }

  private builtLocalPackages(): DeclaredPackage[] {
    return [...localPackages.values()].filter(
      (local): local is DeclaredPackage => !(local instanceof Error),
    );
  }

  private restoreReplacedPackage(
    cfsUtil: string,
    local: DeclaredPackage,
    replaced: DeclaredPackage | undefined,
  ): void {
    const reference = `${local.name}/${local.version}`;
    try {
      if (
        this.isPackageInstalled(cfsUtil, local) &&
        !this.tryUninstallPackage(cfsUtil, local.name)
      ) {
        throw new Error("another installed package requires it");
      }
    } catch (error) {
      console.error(
        `[deps:local] could not uninstall ${reference}: ${(error as Error).message}`,
      );
      return;
    }
    if (replaced !== undefined) {
      const original = `${replaced.name}/${replaced.version}`;
      try {
        if (!this.isPackageInstalled(cfsUtil, replaced)) {
          this.runPackageCommand(cfsUtil, ["pkg", "install", original]);
          console.log(`[deps:local] restored ${original}`);
        }
      } catch (error) {
        console.error(
          `[deps:local] could not restore ${original}: ${(error as Error).message}`,
        );
      }
    }
    try {
      if (this.tryDeletePackage(cfsUtil, reference)) {
        console.log(`[deps:local] removed ${reference}`);
      }
    } catch (error) {
      console.error(
        `[deps:local] could not delete ${reference} from the CFS cache: ${(error as Error).message}`,
      );
    }
  }

  private isLocalBuild(pkg: DeclaredPackage): boolean {
    return pkg.version.endsWith(`+${LOCAL_BUILD_METADATA}`);
  }

  private isPackageInstalled(
    cfsUtil: string,
    expected: DeclaredPackage,
  ): boolean {
    return this.listInstalledPackages(cfsUtil).some(
      (pkg) => pkg.name === expected.name && pkg.version === expected.version,
    );
  }

  private resolveConan(): string {
    const installDir = process.env.CFS_INSTALL_DIR;
    if (!installDir) {
      throw new Error(
        "CFS_INSTALL_DIR is not set: the build tests package plugins/dist with the kit's conan.",
      );
    }
    const conan =
      process.platform === "win32"
        ? path.join(installDir, "Tools", "python", "Scripts", "conan.exe")
        : path.join(installDir, "Tools", "python", "bin", "conan");
    if (!existsSync(conan)) {
      throw new Error(`The kit's conan was not found at ${conan}.`);
    }
    return conan;
  }

  private assertLocalPackageInstalled(
    cfsUtil: string,
    expected: DeclaredPackage,
  ): void {
    const current = this.listInstalledPackages(cfsUtil).find(
      (pkg) => pkg.name === expected.name,
    );
    if (current === undefined) {
      throw new Error(
        `The local build is no longer installed: ${expected.name}/${expected.version}: not installed`,
      );
    }
    if (current.version !== expected.version) {
      throw new Error(
        `The local build is no longer installed: ${expected.name}/${expected.version}: found ${current.version}`,
      );
    }
  }

  private validateDependencies(
    cfsUtil: string,
    target: string[],
  ): DependencyReport[] {
    const { stdout } = this.runValidate(cfsUtil, [
      "validate",
      "dependencies",
      ...target,
      "-f",
      "json",
    ]);
    const parsed = this.parseValidateJson<DependencyReport[] | CfsUtilError>(
      stdout,
    );
    if (!Array.isArray(parsed)) {
      const detail =
        parsed === undefined
          ? [stdout.trim() || "(no output)"]
          : this.describeCommandError(parsed);
      throw new Error(
        [
          `cfsutil validate dependencies ${target.join(" ")} failed:`,
          ...detail,
        ].join("\n  "),
      );
    }
    return parsed.map((report) => ({
      ...report,
      packages: Array.isArray(report.packages) ? report.packages : [],
    }));
  }

  private describeDependency(pkg: DependencyStatus): string {
    const installed =
      pkg.installedVersion === undefined
        ? ""
        : ` (installed ${pkg.installedVersion})`;
    const reason = pkg.reasonCode === undefined ? "" : ` [${pkg.reasonCode}]`;
    return `${pkg.name}/${pkg.requiredVersion}: ${pkg.status}${installed}${reason}`;
  }

  private removeUndeclaredPackages(
    cfsUtil: string,
    declaredNames: Set<string>,
  ): void {
    const skipLogged = new Set<string>();
    for (;;) {
      let removedAny = false;
      for (const pkg of this.listInstalledPackages(cfsUtil)) {
        if (declaredNames.has(pkg.name)) {
          continue;
        }
        if (this.tryUninstallPackage(cfsUtil, pkg.name)) {
          console.log(`[deps:remove] ${pkg.name}/${pkg.version}`);
          removedAny = true;
        } else if (!skipLogged.has(pkg.name)) {
          skipLogged.add(pkg.name);
          console.log(
            `[deps:remove-skip] ${pkg.name}/${pkg.version} (required by another package)`,
          );
        }
      }
      if (!removedAny) {
        break;
      }
    }
  }

  private listInstalledPackages(cfsUtil: string): DeclaredPackage[] {
    const output = execFileSync(cfsUtil, ["pkg", "list"], {
      timeout: PKG_TIMEOUT_MS,
      shell: process.platform === "win32",
      encoding: "utf-8",
    });
    return output
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter((line) => line.startsWith("- "))
      .map((line) => line.slice(2).trim())
      .filter(Boolean)
      .map((reference) => {
        const separator = reference.lastIndexOf("/");
        return separator === -1
          ? { name: reference, version: "" }
          : {
              name: reference.slice(0, separator),
              version: reference.slice(separator + 1),
            };
      });
  }

  private runPackageCommand(cfsUtil: string, args: string[]): void {
    execFileSync(cfsUtil, args, {
      stdio: "inherit",
      timeout: PKG_TIMEOUT_MS,
      shell: process.platform === "win32",
    });
  }

  private tryUninstallPackage(cfsUtil: string, name: string): boolean {
    try {
      execFileSync(cfsUtil, ["pkg", "uninstall", name], {
        stdio: "pipe",
        timeout: PKG_TIMEOUT_MS,
        shell: process.platform === "win32",
      });
      return true;
    } catch (error) {
      const status = (error as { status?: number | null }).status;
      if (typeof status === "number") {
        return false;
      }
      throw error;
    }
  }

  private tryDeletePackage(cfsUtil: string, pattern: string): boolean {
    try {
      execFileSync(cfsUtil, ["pkg", "delete", pattern], {
        stdio: "pipe",
        timeout: PKG_TIMEOUT_MS,
        shell: process.platform === "win32",
        encoding: "utf-8",
      });
      return true;
    } catch (error) {
      const execError = error as {
        status?: number | null;
        stdout?: string;
        stderr?: string;
      };
      const output = `${execError.stdout ?? ""} ${execError.stderr ?? ""}`
        .replace(/[\s»]+/g, " ")
        .trim();
      if (
        typeof execError.status !== "number" ||
        !output.includes(NO_PACKAGES_TO_DELETE)
      ) {
        throw error;
      }
      return false;
    }
  }
}
