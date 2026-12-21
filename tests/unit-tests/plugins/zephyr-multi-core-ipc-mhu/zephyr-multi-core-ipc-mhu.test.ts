/**
 *
 * Copyright (c) 2026 Analog Devices, Inc.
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

import { promises as fs } from "node:fs";
import path from "node:path";
import { expect } from "chai";
import fg from "fast-glob";
import { GenericPlugin } from "cfs-plugins-sdk";
import type { CfsWorkspace } from "cfs-types";
import { WorkspaceValidationService } from "@services/WorkspaceValidationService.js";
import {
  BUILD_TEST_TIMEOUT_MS,
  WorkspaceBuildService,
} from "@services/WorkspaceBuildService.js";
import { joinPath } from "@utilities/path-utilities.js";
import {
  deleteCreatedWorkspace,
  getSocsBoardsDict,
  isDebug,
  loadPluginInfo,
  replaceTemplateVariables,
  sanitizeWorkspaceSegment,
} from "@utilities/test-utilities.js";

const pluginInfo = await loadPluginInfo(
  "plugins/dist/zephyr-multi-core-ipc-mhu/.cfsplugin",
);

const supportedSocs = getSocsBoardsDict(pluginInfo);

const dataLocation = "tests/unit-tests/plugins/zephyr-multi-core-ipc-mhu/data";

// Every file/template in the manifest targets one of these two core
// directories (see plugins/zephyr-multi-core-ipc-mhu/.cfsplugin).
const heCoreDir = "cm55_he";
const hpCoreDir = "cm55_hp";

// Generated files that are JSON despite not having a .json extension.
const jsonFilePattern =
  /(\.json|\.code-workspace|\.cfsdependencies|\.cfsworkspace)$/;

const flashRunLabel = "Flash & Run Multi-core (Jlink)";
const prepareLabel = "Prepare Multi-core Debug (Jlink)";

// Tasks that invoke west or the Alif SE tools and so need the bundled
// Python/Git/SDK directories on PATH. Flashing either core requires both
// binaries, so only cm55_hp carries the multi-core flash task; cm55_he only
// has "erase". "Flash & Run Multi-core (Jlink)" flashes through the prepare
// task and only starts the J-Link GDB server itself, so it is not listed.
const envTaskLabelsByCore: Record<string, string[]> = {
  [heCoreDir]: ["erase"],
  [hpCoreDir]: [prepareLabel, "erase"],
};

// Arguments of the background J-Link GDB server that serves the RTT output.
const rttServerFlags = "-if SWD -nohalt -nogui -rtttelnetport 19021";
const rttServerArgs = `-device \${config:cfs.jlink.device} ${rttServerFlags}`;

// The background servers the prepare task stops, whatever their device: the
// one any Alif example leaves on RTT port 19021 and the one a CM55_HP
// "flash & run" leaves on 19022, which the chained CM55_HE session needs.
const backgroundServers =
  "-device [^ ]+ -if SWD -nohalt -nogui( -rtttelnetport 19021| -port 2341 -swoport 2342 -telnetport 2343 -rtttelnetport 19022)";

const platforms = ["windows", "osx", "linux"] as const;

// The Zephyr board target slug ("ae822fa0e5597xx0") is distinct from the
// data-model SoC name ("AE822FA0E5597LS0"), so these are hardcoded rather than
// derived from `soc`. The E4 (AE402) only exists emulated on the E8 DK.
interface SocExpectations {
  zephyrSoc: string;
  jlinkPrefix: string;
  // Extra west flash args: the E4 overrides the runner device to the E8 so it
  // matches the SE tools, which are always configured for the E8 silicon.
  flashArgs: string;
}
const socExpectations: Record<string, SocExpectations> = {
  AE822FA0E5597LS0: {
    zephyrSoc: "ae822fa0e5597xx0",
    jlinkPrefix: "AE822FA0E5597",
    flashArgs: "",
  },
  AE402FA0E5597LE0: {
    zephyrSoc: "ae402fa0e5597xx0",
    jlinkPrefix: "AE402FA0E5597",
    flashArgs: " --device=AE822FA0E5597_HP",
  },
};
// SES skips an ATOC built for a different part, so the SE tools are always
// configured for the E8 silicon on the E8 DK, whichever part is targeted.
const sePart = "AE822FA0E5597LS0";

const expectationsFor = (soc: string): SocExpectations => {
  const expected = socExpectations[soc];
  if (!expected) {
    expect.fail(`No test expectations for soc="${soc}"`);
  }
  return expected;
};

interface TaskOptions {
  cwd: string;
  env: Record<string, string>;
}

type Task = {
  label: string;
  options?: TaskOptions;
  dependsOn?: string[];
} & Partial<
  Record<
    (typeof platforms)[number],
    { command?: string; options?: TaskOptions }
  >
>;

const createWorkspace = (
  soc: string,
  board: string,
  suffix: string,
  location = dataLocation,
): CfsWorkspace => {
  const socInfo = pluginInfo.supportedSocs.find(
    (s) => s.name === soc && s.board === board,
  );

  if (!socInfo) {
    expect.fail(
      `No supportedSocs entry found for soc="${soc}" board="${board}"`,
    );
  }

  return {
    location,
    workspacePluginId: pluginInfo.pluginId,
    workspacePluginVersion: pluginInfo.pluginVersion,
    workspaceName: `${soc.toLowerCase()}-${sanitizeWorkspaceSegment(board)}-${suffix}`,
    copyrightDate: new Date().getFullYear().toString(),
    dataModelVersion: "1.0.0",
    package: socInfo.package.toLowerCase(),
    timestamp: new Date().toISOString(),
    board,
    soc,
    projects: [
      { name: heCoreDir, path: `./${heCoreDir}` },
      { name: hpCoreDir, path: `./${hpCoreDir}` },
    ],
  };
};

const readJson = async <T>(
  workspace: CfsWorkspace,
  relativePath: string,
): Promise<T> =>
  JSON.parse(
    await fs.readFile(
      joinPath(workspace.location, workspace.workspaceName, relativePath),
      "utf-8",
    ),
  ) as T;

const readText = async (
  workspace: CfsWorkspace,
  relativePath: string,
): Promise<string> =>
  fs.readFile(
    joinPath(workspace.location, workspace.workspaceName, relativePath),
    "utf-8",
  );

// Removes ${...} variable references so the remaining characters are only
// the literal path text and list separators.
const stripVariables = (value: string): string =>
  value.replace(/\$\{[^}]*\}/g, "");

describe("Unit test for Zephyr Multicore IPC (MHU) Alif", () => {
  let genericPlugin: GenericPlugin;
  let cfsWorkspace: CfsWorkspace | undefined;

  beforeEach(() => {
    genericPlugin = new GenericPlugin(pluginInfo);
    cfsWorkspace = undefined;
  });

  afterEach(async () => {
    if (!isDebug() && cfsWorkspace) {
      await deleteCreatedWorkspace(cfsWorkspace);
    }
  });

  describe("Manifest_Definition_ShouldBeConsistent", () => {
    it("should not write the same destination twice", () => {
      const destinations = [
        ...pluginInfo.features.workspace.files,
        ...pluginInfo.features.workspace.templates,
      ].map((entry) => entry.dst);

      const duplicates = destinations.filter(
        (dst, index) => destinations.indexOf(dst) !== index,
      );
      expect(duplicates, "Duplicate manifest destinations").to.have.lengthOf(0);
    });
  });

  describe("GenerateWorkspace_BasicFlow_ShouldGenerateExpectedFiles", () => {
    const expectedWorkspaceFilesBase = [
      ".cfs/.cfsdependencies",
      ".cfs/.cfsworkspace",
      ".cfs/gdb_toolbox/configs/crash-cause-zephyr.json",
      ".cfs/gdb_toolbox/configs/fault-analyzer.json",
      ".cfs/gdb_toolbox/configs/heap-analyzer.json",
      ".cfs/gdb_toolbox/configs/memory-dump.json",
      ".cfs/gdb_toolbox/configs/register-dump.json",
      ".cfs/gdb_toolbox/configs/thread-analyzer.json",
      ".cfs/gdb_toolbox/gdb/crash-cause-zephyr.gdb",
      ".cfs/gdb_toolbox/gdb/fault-analyzer-arm.gdb",
      ".cfs/gdb_toolbox/gdb/heap-analyzer.gdb",
      ".cfs/gdb_toolbox/gdb/thread-analyzer.gdb",
      "{{workspaceName}}.code-workspace",
      "{{he}}/.vscode/c_cpp_properties.json",
      "{{he}}/.vscode/cfs.tasks.json",
      "{{he}}/.vscode/launch.json",
      "{{he}}/.vscode/settings.json",
      "{{he}}/Alif-Semiconductor-Software-License-Agreement.txt",
      "{{he}}/CMakeLists.txt",
      "{{he}}/Kconfig",
      "{{he}}/README.rst",
      "{{he}}/prj.conf",
      "{{he}}/scripts/configure_setools.py",
      "{{he}}/src/main.c",
      "{{hp}}/.vscode/c_cpp_properties.json",
      "{{hp}}/.vscode/cfs.tasks.json",
      "{{hp}}/.vscode/launch.json",
      "{{hp}}/.vscode/settings.json",
      "{{hp}}/Alif-Semiconductor-Software-License-Agreement.txt",
      "{{hp}}/CMakeLists.txt",
      "{{hp}}/Kconfig",
      "{{hp}}/prj.conf",
      "{{hp}}/scripts/configure_setools.py",
      "{{hp}}/src/main.c",
    ];

    const workspaceValidationService = new WorkspaceValidationService();

    Object.entries(supportedSocs).forEach(([soc, boards]) => {
      boards.forEach((board) => {
        it(`For ${soc} soc with ${board} board`, async () => {
          cfsWorkspace = createWorkspace(soc, board, "workspace-gen");

          const expectedWorkspaceFiles = expectedWorkspaceFilesBase.map(
            (file) =>
              replaceTemplateVariables(file, {
                he: heCoreDir,
                hp: hpCoreDir,
                workspaceName: cfsWorkspace.workspaceName,
              }),
          );

          await genericPlugin.generateWorkspace(cfsWorkspace);

          await workspaceValidationService.validateWorkspaceFiles(
            cfsWorkspace,
            expectedWorkspaceFiles,
          );

          // Each core owns its own top-level directory.
          await workspaceValidationService.validateDirectoryStructure(
            cfsWorkspace,
            heCoreDir,
            [".cfs", hpCoreDir],
          );
          await workspaceValidationService.validateDirectoryStructure(
            cfsWorkspace,
            hpCoreDir,
            [".cfs", heCoreDir],
          );
        });
      });
    });
  });

  describe("GenerateWorkspace_RenderedTemplates_ShouldBeValid", () => {
    Object.entries(supportedSocs).forEach(([soc, boards]) => {
      boards.forEach((board) => {
        it(`For ${soc} soc with ${board} board`, async () => {
          cfsWorkspace = createWorkspace(soc, board, "template-gen");
          await genericPlugin.generateWorkspace(cfsWorkspace);

          const workspacePath = joinPath(
            cfsWorkspace.location,
            cfsWorkspace.workspaceName,
          );
          const generatedFiles = await fg("**/*", {
            cwd: workspacePath,
            dot: true,
          });

          for (const file of generatedFiles) {
            const content = await fs.readFile(
              joinPath(workspacePath, file),
              "utf-8",
            );

            expect(content, `Unrendered Eta tag in ${file}`).to.not.match(
              /<%|%>/,
            );

            if (jsonFilePattern.test(file)) {
              expect(() => {
                JSON.parse(content);
              }, `Invalid JSON in ${file}`).to.not.throw();
            }
          }

          const codeWorkspace = await readJson<{
            folders: { path: string }[];
            settings: Record<string, string>;
          }>(cfsWorkspace, `${cfsWorkspace.workspaceName}.code-workspace`);
          expect(codeWorkspace.folders.map((f) => f.path)).to.deep.equal([
            ".cfs",
            heCoreDir,
            hpCoreDir,
          ]);
          expect(codeWorkspace.settings["cfs.project.target"]).to.equal(soc);

          const { zephyrSoc, jlinkPrefix, flashArgs } = expectationsFor(soc);
          const heSettings = await readJson<Record<string, string>>(
            cfsWorkspace,
            `${heCoreDir}/.vscode/settings.json`,
          );
          expect(heSettings["cfs.project.board"]).to.equal(
            `alif_e8_dk/${zephyrSoc}/rtss_he`,
          );
          expect(heSettings["cfs.jlink.device"]).to.equal(`${jlinkPrefix}_HE`);
          expect(heSettings["cfs.cmsis.svdFile"]).to.match(
            /_CM55_HE_View\.svd$/,
          );

          const hpSettings = await readJson<Record<string, string>>(
            cfsWorkspace,
            `${hpCoreDir}/.vscode/settings.json`,
          );
          expect(hpSettings["cfs.project.board"]).to.equal(
            `alif_e8_dk/${zephyrSoc}/rtss_hp`,
          );
          expect(hpSettings["cfs.jlink.device"]).to.equal(`${jlinkPrefix}_HP`);
          expect(hpSettings["cfs.cmsis.svdFile"]).to.match(
            /_CM55_HP_View\.svd$/,
          );

          for (const coreDir of [heCoreDir, hpCoreDir]) {
            const prjConf = await readText(cfsWorkspace, `${coreDir}/prj.conf`);
            expect(prjConf).to.include("CONFIG_IPM=y");
            expect(prjConf).to.include("CONFIG_ARM_MHUV2=y");
          }

          // CM55_HE builds straight to zephyr_he.*, which the CM55_HP
          // multi-core flash task passes with --he-bin; CM55_HP keeps zephyr.*.
          const hePrjConf = await readText(
            cfsWorkspace,
            `${heCoreDir}/prj.conf`,
          );
          expect(hePrjConf).to.include('CONFIG_KERNEL_BIN_NAME="zephyr_he"');
          const hpPrjConf = await readText(
            cfsWorkspace,
            `${hpCoreDir}/prj.conf`,
          );
          expect(hpPrjConf).to.not.include("CONFIG_KERNEL_BIN_NAME");
          expect(heSettings["cfs.programFile"]).to.match(
            /\/build\/zephyr\/zephyr_he\.elf$/,
          );
          expect(hpSettings["cfs.programFile"]).to.match(
            /\/build\/zephyr\/zephyr\.elf$/,
          );

          interface LaunchConfigs {
            configurations: {
              name: string;
              executable: string;
              preLaunchTask?: string;
            }[];
          }
          const heLaunch = await readJson<LaunchConfigs>(
            cfsWorkspace,
            `${heCoreDir}/.vscode/launch.json`,
          );
          for (const config of heLaunch.configurations) {
            expect(config.executable).to.match(/\/zephyr_he\.elf$/);
          }
          const hpLaunch = await readJson<LaunchConfigs>(
            cfsWorkspace,
            `${hpCoreDir}/.vscode/launch.json`,
          );
          for (const config of hpLaunch.configurations) {
            expect(config.executable).to.match(/\/zephyr\.elf$/);
          }
          // Debugging must not inherit the background J-Link server that
          // "Flash & Run" leaves running, so it uses the debug-prepare task.
          const multiCorePreLaunchTasks = hpLaunch.configurations
            .filter((c) => c.name.startsWith("CFS: Multi-core Debug"))
            .map((c) => c.preLaunchTask);
          expect(multiCorePreLaunchTasks).to.deep.equal([
            "CFS: Prepare Multi-core Debug (Jlink)",
          ]);

          // With the HE outputs already named zephyr_he.*, the flash task must
          // not copy zephyr.bin to zephyr_he.bin any more.
          const hpTasks = await readText(
            cfsWorkspace,
            `${hpCoreDir}/.vscode/cfs.tasks.json`,
          );
          expect(hpTasks).to.include("--he-bin");
          // The HE half of the multi-core flash builds for the same part.
          expect(hpTasks).to.include(`-b alif_e8_dk/${zephyrSoc}/rtss_he `);
          expect(hpTasks).to.include(`&& west flash${flashArgs} --he-bin `);
          expect(hpTasks).to.not.match(/copy \/Y|&& cp /);
        });
      });
    });
  });

  describe("GenerateWorkspace_Tasks_ShouldUsePlatformPathSeparators", () => {
    Object.entries(supportedSocs).forEach(([soc, boards]) => {
      boards.forEach((board) => {
        [heCoreDir, hpCoreDir].forEach((coreDir) => {
          it(`For ${soc} soc with ${board} board (${coreDir})`, async () => {
            cfsWorkspace = createWorkspace(
              soc,
              board,
              `tasks-gen-${coreDir.toLowerCase()}`,
            );
            await genericPlugin.generateWorkspace(cfsWorkspace);

            const { tasks } = await readJson<{ tasks: Task[] }>(
              cfsWorkspace,
              `${coreDir}/.vscode/cfs.tasks.json`,
            );

            const envTaskLabels = envTaskLabelsByCore[coreDir];
            const labels = tasks.map((t) => t.label);
            expect(labels).to.include.members(envTaskLabels);
            expect(
              labels.filter((label, index) => labels.indexOf(label) !== index),
              "Duplicate task labels",
            ).to.have.lengthOf(0);

            for (const label of envTaskLabels) {
              const task = tasks.find((t) => t.label === label);
              if (!task) {
                expect.fail(`Task "${label}" not found`);
              }
              const baseEnvKeys = Object.keys(
                task[platforms[0]]?.options?.env ?? {},
              ).sort();

              for (const platform of platforms) {
                const options = task[platform]?.options;
                if (!options) {
                  expect.fail(`${label}: missing ${platform}.options`);
                }
                expect(options.cwd).to.equal("${workspaceFolder}");
                expect(
                  Object.keys(options.env).sort(),
                  `${label}: ${platform} env differs from ${platforms[0]}`,
                ).to.deep.equal(baseEnvKeys);

                const literalPath = stripVariables(options.env.PATH);
                const [separator, foreign] =
                  platform === "windows" ? [";", ":"] : [":", ";"];
                expect(
                  literalPath,
                  `${label}: ${platform} PATH must use "${separator}"`,
                ).to.include(separator);
                expect(
                  literalPath,
                  `${label}: ${platform} PATH must not use "${foreign}"`,
                ).to.not.include(foreign);
                expect(options.env.PATH).to.match(/\$\{env:PATH\}$/);

                const python = platform === "windows" ? "python" : "python3";

                // 'erase' tasks must erase through configure_setools.py --erase, which
                // configures SETOOLS for this part first and closes the ISP session
                // that app-write-mram leaves open after an erase.
                if (label === "erase") {
                  expect(
                    task[platform]?.command,
                    `${coreDir} ${label}: ${platform} must erase through configure_setools.py --erase`,
                  ).to.match(
                    new RegExp(
                      `^${python} "\\$\\{workspaceFolder\\}/scripts/configure_setools\\.py" ${sePart} --erase$`,
                    ),
                  );
                }

                // The debuggers must own the J-Link RTT connections, so the
                // prepare task stops the background servers that "Flash & Run"
                // and other Alif examples leave running and must never start
                // another one. It stops them before pointing SETOOLS at the
                // E8 silicon and flashing, so that a leftover server cannot
                // read the new output first.
                if (label === prepareLabel) {
                  const command = task[platform]?.command ?? "";
                  const pkillPattern = `[J]LinkGDBServerCLExe ${backgroundServers}`;
                  const terminateServer =
                    platform === "windows"
                      ? `powershell -NoProfile -Command "Get-CimInstance Win32_Process | Where-Object Name -EQ 'JLinkGDBServerCL.exe' | Where-Object CommandLine -Match '${backgroundServers}' | Invoke-CimMethod -MethodName Terminate | Out-Null; Start-Sleep 1"`
                      : `(pkill -f '${pkillPattern}'; sleep 1; true)`;
                  const { flashArgs } = expectationsFor(soc);
                  const configureAndFlash = `${python} "\${workspaceFolder}/scripts/configure_setools.py" ${sePart} && west flash${flashArgs} `;
                  expect(
                    command,
                    `${label}: ${platform} must terminate the RTT server, then run configure_setools.py and flash, got: ${command}`,
                  ).to.include(
                    ` && ${terminateServer} && ${configureAndFlash}`,
                  );
                  // The terminate step is the only reference to the server, so
                  // no Start-Process, nohup or direct launch can sneak back in.
                  expect(
                    command.match(/\[?J\]?LinkGDBServerCL/g),
                    `${label}: ${platform} must not start a J-Link GDB server`,
                  ).to.have.lengthOf(1);
                  expect(command).to.not.match(/Start-Process|nohup|&\)?$/);

                  // The cleanup must stop the background servers on both RTT
                  // ports but neither a debugger's server nor, on Linux where
                  // pkill does not skip it, its own parent shell. PowerShell's
                  // -Match ignores case, so the pattern is checked that way.
                  const server = "/opt/SEGGER/JLink/JLinkGDBServerCLExe";
                  const matcher = new RegExp(backgroundServers, "i");
                  for (const [args, stopped] of [
                    [`-device AE822FA0E5597_HP ${rttServerFlags}`, true],
                    [`-device AB1C1F4M51820PH ${rttServerFlags}`, true],
                    [
                      "-device AE402FA0E5597_HP -if SWD -nohalt -nogui -port 2341 -swoport 2342 -telnetport 2343 -rtttelnetport 19022",
                      true,
                    ],
                    [
                      "-singlerun -nogui -if swd -port 50000 -swoport 50001 -telnetport 50002 -device AE822FA0E5597_HP -rtttelnetport 19021",
                      false,
                    ],
                    [
                      "-singlerun -nogui -if swd -port 50003 -swoport 50004 -telnetport 50005 -device AE822FA0E5597_HE -rtttelnetport 19022",
                      false,
                    ],
                  ] as const) {
                    expect(
                      matcher.test(`${server} ${args}`),
                      `${label}: cleanup pattern on "${args}"`,
                    ).to.equal(stopped);
                  }
                  expect(
                    new RegExp(pkillPattern).test(command),
                    `${label}: ${platform} cleanup must not match its own shell`,
                  ).to.equal(false);
                }
              }

              // Platform blocks carry the full options; a shared base block
              // would mask a missing platform override.
              expect(
                task.options,
                `${label}: unexpected base options`,
              ).to.equal(undefined);
            }

            // "Flash & Run" builds and flashes through the prepare task, so its
            // own command only starts the background RTT server.
            const flashRun = tasks.find((t) => t.label === flashRunLabel);
            if (coreDir === hpCoreDir) {
              if (!flashRun) {
                expect.fail(`Task "${flashRunLabel}" not found`);
              }
              expect(flashRun.dependsOn).to.deep.equal([prepareLabel]);
              for (const platform of platforms) {
                const startServer =
                  platform === "windows"
                    ? `powershell -NoProfile -Command "Start-Process '\${command:cfs.jlink.setJlinkPath}/JLinkGDBServerCL.exe' '${rttServerArgs}' -WindowStyle Hidden"`
                    : `(nohup "\${command:cfs.jlink.setJlinkPath}/JLinkGDBServerCLExe" ${rttServerArgs} >/dev/null 2>&1 &)`;
                expect(
                  flashRun[platform]?.command,
                  `${flashRunLabel}: ${platform} must only start the RTT server`,
                ).to.equal(startServer);
              }
            } else {
              expect(
                flashRun,
                `${coreDir}: unexpected "${flashRunLabel}" task`,
              ).to.equal(undefined);
            }
          });
        });
      });
    });
  });

  const { runBuild, cfsUtil, buildWorkspaceLocation } =
    WorkspaceBuildService.getBuildConfig(dataLocation);

  (runBuild ? describe : describe.skip)(
    "BuildCode_BasicFlow_ShouldSucceed",
    () => {
      const workspaceBuildService = new WorkspaceBuildService();

      before(function () {
        WorkspaceBuildService.assertBuildEnabled(cfsUtil);
      });

      Object.entries(supportedSocs).forEach(([soc, boards]) => {
        boards.forEach((board) => {
          it(`Using ${soc} SoC with ${board} board`, async () => {
            cfsWorkspace = createWorkspace(
              soc,
              board,
              "build",
              buildWorkspaceLocation,
            );

            await genericPlugin.generateWorkspace(cfsWorkspace);

            const workspaceDir = path.resolve(
              joinPath(cfsWorkspace.location, cfsWorkspace.workspaceName),
            );

            for (const coreDir of [heCoreDir, hpCoreDir]) {
              workspaceBuildService.buildProject(
                cfsUtil,
                workspaceDir,
                path.join(workspaceDir, coreDir),
              );
            }
          }).timeout(BUILD_TEST_TIMEOUT_MS);
        });
      });
    },
  );
});
