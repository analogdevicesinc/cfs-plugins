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
import { GenericPlugin } from "cfs-plugins-sdk";
import type { CfsWorkspace } from "cfs-types";
import { joinPath } from "@utilities/path-utilities.js";
import {
  deleteCreatedWorkspace,
  fileExists,
  isDebug,
  loadPluginInfo,
} from "@utilities/test-utilities.js";

const pluginInfo = await loadPluginInfo(
  "plugins/dist/alif-linux-zephyr-multicore/.cfsplugin",
);

const dataDir = "tests/unit-tests/plugins/alif-linux-zephyr-multicore/data";

const alifSoc = "AE822FA0E5597LS0";
const alifBoard = "DevKit-E8";
const linuxDir = "a32";
const heDir = "cm55_he";
const hpDir = "cm55_hp";

interface CoreLayout {
  atoc_key: string;
  cpu_id: string;
  flash_load_offset: string;
  flash_load_size: string;
}

interface Layout {
  mram_base: string;
  mram_size: string;
  cores: Record<"HE" | "HP", CoreLayout>;
}

describe("Unit test for Alif Linux + Zephyr multi-core workspace", () => {
  let genericPlugin: GenericPlugin;
  let cfsWorkspace: CfsWorkspace | undefined;

  const makeWorkspace = (
    location: string,
    workspaceName: string,
  ): CfsWorkspace => {
    const socInfo = pluginInfo.supportedSocs.find(
      (s) => s.name === alifSoc && s.board === alifBoard,
    );

    if (!socInfo) {
      expect.fail(
        `No supportedSocs entry found for soc="${alifSoc}" board="${alifBoard}"`,
      );
    }

    return {
      location,
      workspacePluginId: pluginInfo.pluginId,
      workspacePluginVersion: pluginInfo.pluginVersion,
      workspaceName,
      copyrightDate: new Date().getFullYear().toString(),
      dataModelVersion: "1.0.0",
      package: socInfo.package.toLowerCase(),
      timestamp: new Date().toISOString(),
      board: alifBoard,
      soc: alifSoc,
      projects: [
        { name: linuxDir, path: `./${linuxDir}` },
        { name: heDir, path: `./${heDir}` },
        { name: hpDir, path: `./${hpDir}` },
      ],
    };
  };

  const readText = async (
    workspace: CfsWorkspace,
    relativePath: string,
  ): Promise<string> =>
    fs.readFile(
      joinPath(workspace.location, workspace.workspaceName, relativePath),
      "utf-8",
    );

  const readJson = async <T>(
    workspace: CfsWorkspace,
    relativePath: string,
  ): Promise<T> => JSON.parse(await readText(workspace, relativePath)) as T;

  beforeEach(() => {
    genericPlugin = new GenericPlugin(pluginInfo);
    cfsWorkspace = undefined;
  });

  afterEach(async () => {
    if (!isDebug() && cfsWorkspace) {
      await deleteCreatedWorkspace(cfsWorkspace);
    }
  });

  it("should declare the single supported Alif E8 SoC/board", () => {
    const socInfo = pluginInfo.supportedSocs.find(
      (s) => s.name === alifSoc && s.board === alifBoard,
    );
    expect(
      socInfo,
      "AE822FA0E5597LS0 / DevKit-E8 must be supported",
    ).to.not.equal(undefined);
  });

  describe("GenerateWorkspace_ShouldEmitLinuxAndBothZephyrProjects", () => {
    it(`For ${alifSoc} soc with ${alifBoard} board`, async () => {
      cfsWorkspace = makeWorkspace(
        dataDir,
        `${alifSoc.toLowerCase()}-linux-zephyr-multicore-gen`,
      );

      await genericPlugin.generateWorkspace(cfsWorkspace);

      const workspaceRoot = joinPath(
        cfsWorkspace.location,
        cfsWorkspace.workspaceName,
      );

      const expectedFiles = [
        `${linuxDir}/scripts/linux_images.py`,
        `${linuxDir}/scripts/list_linux_images.py`,
        `${linuxDir}/scripts/flash_multicore.py`,
        `${linuxDir}/scripts/multicore_layout.json`,
        `${linuxDir}/scripts/configure_setools.py`,
        `${linuxDir}/.vscode/settings.json`,
        `${linuxDir}/.vscode/cfs.tasks.json`,
        `${linuxDir}/README.md`,
        ".cfs/.cfsdependencies",
        ...[heDir, hpDir].flatMap((dir) => [
          `${dir}/CMakeLists.txt`,
          `${dir}/prj.conf`,
          `${dir}/README.md`,
          `${dir}/src/main.c`,
          `${dir}/scripts/release_m55_mailbox.py`,
          `${dir}/.vscode/settings.json`,
          `${dir}/.vscode/launch.json`,
          `${dir}/.vscode/cfs.tasks.json`,
          `${dir}/.vscode/c_cpp_properties.json`,
        ]),
      ];
      for (const relPath of expectedFiles) {
        expect(
          await fileExists(joinPath(workspaceRoot, relPath)),
          `${relPath} should be emitted`,
        ).to.equal(true);
      }

      // The dependency superset: Linux images and SETools to flash, Zephyr SDK
      // and toolchain to build the M55 projects.
      const dependencies = await readJson<{ packages: { name: string }[] }>(
        cfsWorkspace,
        ".cfs/.cfsdependencies",
      );
      expect(dependencies.packages.map((pkg) => pkg.name)).to.include.members([
        "cfs_base_plugins",
        "alif_linux_images",
        "alif_setools",
        "zephyr_alif",
        "zephyr_arm_toolchain",
      ]);

      // The multi-root workspace holds the .cfs folder plus all three projects.
      const codeWorkspace = await readJson<{
        folders: { path: string }[];
        tasks: { tasks: { args: string[]; runOptions: { runOn?: string } }[] };
      }>(cfsWorkspace, `${cfsWorkspace.workspaceName}.code-workspace`);
      expect(
        codeWorkspace.folders.map((folder) => folder.path),
      ).to.have.members([".cfs", linuxDir, heDir, hpDir]);
      const listTask = codeWorkspace.tasks.tasks[0];
      expect(listTask.args).to.include(
        "${workspaceFolder:a32}/scripts/list_linux_images.py",
      );
      expect(
        listTask.args.some((arg) => arg.includes("${cfs:")),
        "no ${cfs:} variables in workspace task",
      ).to.equal(false);
      expect(listTask.runOptions.runOn).to.equal("folderOpen");
    });
  });

  describe("GenerateWorkspace_ShouldConfigureLinuxFlashTask", () => {
    it(`For ${alifSoc} soc with ${alifBoard} board`, async () => {
      cfsWorkspace = makeWorkspace(
        dataDir,
        `${alifSoc.toLowerCase()}-linux-zephyr-multicore-flash`,
      );

      await genericPlugin.generateWorkspace(cfsWorkspace);

      const settings = await readJson<Record<string, string | boolean>>(
        cfsWorkspace,
        `${linuxDir}/.vscode/settings.json`,
      );
      expect(settings["cfs.project.target"]).to.equal(alifSoc);
      expect(settings["cfs.project.firmwarePlatform"]).to.equal("Linux");
      // The Zephyr debug configurations reach Linux over SSH before they
      // start, so the default image is the one with an SSH server.
      expect(settings["cfs.alif.linuxImage"]).to.equal("BASE_IMAGE2_SCP_SSH");
      expect(settings["cfs.alif.skipOspi"]).to.equal(false);

      const { tasks } = await readJson<{
        tasks: {
          label: string;
          args: string[];
          runOptions?: { runOn?: string };
        }[];
      }>(cfsWorkspace, `${linuxDir}/.vscode/cfs.tasks.json`);

      const flashTask = tasks.find(
        (task) => task.label === "Flash multi-core system",
      );
      if (!flashTask) {
        expect.fail('"Flash multi-core system" task present');
      }
      expect(flashTask.args).to.include(
        "${workspaceFolder}/scripts/flash_multicore.py",
      );
      const argAfter = (flag: string): string | undefined => {
        const index = flashTask.args.indexOf(flag);
        return index === -1 ? undefined : flashTask.args[index + 1];
      };
      expect(argAfter("--image")).to.equal("${config:cfs.alif.linuxImage}");
      expect(argAfter("--soc")).to.equal("${config:cfs.project.target}");
      expect(argAfter("--skip-ospi")).to.equal("${config:cfs.alif.skipOspi}");

      // Erase always clears the OSPI when the image uses it, so it must not
      // pick up cfs.alif.skipOspi from the flash task.
      const eraseTask = tasks.find(
        (task) => task.label === "Erase multi-core system",
      );
      if (!eraseTask) {
        expect.fail('"Erase multi-core system" task present');
      }
      expect(eraseTask.args).to.include(
        "${workspaceFolder}/scripts/flash_multicore.py",
      );
      expect(eraseTask.args).to.include("--erase");
      expect(eraseTask.args).to.not.include("--skip-ospi");
      const eraseArgAfter = (flag: string): string | undefined => {
        const index = eraseTask.args.indexOf(flag);
        return index === -1 ? undefined : eraseTask.args[index + 1];
      };
      expect(eraseArgAfter("--image")).to.equal(
        "${config:cfs.alif.linuxImage}",
      );
      expect(eraseArgAfter("--jlink-path")).to.equal(
        "${command:cfs.jlink.setJlinkPath}",
      );
      expect(eraseArgAfter("--soc")).to.equal("${config:cfs.project.target}");

      const listTask = tasks.find(
        (task) => task.label === "List Linux images for flash",
      );
      if (!listTask) {
        expect.fail('"List Linux images for flash" task present');
      }
      expect(listTask.args).to.not.include("--skip-if-exists");
      expect(listTask.runOptions?.runOn).to.equal(undefined);
    });
  });

  describe("GenerateWorkspace_ShouldLinkEachZephyrProjectAtItsMramAddress", () => {
    it(`For ${alifSoc} soc with ${alifBoard} board`, async () => {
      cfsWorkspace = makeWorkspace(
        dataDir,
        `${alifSoc.toLowerCase()}-linux-zephyr-multicore-layout`,
      );

      await genericPlugin.generateWorkspace(cfsWorkspace);

      const layout = await readJson<Layout>(
        cfsWorkspace,
        `${linuxDir}/scripts/multicore_layout.json`,
      );

      // prj.conf (what the Zephyr build links with) and multicore_layout.json
      // (what the flash task places in the ATOC) are separate files; they must
      // agree or the flash task would refuse to write the image.
      const cores = [
        { dir: heDir, layout: layout.cores.HE, board: "rtss_he" },
        { dir: hpDir, layout: layout.cores.HP, board: "rtss_hp" },
      ];
      for (const core of cores) {
        const prjConf = await readText(cfsWorkspace, `${core.dir}/prj.conf`);
        expect(prjConf).to.match(
          new RegExp(
            `^CONFIG_FLASH_LOAD_OFFSET=${core.layout.flash_load_offset}$`,
            "mi",
          ),
        );
        expect(prjConf).to.match(
          new RegExp(
            `^CONFIG_FLASH_LOAD_SIZE=${core.layout.flash_load_size}$`,
            "mi",
          ),
        );
        // The console goes over SEGGER RTT so it does not compete with the
        // Linux console for the board's single USB serial port. The Alif E8
        // SoC Kconfig does not select HAS_SEGGER_RTT, so each project's own
        // Kconfig has to unlock it or CONFIG_USE_SEGGER_RTT is silently dropped.
        expect(prjConf).to.match(/^CONFIG_USE_SEGGER_RTT=y$/m);
        expect(prjConf).to.match(/^CONFIG_RTT_CONSOLE=y$/m);
        expect(prjConf).to.match(/^CONFIG_UART_CONSOLE=n$/m);
        const kconfig = await readText(cfsWorkspace, `${core.dir}/Kconfig`);
        expect(kconfig).to.match(/select HAS_SEGGER_RTT/);
        expect(kconfig).to.match(/source "Kconfig.zephyr"/);

        // With the console on RTT neither core needs a UART, so no overlay may
        // select one. Only HP has an overlay (for the second LED).
        if (core.dir === hpDir) {
          const overlay = await readText(
            cfsWorkspace,
            `${core.dir}/app.overlay`,
          );
          expect(overlay).to.not.match(/zephyr,console\s*=\s*&uart/);
        }

        const settings = await readJson<Record<string, string>>(
          cfsWorkspace,
          `${core.dir}/.vscode/settings.json`,
        );
        expect(settings["cfs.project.board"]).to.equal(
          `alif_e8_dk/ae822fa0e5597xx0/${core.board}`,
        );
      }

      // The two images must be laid out HP then HE, inside MRAM, without overlap.
      const base = Number(layout.mram_base);
      const end = base + Number(layout.mram_size);
      const hp = layout.cores.HP;
      const he = layout.cores.HE;
      const hpStart = base + Number(hp.flash_load_offset);
      const heStart = base + Number(he.flash_load_offset);
      expect(hpStart + Number(hp.flash_load_size)).to.be.at.most(heStart);
      expect(heStart + Number(he.flash_load_size)).to.be.at.most(end);
      expect(hp.cpu_id).to.equal("M55_HP");
      expect(he.cpu_id).to.equal("M55_HE");
    });
  });

  describe("GenerateWorkspace_ShouldNotOfferZephyrFlashTasks", () => {
    it(`For ${alifSoc} soc with ${alifBoard} board`, async () => {
      cfsWorkspace = makeWorkspace(
        dataDir,
        `${alifSoc.toLowerCase()}-linux-zephyr-multicore-tasks`,
      );

      await genericPlugin.generateWorkspace(cfsWorkspace);

      // west flash and the erase task write their own ATOC and would wipe Linux
      // from MRAM, so the Zephyr projects only get build tasks, and the ones
      // which their debug configurations run.
      const expectedTasks = [
        "build",
        "pristine build",
        "clean",
        "stop RTT server",
        "Release M55 mailbox",
        "pre-launch-tasks",
      ];
      for (const dir of [heDir, hpDir]) {
        const { tasks } = await readJson<{
          tasks: { label: string; id: string; command?: string }[];
        }>(cfsWorkspace, `${dir}/.vscode/cfs.tasks.json`);
        expect(tasks.map((task) => task.id)).to.have.members(expectedTasks);
        const text = JSON.stringify(tasks);
        expect(text).to.not.include("west flash");
        expect(text).to.not.include("app-write-mram");
      }
    });
  });

  describe("GenerateWorkspace_ShouldRunPreLaunchTasksBeforeDebug", () => {
    it(`For ${alifSoc} soc with ${alifBoard} board`, async () => {
      cfsWorkspace = makeWorkspace(
        dataDir,
        `${alifSoc.toLowerCase()}-linux-zephyr-multicore-debug`,
      );

      await genericPlugin.generateWorkspace(cfsWorkspace);

      interface Launch {
        configurations: {
          name: string;
          preLaunchTask?: string;
          serverArgs: string[];
          chainedConfigurations?: {
            launches: { overrides?: { preLaunchTask?: string | null } }[];
          };
        }[];
      }

      // The flash task leaves a J-Link GDB server serving the HP core's RTT. A
      // debug server for HP cannot bind the RTT port until that one is stopped,
      // and one for HE would carry the HP output on its own port.
      //
      // While Linux holds the ACCESS_REQUEST of its mailbox channels to an M55
      // core, that core's reset request is dropped and J-Link resets the whole
      // SoC instead, so they are released over SSH before a session starts.
      const stopRttCommand =
        '-B "${workspaceFolder}/../a32/scripts/rtt_server.py" --stop';
      const releaseMailboxCommand =
        '-B "${workspaceFolder}/scripts/release_m55_mailbox.py" all';
      // CFS appends the args to the command as written, so the interpreter is
      // quoted in case the SDK path has spaces in it. cmd.exe strips a leading
      // quote from its command line, hence "call" on Windows.
      const windowsPython =
        'call "${config:cfs.sdk.path}/Tools/python/python.exe"';
      const posixPython = '"${config:cfs.sdk.path}/Tools/python/bin/python"';
      const quotedInterpreter = {
        windows: { command: windowsPython },
        osx: { command: posixPython },
        linux: { command: posixPython },
      };
      for (const dir of [heDir, hpDir]) {
        const { tasks } = await readJson<{
          tasks: {
            label: string;
            args?: string[];
            windows?: { command: string };
            osx?: { command: string };
            linux?: { command: string };
          }[];
        }>(cfsWorkspace, `${dir}/.vscode/cfs.tasks.json`);
        const stopTask = tasks.find((task) => task.label === "stop RTT server");
        if (!stopTask) {
          expect.fail(`"stop RTT server" task present in ${dir}`);
        }
        expect(stopTask.args, dir).to.deep.equal([
          "-B",
          "${workspaceFolder}/../a32/scripts/rtt_server.py",
          "--stop",
        ]);
        expect(stopTask, dir).to.deep.include(quotedInterpreter);

        const releaseTask = tasks.find(
          (task) => task.label === "Release M55 mailbox",
        );
        if (!releaseTask) {
          expect.fail(`"Release M55 mailbox" task present in ${dir}`);
        }
        expect(releaseTask.args, dir).to.deep.equal([
          "-B",
          "${workspaceFolder}/scripts/release_m55_mailbox.py",
          "all",
        ]);
        expect(releaseTask, dir).to.deep.include(quotedInterpreter);

        // The debug configurations run both steps as one task: the mailbox is
        // only released once the RTT server has been stopped.
        const preLaunchTask = tasks.find(
          (task) => task.label === "Pre-launch tasks",
        );
        if (!preLaunchTask) {
          expect.fail(`"Pre-launch tasks" task present in ${dir}`);
        }
        const platforms = [
          {
            name: "windows",
            python: windowsPython,
            command: preLaunchTask.windows?.command,
          },
          {
            name: "osx",
            python: posixPython,
            command: preLaunchTask.osx?.command,
          },
          {
            name: "linux",
            python: posixPython,
            command: preLaunchTask.linux?.command,
          },
        ];
        for (const { name, python, command } of platforms) {
          expect(command, `${dir} on ${name}`).to.equal(
            `${python} ${stopRttCommand} && ${python} ${releaseMailboxCommand}`,
          );
        }
      }
      for (const relPath of [
        `${linuxDir}/scripts/rtt_server.py`,
        `${heDir}/scripts/release_m55_mailbox.py`,
        `${hpDir}/scripts/release_m55_mailbox.py`,
      ]) {
        expect(
          await fileExists(
            joinPath(
              cfsWorkspace.location,
              cfsWorkspace.workspaceName,
              relPath,
            ),
          ),
          `${relPath}, which the tasks run, should be emitted`,
        ).to.equal(true);
      }

      const hpLaunch = await readJson<Launch>(
        cfsWorkspace,
        `${hpDir}/.vscode/launch.json`,
      );
      expect(hpLaunch.configurations).to.have.lengthOf(2);
      for (const configuration of hpLaunch.configurations) {
        expect(configuration.serverArgs, configuration.name).to.deep.equal([
          "-rtttelnetport",
          "19021",
        ]);
        expect(configuration.preLaunchTask, configuration.name).to.equal(
          "CFS: Pre-launch tasks",
        );
      }

      // HE serves RTT on its own port and runs the pre-launch tasks too. When
      // it is chained from the HP multi-core session they have already run.
      expect(
        hpLaunch.configurations[1].chainedConfigurations?.launches[0].overrides
          ?.preLaunchTask,
      ).to.equal(null);
      const heLaunch = await readJson<Launch>(
        cfsWorkspace,
        `${heDir}/.vscode/launch.json`,
      );
      expect(heLaunch.configurations).to.have.lengthOf(1);
      expect(heLaunch.configurations[0].serverArgs).to.deep.equal([
        "-rtttelnetport",
        "19022",
      ]);
      expect(heLaunch.configurations[0].preLaunchTask).to.equal(
        "CFS: Pre-launch tasks",
      );
    });
  });
});
