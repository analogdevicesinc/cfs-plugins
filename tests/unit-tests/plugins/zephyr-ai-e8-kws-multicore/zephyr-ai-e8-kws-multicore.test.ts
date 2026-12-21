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
import { assert, expect } from "chai";
import { GenericPlugin } from "cfs-plugins-sdk";
import type { CfsWorkspace } from "cfs-types";
import { runWorkspacePluginSuite } from "@services/WorkspacePluginSuite.js";
import { joinPath } from "@utilities/path-utilities.js";
import {
  deleteCreatedWorkspace,
  fileExists,
  isDebug,
  loadPluginInfo,
  zephyrBoardCodeGenFiles,
} from "@utilities/test-utilities.js";

const pluginInfo = await loadPluginInfo(
  "plugins/dist/zephyr-ai-e8-kws-multicore/.cfsplugin",
);

const dataDir = "tests/unit-tests/plugins/zephyr-ai-e8-kws-multicore/data";
const zephyrPluginId = "com.analog.project.zephyr.plugin";

const cores = [
  { id: "M55_HE", dir: "cm55_he", npu: "NPU_HE", rtss: "rtss_he" },
  { id: "M55_HP", dir: "cm55_hp", npu: "NPU_HP", rtss: "rtss_hp" },
];

const projects = cores.map((c) => ({ name: c.dir, path: `./${c.dir}` }));

const coreWorkspaceFiles = (dir: string): string[] => [
  `${dir}/.vscode/c_cpp_properties.json`,
  `${dir}/.vscode/cfs.tasks.json`,
  `${dir}/.vscode/launch.json`,
  `${dir}/.vscode/settings.json`,
  `${dir}/Alif-Semiconductor-Software-License-Agreement.txt`,
  `${dir}/CMakeLists.txt`,
  `${dir}/Kconfig`,
  `${dir}/app.overlay`,
  `${dir}/kws.tflite`,
  `${dir}/kws_input.bin`,
  `${dir}/prj.conf`,
  `${dir}/scripts/configure_setools.py`,
  `${dir}/src/hp_log.hpp`,
  `${dir}/src/main.cpp`,
];

// The project plugin skips the board overlay for Alif SoCs, so only the board
// conf is generated; each project's AIModels entry adds aimodels.cmake.
const codeGenFiles = (project: {
  PlatformConfig: { ZephyrBoardName: string };
}): string[] => [
  ...zephyrBoardCodeGenFiles(project).filter((f) => f.endsWith(".conf")),
  "aimodels.cmake",
];

runWorkspacePluginSuite(pluginInfo, {
  suiteTitle: "Unit test for Zephyr Multicore KWS E8",
  dataDir,
  projects,
  buildWorkspacePrefix: "e8-kws",
  buildable: true,
  buildEachProject: true,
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
    "{{workspaceName}}.code-workspace",
    "cm55_he/README.rst",
    ...cores.flatMap((c) => coreWorkspaceFiles(c.dir)),
  ],
  codeGenProjects: cores.map((c) => ({
    projectId: c.id,
    pluginId: zephyrPluginId,
    files: codeGenFiles,
  })),
});

// What each supported SoC renders to. The AE402 (E4) only exists as an
// emulated part on the E8 DK: it has its own Zephyr board variant and J-Link
// device, but the SE tools are always configured for the AE822 silicon, so
// its flash runner's device is overridden to match them.
interface SocExpectation {
  boardVariant: string;
  jlinkDevice: string;
  seToolsPart: string;
  flashArgs: string;
  heConsoleDevice: string;
}

