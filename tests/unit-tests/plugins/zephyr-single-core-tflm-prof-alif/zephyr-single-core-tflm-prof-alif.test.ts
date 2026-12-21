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
import type { CfsPluginInfo, CfsWorkspace } from "cfs-types";
import {
  type FoundProject,
  runWorkspacePluginSuite,
} from "@services/WorkspacePluginSuite.js";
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
  "plugins/dist/zephyr-single-core-tflm-prof-alif/.cfsplugin",
);

const dataDir =
  "tests/unit-tests/plugins/zephyr-single-core-tflm-prof-alif/data";

const b1Soc = "AB1C1F4M51820PH0";
const e8Soc = "AE822FA0E5597LS0";
// The E4 only exists emulated on the E8 DK.
const e4Soc = "AE402FA0E5597LE0";

const expectedWorkspaceFiles = [
  ".cfs/.cfsdependencies",
  ".cfs/.cfsworkspace",
  ".cfs/ai.cfsaiprof",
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
];

// The project plugin skips the board overlay for Alif SoCs (the template ships
// app.overlay), so only the board conf is generated. The template ships an
// AIModels entry, so aimodels.cmake is generated alongside it.
const expectedCodeGenFiles = (project: FoundProject): string[] => [
  ...zephyrBoardCodeGenFiles(project).filter((f) => f.endsWith(".conf")),
  "aimodels.cmake",
];

// Without a coreId the template targets the M55_HE core, which every
// supported SoC has.
runWorkspacePluginSuite(pluginInfo, {
  suiteTitle: "Unit test for Zephyr Single Core TFLM Prof (Alif)",
  dataDir,
  core: "CM55_HE",
  projectPluginId: "com.analog.project.zephyr.plugin",
  buildWorkspacePrefix: "tflm-prof-alif",
  buildable: true,
  expectedWorkspaceFiles,
  expectedCodeGenFiles,
});

// Only the E8 and E4 have an M55_HP core.
const hpPluginInfo: CfsPluginInfo = {
  ...pluginInfo,
  supportedSocs: pluginInfo.supportedSocs.filter(
    (s) => s.name === e8Soc || s.name === e4Soc,
  ),
};

runWorkspacePluginSuite(hpPluginInfo, {
  suiteTitle: "Unit test for Zephyr Single Core TFLM Prof (Alif, M55_HP)",
  dataDir: `${dataDir}/m55-hp`,
  core: "CM55_HP",
  coreId: "M55_HP",
  projectPluginId: "com.analog.project.zephyr.plugin",
  buildWorkspacePrefix: "tflm-prof-alif-hp",
  buildable: true,
  expectedWorkspaceFiles,
  expectedCodeGenFiles,
});

interface ContentCase {
  soc: string;
  board: string;
  coreId?: string;
  coreName: string;
  coreDir: string;
  otherCoreDir: string;
  zephyrBoardName: string;
  jlinkDevice: string;
  accelerator: string;
  captureUart: string;
  // SES skips an ATOC built for a different part, so the emulated E4 configures
  // the SE tools for the E8 silicon and overrides the flash runner's device.
  sePart: string;
  flashArgs: string;
}

