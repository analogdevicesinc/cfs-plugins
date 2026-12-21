/**
 * Generates a SHARC-FX project and its configuration code for every supported
 * SoC and every core of that SoC, and validates the exact set of files
 * produced.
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

import { readFileSync } from "node:fs";
import { promises as fs } from "node:fs";
import { expect } from "chai";
import { GenericPlugin } from "cfs-plugins-sdk";
import type {
  CfsConfig,
  CfsPluginInfo,
  CfsProject,
  CfsSocDataModel,
  CfsWorkspace,
} from "cfs-types";
import SharcFxProjectPlugin from "@plugins/sharcfx-project-plugin/index.js";
import { CodeGenerationService } from "@services/CodeGenerationService.js";
import { WorkspaceValidationService } from "@services/WorkspaceValidationService.js";
import {
  buildTflmAiModels,
  deleteCreatedWorkspace,
  isDebug,
  loadPluginInfoSync,
  sanitizeWorkspaceSegment,
} from "@utilities/test-utilities.js";
import { joinPath } from "@utilities/path-utilities.js";

const PROJECT_MANIFEST = "plugins/dist/sharcfx-project-plugin/.cfsplugin";
const WORKSPACE_MANIFEST = "plugins/dist/default-workspace-plugin/.cfsplugin";
const DATA_DIR = "tests/unit-tests/plugins/sharcfx-project-plugin/data";
const SOC_DATA_MODEL_DIR = "data-models/socs";

/**
 * Board shared by every in-scope SoC. The board only changes file content,
 * never which files are generated, so one board covers the file matrix.
 */
const BOARD = "EV-SOMCRR-EZKIT";

/**
 * ADSP-2184x/SC84x parts listed in the manifest whose CFS support is still in
 * development. They are excluded until project generation is supported for
 * them.
 */
const DEFERRED_SOCS = new Set([
  "ADSP-21844",
  "ADSP-21844W",
  "ADSP-21846",
  "ADSP-21846W",
  "ADSP-SC844",
  "ADSP-SC844W",
  "ADSP-SC846",
  "ADSP-SC846W",
]);

/**
 * Generated project files left out of the exact-match check per core.
 * FX projects also receive the Cortex-M33 linker script `ADSP-SC83x.ld`
 * because its manifest entry has no core condition. This is a known issue
 * that is being worked on, and this entry will be removed once it is fixed.
 */
const PROJECT_FILES_IGNORED_BY_CORE: Partial<Record<string, string[]>> = {
  FX: ["ADSP-SC83x.ld"],
};

/**
 * Exact project files expected per data-model core ID, relative to the
 * project directory. Hardcoded rather than derived from the manifest so a
 * broken template condition is caught instead of mirrored.
 */
const PROJECT_FILES_BY_CORE: Partial<Record<string, string[]>> = {
  FX: [
    ".cfs/.cfsdependencies",
    ".vscode/c_cpp_properties.json",
    ".vscode/cfs.tasks.json",
    ".vscode/gen-xt-substitute-path.sh",
    ".vscode/launch.json",
    ".vscode/settings.json",
    "Makefile",
    "project.mk",
    "src/linker/specs",
    "src/main.c",
    "src/system/adi_initialize.c",
    "src/system/adi_initialize.h",
  ],
  CM33: [
    ".cfs/.cfsdependencies",
    ".vscode/c_cpp_properties.json",
    ".vscode/cfs.tasks.json",
    ".vscode/launch.json",
    ".vscode/qemu-gdbserver.py",
    ".vscode/settings.json",
    "ADSP-SC83x.ld",
    "Makefile",
    "project.mk",
    "src/main.c",
  ],
};

/**
 * Exact code generation files expected per data-model core ID for a project
 * with no peripherals allocated, relative to the project directory.
 */
const CODEGEN_FILES_BY_CORE: Partial<Record<string, string[]>> = {
  FX: [
    "aimodels.mk",
    "config.mk",
    "src/linker/memmap.xmm",
    "src/system/soc_init.c",
  ],
  CM33: ["config.mk", "memory.ld", "src/system/soc_init.c"],
};

/** Extra code generation files expected per core when AI models are configured. */
const AI_CODEGEN_FILES_BY_CORE: Partial<Record<string, string[]>> = {
  CM33: ["aimodels.mk"],
};

interface MatrixCase {
  soc: string;
  package: string;
  coreId: string;
  dataModel: CfsSocDataModel;
}

const projectPluginInfo = loadPluginInfoSync(PROJECT_MANIFEST);

const dataModelLoadErrors: string[] = [];

