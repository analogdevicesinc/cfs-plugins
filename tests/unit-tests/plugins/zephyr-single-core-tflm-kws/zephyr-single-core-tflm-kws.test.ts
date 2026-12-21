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
import { expect } from "chai";
import fg from "fast-glob";
import { GenericPlugin } from "cfs-plugins-sdk";
import type { CfsWorkspace } from "cfs-types";
import { runWorkspacePluginSuite } from "@services/WorkspacePluginSuite.js";
import { joinPath } from "@utilities/path-utilities.js";
import {
  deleteCreatedWorkspace,
  fileExists,
  getSocsBoardsDict,
  isDebug,
  loadPluginInfo,
  stripVersionRange,
  zephyrBoardCodeGenFiles,
} from "@utilities/test-utilities.js";

const pluginInfo = await loadPluginInfo(
  "plugins/dist/zephyr-single-core-tflm-kws/.cfsplugin",
);

const dataDir = "tests/unit-tests/plugins/zephyr-single-core-tflm-kws/data";

const coreDir = "CM55_HE";
const b1Soc = "AB1C1F4M51820PH0";
const b1Overlay = `${coreDir}/app.overlay`;

runWorkspacePluginSuite(pluginInfo, {
  suiteTitle: "Unit test for Zephyr Single Core TFLM KWS",
  dataDir,
  core: coreDir,
  projectPluginId: "com.analog.project.zephyr.plugin",
  buildWorkspacePrefix: "tflm-kws",
  buildable: true,
  expectedWorkspaceFiles: [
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
    ".cfs/{{soc}}-{{package}}.cfsconfig",
    "{{core}}/.vscode/c_cpp_properties.json",
    "{{core}}/.vscode/cfs.tasks.json",
    "{{core}}/.vscode/launch.json",
    "{{core}}/.vscode/settings.json",
    "{{core}}/CMakeLists.txt",
    "{{core}}/Kconfig",
    "{{core}}/README.rst",
    "{{core}}/app.overlay",
    "{{core}}/dataset.bin",
    "{{core}}/model.tflite",
    "{{core}}/prj.conf",
    "{{core}}/scripts/configure_setools.py",
    "{{core}}/src/main.cpp",
    "{{workspaceName}}.code-workspace",
  ],
  // The project plugin skips the board overlay for Alif SoCs (the template
  // ships its own), so only the board conf is generated. The template ships an
  // AIModels entry, so aimodels.cmake is generated alongside it.
  expectedCodeGenFiles: (project) => [
    ...zephyrBoardCodeGenFiles(project).filter((f) => f.endsWith(".conf")),
    "aimodels.cmake",
  ],
});

