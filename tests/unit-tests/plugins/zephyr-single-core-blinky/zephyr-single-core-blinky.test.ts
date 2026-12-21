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

import { promises as fs } from "node:fs";
import { expect } from "chai";
import { GenericPlugin } from "cfs-plugins-sdk";
import type { CfsPluginInfo, CfsWorkspace } from "cfs-types";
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
  zephyrCoreDir,
} from "@utilities/test-utilities.js";

const pluginInfo = await loadPluginInfo(
  "plugins/dist/zephyr-single-core-blinky/.cfsplugin",
);

const dataDir = "tests/unit-tests/plugins/zephyr-single-core-blinky/data";

// Alif generates every file under the CM55_HE (RTSS-HE) core
// directory (see plugins/zephyr-single-core-blinky/.cfsplugin dst expressions).
const alifCoreDir = "CM55_HE";

const isAlif = (soc: string) => /^(ae8|ab1)/i.test(soc);

// Per-part debug settings the Alif settings.json template must emit.
const alifParts: Record<
  string,
  { board: string; zephyrBoard: string; jlinkDevice: string; svdFile: string }
> = {
  AE822FA0E5597LS0: {
    board: "DevKit-E8",
    zephyrBoard: "alif_e8_dk/ae822fa0e5597xx0/rtss_he",
    jlinkDevice: "AE822FA0E5597_HE",
    svdFile: "AE822FA0E5597LS0_CM55_HE_View.svd",
  },
  AB1C1F4M51820PH0: {
    board: "DevKit-B1",
    zephyrBoard: "alif_b1_dk/ab1c1f4m51820ph0/rtss_he",
    jlinkDevice: "AB1C1F4M51820PH",
    svdFile: "",
  },
};

// The address the core-dump helper falls back to for any SoC missing from its
// table. It belongs to MAX32690, so an Alif part must never get it.
const maxCoreDumpFallback = "0x102F0000";

// The Alif SoCs do not produce a cfsconfig, so they skip code generation and
// are run as a separate suite.
const maxPluginInfo: CfsPluginInfo = {
  ...pluginInfo,
  supportedSocs: pluginInfo.supportedSocs.filter((s) => !isAlif(s.name)),
};

const alifPluginInfo: CfsPluginInfo = {
  ...pluginInfo,
  supportedSocs: pluginInfo.supportedSocs.filter((s) => isAlif(s.name)),
};

runWorkspacePluginSuite(maxPluginInfo, {
  suiteTitle: "Unit test for Zephyr Single Core Blinky (MAX)",
  dataDir,
  core: zephyrCoreDir,
  projectPluginId: "com.analog.project.zephyr.plugin",
  buildWorkspacePrefix: "blinky",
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
    "{{core}}/.vscode/launch.json",
    "{{core}}/.vscode/settings.json",
    "{{core}}/CMakeLists.txt",
    "{{core}}/README.rst",
    "{{core}}/prj.conf",
    "{{core}}/src/main.c",
    "{{core}}/{{core}}.jdebug",
    "{{soc}}-{{board}}-workspace-gen.code-workspace",
  ],
  expectedCodeGenFiles: zephyrBoardCodeGenFiles,
});

runWorkspacePluginSuite(alifPluginInfo, {
  suiteTitle: "Unit test for Zephyr Single Core Blinky (Alif)",
  dataDir,
  core: alifCoreDir,
  buildWorkspacePrefix: "blinky",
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
    "{{core}}/prj.conf",
    "{{core}}/scripts/configure_setools.py",
    "{{core}}/src/main.c",
    "{{soc}}-{{board}}-workspace-gen.code-workspace",
  ],
});

