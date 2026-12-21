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
  "plugins/dist/alif-linux-image/.cfsplugin",
);

const dataDir = "tests/unit-tests/plugins/alif-linux-image/data";

// The workspace emits the whole Linux flashing project itself (the Zephyr
// pattern): every project file is under the `linux/` folder, so there is no
// separate project-plugin invocation. The single supported SoC is the Ensemble
// E8, which has no pinned SoC data model, so there is no code-generation step.
const alifSoc = "AE822FA0E5597LS0";
const alifBoard = "DevKit-E8";
const projectDir = "linux";

describe("Unit test for Alif Linux Image workspace", () => {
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
      projects: [{ name: projectDir, path: `./${projectDir}` }],
    };
  };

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

  describe("GenerateWorkspace_ShouldEmitLinuxProjectFolder", () => {
    it(`For ${alifSoc} soc with ${alifBoard} board`, async () => {
      cfsWorkspace = makeWorkspace(
        dataDir,
        `${alifSoc.toLowerCase()}-linux-workspace-gen`,
      );

      await genericPlugin.generateWorkspace(cfsWorkspace);

      const workspaceRoot = joinPath(
        cfsWorkspace.location,
        cfsWorkspace.workspaceName,
      );

      // The regression this test guards: the `linux/` project folder and its
      // deliverables must be emitted by the workspace plugin itself.
      const expectedProjectFiles = [
        `${projectDir}/scripts/linux_images.py`,
        `${projectDir}/scripts/list_linux_images.py`,
        `${projectDir}/scripts/flash_linux_image.py`,
        `${projectDir}/scripts/configure_setools.py`,
        `${projectDir}/.vscode/settings.json`,
        `${projectDir}/.vscode/cfs.tasks.json`,
        `${projectDir}/README.md`,
      ];
      for (const relPath of expectedProjectFiles) {
        expect(
          await fileExists(joinPath(workspaceRoot, relPath)),
          `${relPath} should be emitted into the linux project folder`,
        ).to.equal(true);
      }

      // Workspace-level artifacts. The workspace plugin emits the whole
      // `linux/` folder itself and no longer generates a .cfsconfig; the .cfs
      // folder holds only the dependency manifest.
      expect(
        await fileExists(joinPath(workspaceRoot, ".cfs", ".cfsdependencies")),
        ".cfsdependencies should be generated",
      ).to.equal(true);

      // The merged dependency superset the Linux flash flow needs.
      const dependencies = JSON.parse(
        await fs.readFile(
          joinPath(workspaceRoot, ".cfs", ".cfsdependencies"),
          "utf-8",
        ),
      ) as { packages: { name: string }[] };
      const packageNames = dependencies.packages.map((pkg) => pkg.name);
      expect(packageNames).to.include.members([
        "cfs_base_plugins",
        "alif_linux_images",
        "alif_setools",
      ]);

      // settings.json targets the Linux firmware platform.
      const settings = JSON.parse(
        await fs.readFile(
          joinPath(workspaceRoot, `${projectDir}/.vscode/settings.json`),
          "utf-8",
        ),
      ) as Record<string, string>;
      expect(settings["cfs.project.target"]).to.equal(alifSoc);
      expect(settings["cfs.project.firmwarePlatform"]).to.equal("Linux");

      // The multi-root .code-workspace lists both the .cfs and linux folders.
      const codeWorkspace = JSON.parse(
        await fs.readFile(
          joinPath(
            workspaceRoot,
            `${cfsWorkspace.workspaceName}.code-workspace`,
          ),
          "utf-8",
        ),
      ) as {
        folders: { path: string }[];
        tasks: {
          tasks: {
            args: string[];
            runOptions: { runOn?: string };
          }[];
        };
      };
      const folderPaths = codeWorkspace.folders.map((folder) => folder.path);
      expect(folderPaths).to.include.members([".cfs", projectDir]);

      // ${cfs:...} variables are only resolved in cfs.tasks.json, so the
      // workspace-level task must not use them: it targets the linux folder
      // explicitly (workspaceFolder alone resolves to .cfs) and lets the
      // script locate the images package.
      const workspaceListTask = codeWorkspace.tasks.tasks[0];
      expect(workspaceListTask.args).to.include(
        "${workspaceFolder:linux}/scripts/list_linux_images.py",
      );
      expect(workspaceListTask.args).to.include("--cfs-cli");
      expect(
        workspaceListTask.args.some((arg) => arg.includes("${cfs:")),
        "no ${cfs:} variables in workspace task",
      ).to.equal(false);
      expect(workspaceListTask.runOptions.runOn).to.equal("folderOpen");

      // The flash task invokes the Linux flashing script and forwards the
      // target SoC (cfs.project.target) so configure_setools is not hard-wired
      // to the E8.
      const { tasks } = JSON.parse(
        await fs.readFile(
          joinPath(workspaceRoot, `${projectDir}/.vscode/cfs.tasks.json`),
          "utf-8",
        ),
      ) as {
        tasks: {
          label: string;
          args: string[];
          runOptions?: { runOn?: string };
        }[];
      };
      const flashTask = tasks.find(
        (task) => task.label === "Flash Linux image",
      );
      expect(flashTask, '"Flash Linux image" task present').to.not.equal(
        undefined,
      );
      expect(flashTask?.args).to.include(
        "${workspaceFolder}/scripts/flash_linux_image.py",
      );
      // The SoC is passed as --soc ${config:cfs.project.target}.
      const socArgIndex = flashTask?.args.indexOf("--soc") ?? -1;
      expect(socArgIndex, "--soc argument present").to.not.equal(-1);
      expect(flashTask?.args[socArgIndex + 1]).to.equal(
        "${config:cfs.project.target}",
      );

      // The erase task runs the same script with --erase. It always erases the
      // OSPI when the image uses it, so it must not pass --skip-ospi.
      const eraseTask = tasks.find(
        (task) => task.label === "Erase Linux image",
      );
      expect(eraseTask, '"Erase Linux image" task present').to.not.equal(
        undefined,
      );
      expect(eraseTask?.args).to.include(
        "${workspaceFolder}/scripts/flash_linux_image.py",
      );
      expect(eraseTask?.args).to.include("--erase");
      expect(eraseTask?.args).to.not.include("--skip-ospi");
      const eraseImageIndex = eraseTask?.args.indexOf("--image") ?? -1;
      expect(eraseImageIndex, "--image argument present").to.not.equal(-1);
      expect(eraseTask?.args[eraseImageIndex + 1]).to.equal(
        "${config:cfs.alif.linuxImage}",
      );
      const eraseSocIndex = eraseTask?.args.indexOf("--soc") ?? -1;
      expect(eraseSocIndex, "--soc argument present").to.not.equal(-1);
      expect(eraseTask?.args[eraseSocIndex + 1]).to.equal(
        "${config:cfs.project.target}",
      );

      // The image-listing task lets the user discover which image folder names
      // the installed package offers (the values cfs.alif.linuxImage accepts).
      // It runs the same script in --list mode against the images package root
      // and does not need the flash tool, J-Link, or SoC. Its label must
      // contain "flash" so CFS surfaces it in the flash Actions list.
      const listTask = tasks.find(
        (task) => task.label === "List Linux images for flash",
      );
      if (!listTask) {
        expect.fail('"List Linux images for flash" task present');
      }
      expect(listTask.args).to.include(
        "${workspaceFolder}/scripts/list_linux_images.py",
      );
      const imagesDirIndex = listTask.args.indexOf("--images-dir");
      expect(imagesDirIndex, "--images-dir argument present").to.not.equal(-1);
      expect(listTask.args[imagesDirIndex + 1]).to.equal(
        "${cfs:tool.path.alif.linux_images}",
      );
      // --list also writes IMAGES.md (concatenated image READMEs) to the
      // workspace root so the descriptions open in the editor.
      const imagesMdIndex = listTask.args.indexOf("--images-md");
      expect(imagesMdIndex, "--images-md argument present").to.not.equal(-1);
      expect(listTask.args[imagesMdIndex + 1]).to.equal(
        "${workspaceFolder}/IMAGES.md",
      );
      // This explicit task is the on-demand refresh: the user runs it to pick
      // up newly installed images, so it must NOT auto-run on open (the
      // workspace-level task handles that, skipping when IMAGES.md exists) and
      // must not carry --skip-if-exists (it always regenerates).
      expect(listTask.runOptions?.runOn, "no folderOpen auto-run").to.equal(
        undefined,
      );
      expect(listTask.args, "explicit task always refreshes").to.not.include(
        "--skip-if-exists",
      );
    });
  });
});