describe("Unit test for Zephyr Single Core TFLM KWS (rendered content)", () => {
  const supportedSocs = getSocsBoardsDict(pluginInfo);
  let genericPlugin: GenericPlugin;
  let cfsWorkspace: CfsWorkspace | undefined;

  const createWorkspace = (
    soc: string,
    board: string,
    suffix: string,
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
      location: dataDir,
      workspacePluginId: pluginInfo.pluginId,
      workspacePluginVersion: pluginInfo.pluginVersion,
      workspaceName: `${soc.toLowerCase()}-${suffix}`,
      copyrightDate: new Date().getFullYear().toString(),
      dataModelVersion: stripVersionRange(socInfo.dataModelVersion),
      package: socInfo.package.toLowerCase(),
      timestamp: new Date().toISOString(),
      board,
      soc,
      projects: [{ name: coreDir, path: `./${coreDir}` }],
    };
  };

  const readJson = async <T>(file: string): Promise<T> =>
    JSON.parse(await fs.readFile(file, "utf-8")) as T;

  beforeEach(() => {
    genericPlugin = new GenericPlugin(pluginInfo);
    cfsWorkspace = undefined;
  });

  afterEach(async () => {
    if (!isDebug() && cfsWorkspace) {
      await deleteCreatedWorkspace(cfsWorkspace);
    }
  });

  it("should support only the B1 DevKit", () => {
    expect(supportedSocs).to.deep.equal({ [b1Soc]: ["DevKit-B1"] });
  });

  it("should ship the app overlay", () => {
    const overlay = pluginInfo.features.workspace.files.find(
      (f) => f.dst === b1Overlay,
    );
    expect(overlay, "app overlay manifest entry").to.not.be.undefined;
  });

  Object.entries(supportedSocs).forEach(([soc, boards]) => {
    boards.forEach((board) => {
      it(`should render valid files for ${soc} SoC with ${board} board`, async () => {
        cfsWorkspace = createWorkspace(soc, board, "content-gen");
        await genericPlugin.generateWorkspace(cfsWorkspace);

        const workspacePath = joinPath(
          cfsWorkspace.location,
          cfsWorkspace.workspaceName,
        );

        const generatedFiles = await fg("**/*", {
          cwd: workspacePath,
          dot: true,
          ignore: ["**/*.tflite", "**/*.bin"],
        });
        for (const file of generatedFiles) {
          const content = await fs.readFile(
            joinPath(workspacePath, file),
            "utf-8",
          );
          expect(content, `Unrendered Eta tag in ${file}`).to.not.match(
            /<%|%>/,
          );
          if (/\.(json|cfsconfig|cfsdependencies|cfsworkspace)$/.test(file)) {
            expect(() => {
              JSON.parse(content);
            }, `Invalid JSON in ${file}`).to.not.throw();
          }
        }

        expect(
          await fileExists(joinPath(workspacePath, b1Overlay)),
          "B1 overlay should be emitted for the B1 SoC",
        ).to.be.true;

        const cfsConfig = await readJson<{
          DataModelVersion: string;
          Soc: string;
          Package: string;
          BoardName: string;
          Projects: {
            CoreId: string;
            PluginId: string;
            PlatformConfig: { ProjectName: string; ZephyrBoardName: string };
            AIModels: {
              Files: { Model: string; Dataset: string };
              Target: { Core: string; Accelerator: string };
            }[];
          }[];
        }>(
          joinPath(
            workspacePath,
            ".cfs",
            `${soc.toLowerCase()}-${cfsWorkspace.package}.cfsconfig`,
          ),
        );
        expect(cfsConfig.Soc).to.equal(soc);
        expect(cfsConfig.Package).to.equal(cfsWorkspace.package);
        expect(cfsConfig.BoardName).to.equal(board);
        expect(cfsConfig.DataModelVersion).to.match(/^\^/);
        expect(cfsConfig.DataModelVersion.slice(1)).to.equal(
          cfsWorkspace.dataModelVersion,
        );
        expect(cfsConfig.Projects).to.have.lengthOf(1);

        const [project] = cfsConfig.Projects;
        expect(project.CoreId).to.equal("M55_HE");
        expect(project.PluginId).to.equal("com.analog.project.zephyr.plugin");
        expect(project.PlatformConfig.ProjectName).to.equal(coreDir);
        expect(project.PlatformConfig.ZephyrBoardName).to.equal(
          "alif_b1_dk/ab1c1f4m51820ph0/rtss_he",
        );

        // The AI model and dataset the cfsconfig points at must be the files
        // the workspace actually ships.
        expect(project.AIModels).to.have.lengthOf(1);
        const [aiModel] = project.AIModels;
        expect(aiModel.Target).to.deep.equal({
          Core: "M55_HE",
          Accelerator: "NPU_HE",
        });
        for (const ref of [aiModel.Files.Model, aiModel.Files.Dataset]) {
          expect(
            await fileExists(joinPath(workspacePath, ref)),
            `AIModels file ${ref} should exist in the workspace`,
          ).to.be.true;
        }

        const settings = await readJson<Record<string, string>>(
          joinPath(workspacePath, coreDir, ".vscode/settings.json"),
        );
        expect(settings["cfs.project.board"]).to.equal(
          project.PlatformConfig.ZephyrBoardName,
        );
        expect(settings["cfs.jlink.device"]).to.equal("AB1C1F4M51820PH");
        expect(settings["cfs.cmsis.svdFile"]).to.equal("");

        const workspaceFile = await readJson<{
          folders: { path: string }[];
          settings: Record<string, string>;
        }>(
          joinPath(
            workspacePath,
            `${cfsWorkspace.workspaceName}.code-workspace`,
          ),
        );
        expect(workspaceFile.folders.map((f) => f.path)).to.deep.equal([
          ".cfs",
          coreDir,
        ]);
        expect(workspaceFile.settings["cfs.project.target"]).to.equal(soc);

        const { tasks } = await readJson<{
          tasks: {
            label: string;
            command?: string;
            windows?: { command?: string };
            osx?: { command?: string };
            linux?: { command?: string };
          }[];
        }>(joinPath(workspacePath, coreDir, ".vscode/cfs.tasks.json"));
        expect(tasks.map((t) => t.label)).to.include.members([
          "build",
          "pristine build",
          "clean",
          "flash & run (JLink)",
          "erase",
        ]);

        // Flash must configure SETOOLS for this SoC first, and leave a J-Link
        // GDB server running so the RTT console is served.
        const flash = tasks.find((t) => t.label === "flash & run (JLink)");
        for (const os of ["windows", "osx", "linux"] as const) {
          const python = os === "windows" ? "python" : "python3";
          const command = flash?.[os]?.command ?? flash?.command ?? "";
          expect(command, `flash ${os} command`).to.match(
            new RegExp(
              `^${python} "\\$\\{workspaceFolder\\}/scripts/configure_setools\\.py" ${soc} && `,
            ),
          );
          expect(command, `flash ${os} starts RTT GDB server`).to.include(
            "-nohalt -nogui",
          );
        }

        // Alif's SoC Kconfig only allows RTT once the project Kconfig selects
        // HAS_SEGGER_RTT.
        const kconfig = await fs.readFile(
          joinPath(workspacePath, coreDir, "Kconfig"),
          "utf-8",
        );
        expect(kconfig).to.include("select HAS_SEGGER_RTT");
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

        const dependencies = await readJson<{
          packages: { name: string }[];
        }>(joinPath(workspacePath, ".cfs/.cfsdependencies"));
        expect(dependencies.packages.map((p) => p.name)).to.include.members([
          "zephyr_alif",
          "alif_setools",
        ]);
      });
    });
  });
});