const matrixCases: MatrixCase[] = projectPluginInfo.supportedSocs
  .filter((soc) => !DEFERRED_SOCS.has(soc.name))
  .flatMap((soc) => {
    const dataModelPath = joinPath(
      SOC_DATA_MODEL_DIR,
      `${soc.name.toLowerCase()}-${soc.package.toLowerCase()}.json`,
    );

    let dataModel: CfsSocDataModel;
    try {
      dataModel = JSON.parse(
        readFileSync(dataModelPath, "utf-8"),
      ) as CfsSocDataModel;
    } catch (error) {
      dataModelLoadErrors.push(
        `${soc.name}: ${error instanceof Error ? error.message : String(error)}`,
      );
      return [];
    }

    return dataModel.Cores.map((core) => ({
      soc: soc.name,
      package: soc.package,
      coreId: core.Id,
      dataModel,
    }));
  });

/**
 * Builds a one-project workspace for a matrix case.
 * @param matrixCase SoC/core combination under test
 * @param suffix Distinguishes workspaces generated for the same combination
 * @returns The workspace and the project it contains
 */
function buildWorkspace(
  matrixCase: MatrixCase,
  suffix: string,
): { workspace: CfsWorkspace; project: CfsProject } {
  const projectName = matrixCase.coreId.toLowerCase();
  const workspaceName = sanitizeWorkspaceSegment(
    `${matrixCase.soc}-${matrixCase.coreId}-${suffix}`,
  );

  const workspace = {
    workspacePluginId: "test-plugin-id",
    workspacePluginVersion: "1.0.0",
    workspaceName,
    location: DATA_DIR,
    copyrightDate: new Date().getFullYear().toString(),
    dataModelVersion: matrixCase.dataModel.Version,
    dataModelSchemaVersion: matrixCase.dataModel.Schema,
    package: matrixCase.package,
    timestamp: new Date().toISOString(),
    board: BOARD,
    soc: matrixCase.soc,
    projects: [
      {
        id: `${projectName}-project-id`,
        name: projectName,
        coreId: matrixCase.coreId,
        path: `./${projectName}`,
        pluginId: projectPluginInfo.pluginId,
        pluginVersion: projectPluginInfo.pluginVersion,
        firmwarePlatform: "SHARC-FX",
        isEnabled: true,
        platformConfig: { ProjectName: projectName },
      },
    ],
  } as CfsWorkspace;

  const project = {
    id: `${projectName}-project-id`,
    package: matrixCase.package,
    board: BOARD,
    soc: matrixCase.soc,
    name: projectName,
    copyrightDate: workspace.copyrightDate,
    path: joinPath(DATA_DIR, workspaceName),
    pluginId: projectPluginInfo.pluginId,
    pluginVersion: projectPluginInfo.pluginVersion,
    pluginConfig: {},
    coreId: matrixCase.coreId,
    platformConfig: { ProjectName: projectName },
  } as CfsProject;

  return { workspace, project };
}

/**
 * Looks up the expected files for a core, failing when the core has none.
 * @param filesByCore Expected files keyed by data-model core ID
 * @param coreId Data-model core ID
 * @returns Expected files for the core
 */
function expectedFilesFor(
  filesByCore: Partial<Record<string, string[]>>,
  coreId: string,
): string[] {
  const files = filesByCore[coreId];
  if (files === undefined) {
    expect.fail(`No expected files defined for core "${coreId}"`);
  }
  return files;
}