const socExpectations: Record<string, SocExpectation> = {
  AE822FA0E5597LS0: {
    boardVariant: "alif_e8_dk/ae822fa0e5597xx0",
    jlinkDevice: "AE822FA0E5597",
    seToolsPart: "AE822FA0E5597LS0",
    flashArgs: "",
    heConsoleDevice: "AE822FA0E5597_HE",
  },
  AE402FA0E5597LE0: {
    boardVariant: "alif_e8_dk/ae402fa0e5597xx0",
    jlinkDevice: "AE402FA0E5597",
    seToolsPart: "AE822FA0E5597LS0",
    flashArgs: " --device=AE822FA0E5597_HP",
    heConsoleDevice: "AE402FA0E5597_HE",
  },
};

const platforms = ["windows", "osx", "linux"] as const;

type PlatformTask = {
  label: string;
  dependsOn?: string[];
} & Partial<Record<(typeof platforms)[number], { command: string }>>;

const multiCoreTasks = [
  "Flash & Run Multi-core (Jlink)",
  "Prepare Multi-core Debug (Jlink)",
];

// The background J-Link GDB servers the prepare task stops: the one any Alif
// example leaves on RTT port 19021 and the one a CM55_HP "flash & run" leaves
// on 19022, which the chained CM55_HP debug session needs.
const backgroundServers =
  "-device [^ ]+ -if SWD -nohalt -nogui( -rtttelnetport 19021| -port 2341 -swoport 2342 -telnetport 2343 -rtttelnetport 19022)";