const contentCases: ContentCase[] = [
  {
    soc: b1Soc,
    board: "DevKit-B1",
    coreName: "M55_HE",
    coreDir: "CM55_HE",
    otherCoreDir: "CM55_HP",
    zephyrBoardName: "alif_b1_dk/ab1c1f4m51820ph0/rtss_he",
    jlinkDevice: "AB1C1F4M51820PH",
    accelerator: "NPU_HE",
    captureUart: "UART2",
    sePart: b1Soc,
    flashArgs: "",
  },
  {
    soc: e8Soc,
    board: "DevKit-E8",
    coreName: "M55_HE",
    coreDir: "CM55_HE",
    otherCoreDir: "CM55_HP",
    zephyrBoardName: "alif_e8_dk/ae822fa0e5597xx0/rtss_he",
    jlinkDevice: "AE822FA0E5597_HE",
    accelerator: "NPU_HE",
    captureUart: "UART2",
    sePart: e8Soc,
    flashArgs: "",
  },
  {
    soc: e8Soc,
    board: "DevKit-E8",
    coreId: "M55_HP",
    coreName: "M55_HP",
    coreDir: "CM55_HP",
    otherCoreDir: "CM55_HE",
    zephyrBoardName: "alif_e8_dk/ae822fa0e5597xx0/rtss_hp",
    jlinkDevice: "AE822FA0E5597_HP",
    accelerator: "NPU_HP",
    captureUart: "UART4",
    sePart: e8Soc,
    flashArgs: "",
  },
  {
    soc: e4Soc,
    board: "DevKit-E8",
    coreName: "M55_HE",
    coreDir: "CM55_HE",
    otherCoreDir: "CM55_HP",
    zephyrBoardName: "alif_e8_dk/ae402fa0e5597xx0/rtss_he",
    jlinkDevice: "AE402FA0E5597_HE",
    accelerator: "NPU_HE",
    captureUart: "UART2",
    sePart: e8Soc,
    flashArgs: " --device=AE822FA0E5597_HE",
  },
  {
    soc: e4Soc,
    board: "DevKit-E8",
    coreId: "M55_HP",
    coreName: "M55_HP",
    coreDir: "CM55_HP",
    otherCoreDir: "CM55_HE",
    zephyrBoardName: "alif_e8_dk/ae402fa0e5597xx0/rtss_hp",
    jlinkDevice: "AE402FA0E5597_HP",
    accelerator: "NPU_HP",
    captureUart: "UART4",
    sePart: e8Soc,
    flashArgs: " --device=AE822FA0E5597_HP",
  },
];