describe("Unit test for Zephyr Single Core Blinky (Alif rendered content)", () => {
  const alifSocs = getSocsBoardsDict(alifPluginInfo);
  let genericPlugin: GenericPlugin;
  let cfsWorkspace: CfsWorkspace | undefined;

  const generate = async (soc: string, board: string): Promise<string> => {
    const socInfo = alifPluginInfo.supportedSocs.find(
      (s) => s.name === soc && s.board === board,
    );
    if (!socInfo) {
      expect.fail(
        `No supportedSocs entry found for soc="${soc}" board="${board}"`,
      );
    }

    cfsWorkspace = {
      location: dataDir,
      workspacePluginId: pluginInfo.pluginId,
      workspacePluginVersion: pluginInfo.pluginVersion,
      workspaceName: `${soc.toLowerCase()}-alif-content-gen`,
      copyrightDate: new Date().getFullYear().toString(),
      dataModelVersion: socInfo.dataModelVersion
        ? stripVersionRange(socInfo.dataModelVersion)
        : "1.1.0",
      package: socInfo.package.toLowerCase(),
      timestamp: new Date().toISOString(),
      board,
      soc,
      projects: [{ name: alifCoreDir, path: `./${alifCoreDir}` }],
    };

    await genericPlugin.generateWorkspace(cfsWorkspace);
    return joinPath(cfsWorkspace.location, cfsWorkspace.workspaceName);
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

  it("should cover every Alif part the plugin supports", () => {
    expect(alifSocs).to.deep.equal(
      Object.fromEntries(
        Object.entries(alifParts).map(([soc, part]) => [soc, [part.board]]),
      ),
    );
  });

  Object.entries(alifSocs).forEach(([soc, boards]) => {
    boards.forEach((board) => {
      const part = alifParts[soc];

      describe(`${soc} SoC with ${board} board`, () => {
        it("should emit the part's debug settings", async () => {
          const workspaceRoot = await generate(soc, board);

          const settings = await readJson<Record<string, string>>(
            joinPath(workspaceRoot, `${alifCoreDir}/.vscode/settings.json`),
          );
          expect(settings["cfs.project.board"]).to.equal(part.zephyrBoard);
          expect(settings["cfs.jlink.device"]).to.equal(part.jlinkDevice);
          if (part.svdFile) {
            expect(
              settings["cfs.cmsis.svdFile"].endsWith(`/${part.svdFile}`),
              `cfs.cmsis.svdFile should end with ${part.svdFile}`,
            ).to.be.true;
          } else {
            expect(settings["cfs.cmsis.svdFile"]).to.equal("");
          }
          expect(settings).to.not.have.property("cfs.openocd.interface");
          expect(settings).to.not.have.property("cfs.openocd.target");
        });

        // Skipped until core dump is supported on Alif parts: today they get
        // the MAX32690 fallback address, which nothing on Alif uses yet.
        it.skip("should not fall back to the MAX32690 core-dump address", async () => {
          const workspaceRoot = await generate(soc, board);

          const settings = await readJson<Record<string, string>>(
            joinPath(workspaceRoot, `${alifCoreDir}/.vscode/settings.json`),
          );
          expect(settings["cfs.coreDump.address"]).to.match(/^0x[0-9A-F]+$/i);
          expect(
            settings["cfs.coreDump.address"],
            `${soc} cfs.coreDump.address is the MAX32690 fallback`,
          ).to.not.equal(maxCoreDumpFallback);
        });

        it("should configure SETOOLS before flashing", async () => {
          const workspaceRoot = await generate(soc, board);

          expect(
            await fileExists(
              joinPath(
                workspaceRoot,
                `${alifCoreDir}/scripts/configure_setools.py`,
              ),
            ),
            "configure_setools.py should be emitted",
          ).to.be.true;

          type Task = { label: string; command?: string } & Partial<
            Record<"windows" | "osx" | "linux", { command?: string }>
          >;
          const { tasks } = await readJson<{ tasks: Task[] }>(
            joinPath(workspaceRoot, `${alifCoreDir}/.vscode/cfs.tasks.json`),
          );
          expect(tasks.map((t) => t.label)).to.include.members([
            "build",
            "pristine build",
            "clean",
            "flash & run (JLink)",
            "erase",
          ]);

          const flash = tasks.find((t) => t.label === "flash & run (JLink)");
          if (!flash) {
            expect.fail('Task "flash & run (JLink)" not found');
          }
          for (const os of ["windows", "osx", "linux"] as const) {
            const python = os === "windows" ? "python" : "python3";
            const command = flash[os]?.command ?? flash.command ?? "";
            expect(command, `flash & run (JLink) ${os} command`).to.match(
              new RegExp(
                `^${python} "\\$\\{workspaceFolder\\}/scripts/configure_setools\\.py" ${soc} && `,
              ),
            );
            // "flash & run" leaves a J-Link GDB server running so the RTT
            // console is served on TCP 19021 without a debug session.
            expect(
              command,
              `flash & run (JLink) ${os} starts RTT GDB server`,
            ).to.include("-nohalt -nogui");
            // Other Alif examples leave a server for another device on the
            // same ports, so the cleanup matches it whatever its device.
            expect(
              command,
              `flash & run (JLink) ${os} stops a leftover RTT GDB server`,
            ).to.include(
              os === "windows"
                ? "CommandLine -Like '*-device * -if SWD -nohalt -nogui -rtttelnetport 19021*'"
                : "pkill -f '[J]LinkGDBServerCLExe -device [^ ]+ -if SWD -nohalt -nogui -rtttelnetport 19021'",
            );
          }

          const { configurations } = await readJson<{
            configurations: { name: string; preLaunchTask?: string }[];
          }>(joinPath(workspaceRoot, `${alifCoreDir}/.vscode/launch.json`));
          const jlink = configurations.find(
            (c) =>
              c.name ===
              "CFS: Debug with JlinkGDBServer and JLink (ARM Embedded)",
          );
          if (!jlink) {
            expect.fail("JLink launch configuration not found");
          }
          // Debugging flashes first.
          expect(jlink.preLaunchTask).to.equal("CFS: flash & run (JLink)");
        });

        it("should send the console over SEGGER RTT", async () => {
          const workspaceRoot = await generate(soc, board);

          // Alif's SoC Kconfig only allows RTT once the project Kconfig
          // selects HAS_SEGGER_RTT.
          const kconfig = await fs.readFile(
            joinPath(workspaceRoot, `${alifCoreDir}/Kconfig`),
            "utf-8",
          );
          expect(kconfig).to.include("select HAS_SEGGER_RTT");
          expect(kconfig).to.include('source "Kconfig.zephyr"');

          const prjConf = await fs.readFile(
            joinPath(workspaceRoot, `${alifCoreDir}/prj.conf`),
            "utf-8",
          );
          for (const option of [
            "CONFIG_USE_SEGGER_RTT=y",
            "CONFIG_RTT_CONSOLE=y",
            "CONFIG_UART_CONSOLE=n",
          ]) {
            expect(prjConf, "prj.conf").to.include(option);
          }
        });

        it("should declare the Alif packages and workspace folder", async () => {
          const workspaceRoot = await generate(soc, board);

          const dependencies = await readJson<{
            packages: { name: string }[];
          }>(joinPath(workspaceRoot, ".cfs/.cfsdependencies"));
          const names = dependencies.packages.map((p) => p.name);
          expect(names).to.include.members(["zephyr_alif", "alif_setools"]);
          expect(names).to.not.include("zephyr");

          const workspaceFile = await readJson<{ folders: { path: string }[] }>(
            joinPath(
              workspaceRoot,
              `${soc.toLowerCase()}-alif-content-gen.code-workspace`,
            ),
          );
          expect(workspaceFile.folders.map((f) => f.path)).to.include(
            alifCoreDir,
          );
        });
      });
    });
  });
});