describe("Unit test for Zephyr Multicore KWS E8 (rendered content)", () => {
  it("covers every supported SoC", () => {
    expect(
      pluginInfo.supportedSocs.map((s) => s.name.toUpperCase()),
    ).to.have.members(Object.keys(socExpectations));
  });

  it("stops background RTT servers but not a debugger's", () => {
    const server = "/opt/SEGGER/JLink/JLinkGDBServerCLExe";
    // PowerShell's -Match ignores case, so a pattern that is safe when
    // case-insensitive is safe for pkill too.
    const matcher = new RegExp(backgroundServers, "i");
    for (const args of [
      "-device AE822FA0E5597_HE -if SWD -nohalt -nogui -rtttelnetport 19021",
      "-device AB1C1F4M51820PH -if SWD -nohalt -nogui -rtttelnetport 19021",
      "-device AE402FA0E5597_HP -if SWD -nohalt -nogui -port 2341 -swoport 2342 -telnetport 2343 -rtttelnetport 19022",
    ]) {
      expect(matcher.test(`${server} ${args}`), args).to.equal(true);
    }
    for (const args of [
      "-singlerun -nogui -if swd -port 50000 -swoport 50001 -telnetport 50002 -device AE822FA0E5597_HE -rtttelnetport 19021",
      "-singlerun -nogui -if swd -port 50003 -swoport 50004 -telnetport 50005 -device AE822FA0E5597_HP -rtttelnetport 19022",
      "-device AE822FA0E5597_HP -if SWD -nohalt -nogui -port 2341 -swoport 2342 -telnetport 2343 -rtttelnetport 19023",
    ]) {
      expect(matcher.test(`${server} ${args}`), args).to.equal(false);
    }
  });

  for (const socInfo of pluginInfo.supportedSocs) {
    describe(socInfo.name, () => {
      const soc = socExpectations[socInfo.name.toUpperCase()];
      const cfsWorkspace: CfsWorkspace = {
        location: dataDir,
        workspacePluginId: pluginInfo.pluginId,
        workspacePluginVersion: pluginInfo.pluginVersion,
        workspaceName: `${socInfo.name.toLowerCase()}-content-gen`,
        copyrightDate: new Date().getFullYear().toString(),
        dataModelVersion: "1.0.0",
        package: socInfo.package.toLowerCase(),
        timestamp: new Date().toISOString(),
        board: socInfo.board ?? "",
        soc: socInfo.name,
        projects,
      };

      afterEach(async () => {
        if (!isDebug()) {
          await deleteCreatedWorkspace(cfsWorkspace);
        }
      });

      it("should map each core to its own NPU, model and dataset, with the multi-core flash task on HP only", async () => {
        await new GenericPlugin(pluginInfo).generateWorkspace(cfsWorkspace);

        const workspacePath = joinPath(
          cfsWorkspace.location,
          cfsWorkspace.workspaceName,
        );
        const readJson = async <T>(file: string): Promise<T> =>
          JSON.parse(
            await fs.readFile(joinPath(workspacePath, file), "utf-8"),
          ) as T;

        const cfsConfig = await readJson<{
          Projects: {
            CoreId: string;
            PlatformConfig: { ProjectName: string; ZephyrBoardName: string };
            AIModels: {
              Files: { Model: string; Dataset: string };
              Target: { Core: string; Accelerator: string };
            }[];
          }[];
        }>(
          `.cfs/${socInfo.name.toLowerCase()}-${cfsWorkspace.package}.cfsconfig`,
        );
        expect(cfsConfig.Projects.map((p) => p.CoreId)).to.deep.equal(
          cores.map((c) => c.id),
        );

        for (const core of cores) {
          const project = cfsConfig.Projects.find((p) => p.CoreId === core.id);
          assert.exists(project, `No ${core.id} project in the cfsconfig`);
          const boardName = `${soc.boardVariant}/${core.rtss}`;

          expect(project.PlatformConfig).to.include({
            ProjectName: core.dir,
            ZephyrBoardName: boardName,
          });

          // Each core runs its own copy of the model on its own NPU.
          expect(project.AIModels).to.have.lengthOf(1);
          const [aiModel] = project.AIModels;
          expect(aiModel.Target).to.deep.equal({
            Core: core.id,
            Accelerator: core.npu,
          });
          for (const ref of [aiModel.Files.Model, aiModel.Files.Dataset]) {
            expect(ref, `${core.id} AIModels path`).to.match(
              new RegExp(`^\\./${core.dir}/`),
            );
            expect(
              await fileExists(joinPath(workspacePath, ref)),
              `${ref} should exist in the workspace`,
            ).to.equal(true);
          }

          const settings = await readJson<Record<string, string>>(
            `${core.dir}/.vscode/settings.json`,
          );
          expect(settings["cfs.project.board"]).to.equal(boardName);
          expect(settings["cfs.jlink.device"]).to.equal(
            `${soc.jlinkDevice}_${core.id.slice(-2)}`,
          );

          // Flashing needs both binaries, so only HP carries the multi-core task.
          const { tasks } = await readJson<{ tasks: PlatformTask[] }>(
            `${core.dir}/.vscode/cfs.tasks.json`,
          );
          const labels = tasks.map((t) => t.label);
          expect(labels).to.include.members(["build", "clean", "erase"]);

          const erase = tasks.find((t) => t.label === "erase");
          assert.exists(erase, `No erase task for ${core.id}`);
          for (const os of platforms) {
            assert.exists(erase[os], `No ${os} erase command for ${core.id}`);
            expect(erase[os].command, `${core.id} erase ${os}`).to.include(
              `configure_setools.py" ${soc.seToolsPart} --erase`,
            );
          }

          const flashRun = tasks.find((t) => t.label === multiCoreTasks[0]);
          const prepare = tasks.find((t) => t.label === multiCoreTasks[1]);
          if (core.id !== "M55_HP") {
            for (const task of [flashRun, prepare]) {
              expect(task, `${core.id} has no multi-core flash task`).to.equal(
                undefined,
              );
            }
            continue;
          }

          // The prepare task must stop any background RTT server before
          // flashing and never start one, so the HE debugger connects first.
          // Other Alif examples leave a server for another device on either
          // session's RTT port, so the cleanup matches it whatever its device.
          assert.exists(prepare, "No multi-core prepare task for M55_HP");
          for (const os of platforms) {
            const where = `${socInfo.name} multi-core prepare ${os}`;
            assert.exists(prepare[os], `No ${where} command`);
            const { command } = prepare[os];
            expect(command, `${where} HE build target`).to.include(
              ` -b ${soc.boardVariant}/rtss_he `,
            );
            expect(command, `${where} SE-tools part`).to.include(
              `configure_setools.py" ${soc.seToolsPart} && `,
            );
            expect(command, `${where} flash-device override`).to.include(
              `&& west flash${soc.flashArgs} --he-bin `,
            );
            const pkillPattern = `[J]LinkGDBServerCLExe ${backgroundServers}`;
            const stopServers =
              os === "windows"
                ? `Where-Object CommandLine -Match '${backgroundServers}' | Invoke-CimMethod -MethodName Terminate`
                : `pkill -f '${pkillPattern}'`;
            expect(command, `${where} stops both RTT servers`).to.include(
              stopServers,
            );
            expect(
              command.indexOf(stopServers),
              `${where} cleans up before flashing`,
            ).to.be.below(command.indexOf(" && west flash "));
            // Linux pkill does not skip its parent shell, whose command line
            // is this whole task command.
            expect(
              new RegExp(pkillPattern).test(command),
              `${where} cleanup must not match its own shell`,
            ).to.equal(false);
            expect(
              command.match(/\[?J\]?LinkGDBServerCL/g),
              `${where} must not start an RTT server`,
            ).to.have.lengthOf(1);
            expect(command).to.not.match(/Start-Process|nohup/);
          }

          // "Flash & Run" builds and flashes through the prepare task, so its
          // own command only starts the background RTT server.
          assert.exists(flashRun, "No multi-core flash task for M55_HP");
          expect(flashRun.dependsOn).to.deep.equal([multiCoreTasks[1]]);
          for (const os of platforms) {
            const where = `${socInfo.name} multi-core flash ${os}`;
            assert.exists(flashRun[os], `No ${where} command`);
            const { command } = flashRun[os];
            expect(command, `${where} must not flash again`).to.not.match(
              /west (?:build|flash)/,
            );
            expect(command, `${where} starts the RTT server`).to.match(
              /(?:Start-Process|nohup) [^]*JLinkGDBServerCL/,
            );
            expect(command, `${where} HE console device`).to.include(
              `-device ${soc.heConsoleDevice} -if SWD -nohalt -nogui -rtttelnetport 19021`,
            );
          }

          // Debugging must not inherit the background HE RTT server that
          // "Flash & Run" leaves running, so it uses the flash-only task.
          const { configurations } = await readJson<{
            configurations: {
              name: string;
              preLaunchTask?: string;
              device?: string;
              serverArgs?: string[];
              chainedConfigurations?: {
                launches: {
                  name: string;
                  overrides: { serverArgs?: string[] };
                }[];
              };
            }[];
          }>(`${core.dir}/.vscode/launch.json`);
          const multiCoreConfigs = configurations.filter((c) =>
            c.name.startsWith("CFS: Multi-core Debug"),
          );
          expect(multiCoreConfigs.map((c) => c.preLaunchTask)).to.deep.equal([
            "CFS: Prepare Multi-core Debug (Jlink)",
          ]);

          // J-Link serves RTT only to the first connection, and CM55_HE prints
          // both cores' output, so the CM55_HE session must launch first.
          const [multiCore] = multiCoreConfigs;
          expect(multiCore.device).to.equal(soc.heConsoleDevice);
          expect(multiCore.serverArgs).to.deep.equal([
            "-rtttelnetport",
            "19021",
          ]);
          const { chainedConfigurations } = multiCore;
          assert.exists(chainedConfigurations, "No chained CM55_HP session");
          const chained = chainedConfigurations.launches;
          expect(chained.map((l) => l.name)).to.deep.equal([
            "CFS: Debug with JlinkGDBServer and JLink (ARM Embedded) (CM55_HP)",
          ]);
          expect(chained[0].overrides.serverArgs).to.deep.equal([
            "-rtttelnetport",
            "19022",
          ]);
        }
      });
    });
  }
});
