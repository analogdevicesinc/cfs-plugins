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
import {
  BUILD_TEST_TIMEOUT_MS,
  WorkspaceBuildService,
} from "@services/WorkspaceBuildService.js";
import { WorkspaceValidationService } from "@services/WorkspaceValidationService.js";
import { joinPath } from "@utilities/path-utilities.js";
import {
  deleteCreatedWorkspace,
  getSocsBoardsDict,
  isDebug,
  loadPluginInfo,
  sanitizeWorkspaceSegment,
  replaceTemplateVariables,
} from "@utilities/test-utilities.js";

const pluginInfo = await loadPluginInfo(
  "plugins/dist/zephyr-single-core-ble-multiprofile/.cfsplugin",
);

const supportedSocs = getSocsBoardsDict(pluginInfo);

const dataLocation =
  "tests/unit-tests/plugins/zephyr-single-core-ble-multiprofile/data";

const coreDir = "CM55_HE";

const jsonFilePattern =
  /(\.json|\.code-workspace|\.cfsdependencies|\.cfsworkspace)$/;

const createWorkspace = (
  soc: string,
  board: string,
  suffix: string,
  location: string = dataLocation,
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
    projects: [{ name: coreDir, path: `./${coreDir}` }],
  };
};

describe("Unit test for Zephyr Single Core BLE Multi-Profile Alif", () => {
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

  it("should only support the Alif B1 DevKit", () => {
    expect(supportedSocs).to.deep.equal({ AB1C1F4M51820PH0: ["DevKit-B1"] });
  });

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

  describe("GenerateWorkspace_BasicFlow_ShouldGenerateExpectedFiles", () => {
    const expectedWorkspaceFilesBase = [
      ".cfs/.cfsdependencies",
      ".cfs/.cfsworkspace",
      ".cfs/{{soc}}-{{package}}.cfsconfig",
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
      `{{workspaceName}}.code-workspace`,
      `{{coreDir}}/.vscode/c_cpp_properties.json`,
      `{{coreDir}}/.vscode/cfs.tasks.json`,
      `{{coreDir}}/.vscode/launch.json`,
      `{{coreDir}}/.vscode/settings.json`,
      `{{coreDir}}/Alif-Semiconductor-Software-License-Agreement.txt`,
      `{{coreDir}}/CMakeLists.txt`,
      `{{coreDir}}/Kconfig`,
      `{{coreDir}}/README.rst`,
      `{{coreDir}}/boards/alif_b1_dk_ab1c1f4m51820ph0_rtss_he.overlay`,
      `{{coreDir}}/prj.conf`,
      `{{coreDir}}/scripts/configure_setools.py`,
      `{{coreDir}}/src/main.c`,
      `{{coreDir}}/src/prxp_app.h`,
      `{{coreDir}}/src/prxp_rom_1_2.c`,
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
                soc: soc.toLowerCase(),
                package: cfsWorkspace.package,
                coreDir: coreDir,
              }),
          );

          await genericPlugin.generateWorkspace(cfsWorkspace);

          await workspaceValidationService.validateWorkspaceFiles(
            cfsWorkspace,
            expectedWorkspaceFiles,
          );
        });
      });
    });
  });

  describe("GenerateWorkspace_RenderedFiles_ShouldBeValid", () => {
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

          const settings = JSON.parse(
            await fs.readFile(
              joinPath(workspacePath, coreDir, ".vscode/settings.json"),
              "utf-8",
            ),
          ) as Record<string, string>;
          expect(settings["cfs.project.board"]).to.equal(
            "alif_b1_dk/ab1c1f4m51820ph0/rtss_he",
          );
          expect(settings["cfs.jlink.device"]).to.equal("AB1C1F4M51820PH");
          expect(settings["cfs.cmsis.svdFile"]).to.equal("");

          // Flashing builds first via dependsOn.
          const tasks = JSON.parse(
            await fs.readFile(
              joinPath(workspacePath, coreDir, ".vscode/cfs.tasks.json"),
              "utf-8",
            ),
          ) as {
            tasks: {
              label: string;
              dependsOn?: string[];
              osx?: { command: string };
            }[];
          };
          const flash = tasks.tasks.find(
            (t) => t.label === "flash & run (JLink)",
          );
          expect(flash?.dependsOn).to.deep.equal(["build"]);
          expect(flash?.osx?.command).to.contain("west flash");
          // "flash & run" leaves a J-Link GDB server running so the RTT
          // console is served on TCP 19021 without a debug session.
          expect(flash?.osx?.command).to.include("-nohalt -nogui");

          // The console goes over SEGGER RTT, which Alif's SoC Kconfig only
          // allows once the project Kconfig selects HAS_SEGGER_RTT.
          const kconfig = await fs.readFile(
            joinPath(workspacePath, coreDir, "Kconfig"),
            "utf-8",
          );
          expect(kconfig).to.include("select HAS_SEGGER_RTT");
          expect(kconfig).to.include('source "Kconfig.zephyr"');
          const prjConf = await fs.readFile(
            joinPath(workspacePath, coreDir, "prj.conf"),
            "utf-8",
          );
          for (const option of [
            "CONFIG_USE_SEGGER_RTT=y",
            "CONFIG_RTT_CONSOLE=y",
            "CONFIG_UART_CONSOLE=n",
          ]) {
            expect(prjConf, "prj.conf").to.include(option);
          }

          // Debugging flashes first.
          const launch = JSON.parse(
            await fs.readFile(
              joinPath(workspacePath, coreDir, ".vscode/launch.json"),
              "utf-8",
            ),
          ) as { configurations: { name: string; preLaunchTask?: string }[] };
          for (const config of launch.configurations) {
            if (config.name !== "CFS: Launch Core Dump Analysis") {
              expect(config.preLaunchTask).to.equal("CFS: flash & run (JLink)");
            }
          }
        });
      });
    });
  });

  const { runBuild, cfsUtil, buildWorkspaceLocation } =
    WorkspaceBuildService.getBuildConfig(dataLocation);

  // Alif has no cfsconfig or data model, so there is no code generation
  // step: the generated CM55_HE project is built directly.
  (runBuild ? describe : describe.skip)("BuildCode_Alif_ShouldSucceed", () => {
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
            path.join(workspaceDir, coreDir),
          );
        }).timeout(BUILD_TEST_TIMEOUT_MS);
      });
    });
  });
});