describe("Unit test for Zephyr Single Core TFLM Prof (Alif, rendered content)", () => {
  let genericPlugin: GenericPlugin;
  let cfsWorkspace: CfsWorkspace | undefined;

  const createWorkspace = (testCase: ContentCase): CfsWorkspace => {
    const socInfo = pluginInfo.supportedSocs.find(
      (s) => s.name === testCase.soc && s.board === testCase.board,
    );
    if (!socInfo) {
      expect.fail(
        `No supportedSocs entry found for soc="${testCase.soc}" board="${testCase.board}"`,
      );
    }
    return {
      location: dataDir,
      workspacePluginId: pluginInfo.pluginId,
      workspacePluginVersion: pluginInfo.pluginVersion,
      workspaceName: `${testCase.soc.toLowerCase()}-${testCase.coreName.toLowerCase()}-content-gen`,
      copyrightDate: new Date().getFullYear().toString(),
      dataModelVersion: stripVersionRange(socInfo.dataModelVersion),
      package: socInfo.package.toLowerCase(),
      timestamp: new Date().toISOString(),
      board: testCase.board,
      soc: testCase.soc,
      projects: [{ name: testCase.coreDir, path: `./${testCase.coreDir}` }],
      ...(testCase.coreId !== undefined && { coreId: testCase.coreId }),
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

  it("should support the B1 and E8 DevKits", () => {
    expect(getSocsBoardsDict(pluginInfo)).to.deep.equal({
      [b1Soc]: ["DevKit-B1"],
      [e8Soc]: ["DevKit-E8"],
      [e4Soc]: ["DevKit-E8"],
    });
    for (const soc of [e8Soc, e4Soc]) {
      expect(
        pluginInfo.supportedSocs.find((s) => s.name === soc)?.cores,
      ).to.deep.equal(["M55_HE", "M55_HP"]);
    }
  });

  contentCases.forEach((testCase) => {
    it(`should render valid files for ${testCase.soc} SoC on ${testCase.coreName}`, async () => {
      cfsWorkspace = createWorkspace(testCase);
      await genericPlugin.generateWorkspace(cfsWorkspace);

      const workspacePath = joinPath(
        cfsWorkspace.location,
        cfsWorkspace.workspaceName,
      );
      const { coreDir, coreName, soc } = testCase;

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
        expect(content, `Unrendered Eta tag in ${file}`).to.not.match(/<%|%>/);
        if (
          /\.(json|cfsconfig|cfsdependencies|cfsworkspace|cfsaiprof)$/.test(
            file,
          )
        ) {
          expect(() => {
            JSON.parse(content);
          }, `Invalid JSON in ${file}`).to.not.throw();
        }
      }
      expect(
        generatedFiles.filter((f) => f.startsWith(`${testCase.otherCoreDir}/`)),
        `No files for the other core (${testCase.otherCoreDir})`,
      ).to.be.empty;

      const cfsConfig = await readJson<{
        DataModelVersion: string;
        Soc: string;
        Package: string;
        BoardName: string;
        Projects: {
          CoreId: string;
          ProjectId: string;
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
      expect(cfsConfig.BoardName).to.equal(testCase.board);
      expect(cfsConfig.DataModelVersion.slice(1)).to.equal(
        cfsWorkspace.dataModelVersion,
      );
      expect(cfsConfig.Projects).to.have.lengthOf(1);

      const [project] = cfsConfig.Projects;
      expect(project.CoreId).to.equal(coreName);
      expect(project.ProjectId).to.equal(coreName);
      expect(project.PluginId).to.equal("com.analog.project.zephyr.plugin");
      expect(project.PlatformConfig.ProjectName).to.equal(coreDir);
      expect(project.PlatformConfig.ZephyrBoardName).to.equal(
        testCase.zephyrBoardName,
      );

      // The AI model and dataset the cfsconfig points at must be the files
      // the workspace actually ships, and target this core's own NPU.
      expect(project.AIModels).to.have.lengthOf(1);
      const [aiModel] = project.AIModels;
      expect(aiModel.Target).to.deep.equal({
        Core: coreName,
        Accelerator: testCase.accelerator,
      });
      for (const ref of [aiModel.Files.Model, aiModel.Files.Dataset]) {
        expect(
          await fileExists(joinPath(workspacePath, ref)),
          `AIModels file ${ref} should exist in the workspace`,
        ).to.be.true;
      }

      const aiProf = await readJson<{
        Soc: string;
        BoardName: string;
        Cores: string[];
        Debuggers: Record<string, string>;
        Output: { Interface: string; Format: string };
        RunOrder: string[];
        DebugMessage?: string;
      }>(joinPath(workspacePath, ".cfs/ai.cfsaiprof"));
      expect(aiProf.Soc).to.equal(soc);
      expect(aiProf.BoardName).to.equal(testCase.board);
      expect(aiProf.Cores).to.deep.equal([coreName]);
      // Output is read over RTT, so no UART switch message is needed
      expect(aiProf.Output).to.deep.equal({
        Interface: "RTT",
        Format: "TEXT",
      });
      expect(aiProf.RunOrder).to.deep.equal(["flash", "capture"]);
      expect(aiProf.DebugMessage).to.be.undefined;

      const settings = await readJson<Record<string, string>>(
        joinPath(workspacePath, coreDir, ".vscode/settings.json"),
      );
      expect(settings["cfs.project.board"]).to.equal(testCase.zephyrBoardName);
      expect(settings["cfs.jlink.device"]).to.equal(testCase.jlinkDevice);
      if (soc === "AB1C1F4M51820PH0") {
        expect(settings["cfs.cmsis.svdFile"]).to.equal("");
      } else {
        expect(settings["cfs.cmsis.svdFile"]).to.match(
          new RegExp(`${soc}_C${coreName}_View\\.svd$`),
        );
      }

      const workspaceFile = await readJson<{
        folders: { path: string }[];
        settings: Record<string, string>;
      }>(
        joinPath(workspacePath, `${cfsWorkspace.workspaceName}.code-workspace`),
      );
      expect(workspaceFile.folders.map((f) => f.path)).to.deep.equal([
        ".cfs",
        coreDir,
      ]);
      expect(workspaceFile.settings["cfs.project.target"]).to.equal(soc);

      // The profiler flashes through the debugger task ai.cfsaiprof names, so
      // that task must exist and configure SETOOLS for this SoC first.
      const { tasks } = await readJson<{
        tasks: {
          label: string;
          windows?: { command?: string };
          osx?: { command?: string };
          linux?: { command?: string };
        }[];
      }>(joinPath(workspacePath, coreDir, ".vscode/cfs.tasks.json"));
      expect(tasks.map((t) => t.label)).to.include.members([
        "build",
        "pristine build",
        "clean",
        "erase",
        ...Object.values(aiProf.Debuggers),
      ]);
      const flash = tasks.find((t) => t.label === aiProf.Debuggers.JLink);
      const erase = tasks.find((t) => t.label === "erase");
      for (const os of ["windows", "osx", "linux"] as const) {
        const python = os === "windows" ? "python" : "python3";
        const setools = `${python} "\\$\\{workspaceFolder\\}/scripts/configure_setools\\.py" ${testCase.sePart}`;
        const command = flash?.[os]?.command;
        // The flash command stops any running J-Link GDB server first, so the
        // SETOOLS step is not at the start of the command.
        expect(command, `flash ${os} command`).to.match(
          new RegExp(`${setools} && west flash${testCase.flashArgs} && `),
        );
        // RTT is read from a J-Link GDB server started after flashing
        expect(command, `flash ${os} RTT server`).to.include(
          "-rtttelnetport 19021",
        );
        expect(erase?.[os]?.command, `erase ${os} command`).to.match(
          new RegExp(`^${setools} --erase$`),
        );

        // CM55_HE and CM55_HP servers use the same ports, so the task must
        // stop the server whichever device it was started for, or one left
        // over from the other core keeps the new one from starting. It must
        // still leave a debugger's server and servers on other ports alone.
        const serverFlags = "-if SWD -nohalt -nogui -rtttelnetport 19021";
        if (os === "windows") {
          expect(command, `flash ${os} stops the RTT server`).to.include(
            `Where-Object CommandLine -Like '*-device * ${serverFlags}*' | Invoke-CimMethod -MethodName Terminate`,
          );
        } else {
          const pkillPattern = /pkill -f '([^']+)'/.exec(command);
          if (!pkillPattern) {
            expect.fail(`flash ${os} command should run pkill -f`);
          }
          const matcher = new RegExp(pkillPattern[1]);
          const server = "/opt/SEGGER/JLink/JLinkGDBServerCLExe";
          for (const device of [
            "AE822FA0E5597_HE",
            "AE822FA0E5597_HP",
            "AE402FA0E5597_HE",
            "AE402FA0E5597_HP",
            "AB1C1F4M51820PH",
          ]) {
            expect(
              matcher.test(`${server} -device ${device} ${serverFlags}`),
              `flash ${os} pkill pattern matches the ${device} RTT server`,
            ).to.be.true;
          }
          expect(
            matcher.test(
              `${server} -singlerun -nogui -if swd -port 50000 -device ${testCase.jlinkDevice}`,
            ),
            `flash ${os} pkill pattern does not match a debugger's server`,
          ).to.be.false;
          expect(
            matcher.test(
              `${server} -device AE822FA0E5597_HP -if SWD -nohalt -nogui -port 2341 -swoport 2342 -telnetport 2343 -rtttelnetport 19022`,
            ),
            `flash ${os} pkill pattern does not match a server on other ports`,
          ).to.be.false;
          // Linux pkill does not skip its parent shell, whose command line
          // is this whole task command with the device substituted.
          expect(
            matcher.test(
              command
                .split("${config:cfs.jlink.device}")
                .join(testCase.jlinkDevice),
            ),
            `flash ${os} pkill pattern does not match its own shell`,
          ).to.be.false;
        }
      }

      const overlay = await fs.readFile(
        joinPath(workspacePath, coreDir, "app.overlay"),
        "utf-8",
      );
      expect(overlay, "app.overlay enables the core's NPU").to.match(
        /&ethosu0\s*\{\s*status = "okay";\s*\};/,
      );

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