describe("SHARC-FX Project Plugin SoC and core matrix", () => {
  const workspacePluginInfo: CfsPluginInfo =
    loadPluginInfoSync(WORKSPACE_MANIFEST);
  const createdWorkspaces: CfsWorkspace[] = [];

  before(() => {
    if (dataModelLoadErrors.length > 0) {
      throw new Error(
        `Failed to load SoC data models from ${SOC_DATA_MODEL_DIR}:\n${dataModelLoadErrors.join("\n")}`,
      );
    }
  });

  afterEach(async () => {
    if (!isDebug()) {
      await Promise.all(createdWorkspaces.map(deleteCreatedWorkspace));
    }
    createdWorkspaces.length = 0;
  });

  it("Should cover at least one core for every in-scope SoC", () => {
    const coveredSocs = new Set(matrixCases.map(({ soc }) => soc));
    const inScopeSocs = projectPluginInfo.supportedSocs
      .map(({ name }) => name)
      .filter((name) => !DEFERRED_SOCS.has(name));

    expect(inScopeSocs).to.have.length.greaterThan(0);
    expect([...coveredSocs]).to.have.members(inScopeSocs);
  });

  /**
   * Generates the workspace for a matrix case and returns its parsed
   * `.cfsconfig` along with the generated workspace and project.
   * @param matrixCase SoC/core combination under test
   * @param suffix Distinguishes workspaces generated for the same combination
   * @returns The workspace, project and parsed `.cfsconfig`
   */
  async function generateWorkspace(
    matrixCase: MatrixCase,
    suffix: string,
  ): Promise<{
    workspace: CfsWorkspace;
    project: CfsProject;
    cfsConfig: CfsConfig;
  }> {
    const { workspace, project } = buildWorkspace(matrixCase, suffix);
    createdWorkspaces.push(workspace);

    await new GenericPlugin(workspacePluginInfo).generateWorkspace(workspace);

    const cfsConfig = JSON.parse(
      await fs.readFile(
        joinPath(
          workspace.location,
          workspace.workspaceName,
          ".cfs",
          `${workspace.workspaceName}.cfsconfig`,
        ),
        "utf-8",
      ),
    ) as CfsConfig;

    return { workspace, project, cfsConfig };
  }

  /**
   * Runs code generation for the single project in a `.cfsconfig`.
   * @param matrixCase SoC/core combination under test
   * @param workspace Generated workspace that receives the code
   * @param cfsConfig Parsed `.cfsconfig` of the workspace
   * @returns The generated file paths
   */
  async function generateCode(
    matrixCase: MatrixCase,
    workspace: CfsWorkspace,
    cfsConfig: CfsConfig,
  ): Promise<string[]> {
    const [configuredProject] = cfsConfig.Projects;

    return new CodeGenerationService().runCodeGeneration(
      {
        pluginId: configuredProject.PluginId,
        cfsconfig: cfsConfig,
        projectId: configuredProject.ProjectId,
        coreId: configuredProject.CoreId,
      },
      matrixCase.dataModel,
      joinPath(workspace.location, workspace.workspaceName),
    );
  }

  for (const matrixCase of matrixCases) {
    const label = `${matrixCase.soc} ${matrixCase.coreId}`;
    const projectName = matrixCase.coreId.toLowerCase();

    describe(label, () => {
      it("Should generate exactly the expected project files", async () => {
        const expectedFiles = expectedFilesFor(
          PROJECT_FILES_BY_CORE,
          matrixCase.coreId,
        );
        const { workspace, project } = await generateWorkspace(
          matrixCase,
          "project",
        );

        await new SharcFxProjectPlugin(projectPluginInfo).generateProject(
          joinPath(project.path, projectName),
          project,
        );

        await Promise.all(
          (PROJECT_FILES_IGNORED_BY_CORE[matrixCase.coreId] ?? []).map(
            (ignoredFile) =>
              fs.rm(
                joinPath(
                  workspace.location,
                  workspace.workspaceName,
                  projectName,
                  ignoredFile,
                ),
                { force: true },
              ),
          ),
        );

        await new WorkspaceValidationService().validateWorkspaceFiles(
          {
            ...workspace,
            location: joinPath(workspace.location, workspace.workspaceName),
            workspaceName: projectName,
          },
          expectedFiles,
        );
      });

      it("Should generate exactly the expected code generation files", async () => {
        const expectedFiles = expectedFilesFor(
          CODEGEN_FILES_BY_CORE,
          matrixCase.coreId,
        );
        const { workspace, cfsConfig } = await generateWorkspace(
          matrixCase,
          "codegen",
        );

        const generatedFiles = await generateCode(
          matrixCase,
          workspace,
          cfsConfig,
        );

        await new CodeGenerationService().validateGeneratedFiles(
          generatedFiles,
          expectedFiles.map((file) => `${projectName}/${file}`),
          joinPath(workspace.location, workspace.workspaceName),
        );
      });

      if (matrixCase.coreId in AI_CODEGEN_FILES_BY_CORE) {
        it("Should generate the AI model files when AI models are configured", async () => {
          const expectedFiles = [
            ...expectedFilesFor(CODEGEN_FILES_BY_CORE, matrixCase.coreId),
            ...expectedFilesFor(AI_CODEGEN_FILES_BY_CORE, matrixCase.coreId),
          ];
          const { workspace, cfsConfig } = await generateWorkspace(
            matrixCase,
            "ai",
          );
          cfsConfig.Projects[0].AIModels = buildTflmAiModels(
            matrixCase.coreId,
          ) as unknown as CfsConfig["Projects"][number]["AIModels"];

          const generatedFiles = await generateCode(
            matrixCase,
            workspace,
            cfsConfig,
          );

          await new CodeGenerationService().validateGeneratedFiles(
            generatedFiles,
            expectedFiles.map((file) => `${projectName}/${file}`),
            joinPath(workspace.location, workspace.workspaceName),
          );
        });
      }
    });
  }
});
