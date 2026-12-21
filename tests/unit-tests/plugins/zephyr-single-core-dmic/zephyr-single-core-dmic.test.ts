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
  "plugins/dist/zephyr-single-core-dmic/.cfsplugin",
);

const supportedSocs = getSocsBoardsDict(pluginInfo);

const dataLocation = "tests/unit-tests/plugins/zephyr-single-core-dmic/data";

// Generated files that are JSON despite not having a .json extension.
const jsonFilePattern =
  /(\.json|\.code-workspace|\.cfsdependencies|\.cfsworkspace)$/;

const platforms = ["windows", "osx", "linux"] as const;

interface TaskOptions {
  cwd: string;
  env: Record<string, string>;
}

type Task = { label: string; options?: TaskOptions } & Partial<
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
    projects: [{ name: "cm55_he", path: "./cm55_he" }],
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

// Removes ${...} variable references so the remaining characters are only
// the literal path text and list separators.
const stripVariables = (value: string): string =>
  value.replace(/\$\{[^}]*\}/g, "");

describe("Unit test for Zephyr Single Core DMIC Alif", () => {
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
      ".cfs/ae822fa0e5597ls0-fbga.cfsconfig",
      "{{workspaceName}}.code-workspace",
      "cm55_he/.vscode/c_cpp_properties.json",
      "cm55_he/.vscode/cfs.tasks.json",
      "cm55_he/.vscode/launch.json",
      "cm55_he/.vscode/settings.json",
      "cm55_he/Alif-Semiconductor-Software-License-Agreement.txt",
      "cm55_he/CMakeLists.txt",
      "cm55_he/prj.conf",
      "cm55_he/README.rst",
      "cm55_he/src/main.c",
      "cm55_he/scripts/configure_setools.py",
      "cm55_he/boards/alif_e8_dk_ae822fa0e5597xx0_rtss_he.overlay",
      "cm55_he/Kconfig",
    ];

    const workspaceValidationService = new WorkspaceValidationService();

    Object.entries(supportedSocs).forEach(([soc, boards]) => {
      boards.forEach((board) => {
        it(`For ${soc} soc with ${board} board`, async () => {
          cfsWorkspace = createWorkspace(soc, board, "workspace-gen");

          const expectedWorkspaceFiles = expectedWorkspaceFilesBase.map(
            (file) =>
              replaceTemplateVariables(file, {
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
            "cm55_he",
            [".cfs", "cm55_he"],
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
            "cm55_he",
          ]);
          expect(codeWorkspace.settings["cfs.project.target"]).to.equal(soc);

          // The Zephyr board target slug ("ae822fa0e5597xx0") is distinct from
          // the data-model SoC name ("AE822FA0E5597LS0"), so these are hardcoded
          // rather than derived from `soc`.
          const heSettings = await readJson<Record<string, string>>(
            cfsWorkspace,
            "cm55_he/.vscode/settings.json",
          );
          expect(heSettings["cfs.project.board"]).to.equal(
            "alif_e8_dk/ae822fa0e5597xx0/rtss_he",
          );
          expect(heSettings["cfs.jlink.device"]).to.equal("AE822FA0E5597_HE");
          expect(heSettings["cfs.cmsis.svdFile"]).to.match(
            /_CM55_HE_View\.svd$/,
          );
        });
      });
    });
  });

  describe("GenerateWorkspace_Tasks_ShouldUsePlatformPathSeparators", () => {
    Object.entries(supportedSocs).forEach(([soc, boards]) => {
      boards.forEach((board) => {
        it(`For ${soc} soc with ${board} board (cm55_he)`, async () => {
          cfsWorkspace = createWorkspace(soc, board, `tasks-gen-cm55_he`);
          await genericPlugin.generateWorkspace(cfsWorkspace);

          const { tasks } = await readJson<{ tasks: Task[] }>(
            cfsWorkspace,
            `cm55_he/.vscode/cfs.tasks.json`,
          );

          const envTaskLabels = ["flash & run (JLink)", "erase"];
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

              // HP flash tasks must point SETOOLS at the E8 first.
              if (label !== "erase") {
                const python = platform === "windows" ? "python" : "python3";
                expect(
                  task[platform]?.command,
                  `${label}: ${platform} must run configure_setools.py`,
                ).to.include(
                  `${python} "\${workspaceFolder}/scripts/configure_setools.py" ${soc} && `,
                );
                // Other Alif examples leave a server for another device on
                // the same ports, so the cleanup matches it whatever its
                // device.
                expect(
                  task[platform]?.command,
                  `${label}: ${platform} must stop a leftover RTT GDB server`,
                ).to.include(
                  platform === "windows"
                    ? "CommandLine -Like '*-device * -if SWD -nohalt -nogui -rtttelnetport 19021*'"
                    : "pkill -f '[J]LinkGDBServerCLExe -device [^ ]+ -if SWD -nohalt -nogui -rtttelnetport 19021'",
                );
              }
            }

            // Platform blocks carry the full options; a shared base block
            // would mask a missing platform override.
            expect(task.options, `${label}: unexpected base options`).to.equal(
              undefined,
            );
          }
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

            workspaceBuildService.buildProject(
              cfsUtil,
              workspaceDir,
              path.join(workspaceDir, "cm55_he"),
            );
          }).timeout(BUILD_TEST_TIMEOUT_MS);
        });
      });
    },
  );
});
