/**
 *
 * Copyright (c) 2025 Analog Devices, Inc.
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

import type {
  CfsFeatureScope,
  CfsPluginProperty,
  CfsSocDataModel,
  SocControl,
  CfsProjectGenerationService,
  CfsCodeGenerationService,
  CfsPropertyProviderService,
  CfsSocControlsOverrideService,
  CfsProjectConfigService,
  CfsSystemConfigService,
  CfsPluginInfo,
  CfsProject,
  CfsConfig,
  ConfiguredProject
} from "cfs-types";
import {
  CfsJsonProjectConfig,
  CfsSSPlusProjectGenerator
} from "cfs-plugins-sdk";
import { CfsJsonSystemConfig } from "cfs-plugins-sdk";
import path from "path";
import { CfsEtaProjectGenerator } from "cfs-plugins-sdk";
import { CfsEtaCodeGenerator } from "cfs-plugins-sdk";
import { PropertyProvider } from "./services/property-provider.js";

class ZephyrProjectPlugin
  implements
    CfsProjectGenerationService,
    CfsCodeGenerationService,
    CfsPropertyProviderService,
    CfsSocControlsOverrideService,
    CfsProjectConfigService,
    CfsSystemConfigService
{
  private projectGenerator: CfsEtaProjectGenerator;
  private codeGenerator: CfsEtaCodeGenerator;
  private propertyProvider: PropertyProvider;
  private projectConfig: CfsJsonProjectConfig;
  private systemConfig: CfsJsonSystemConfig;

  constructor(protected cfsPluginInfo: CfsPluginInfo) {
    const { project, codegen } = cfsPluginInfo.features;
    if (!project || !codegen) {
      throw new Error(
        "zephyr-project-plugin requires 'project' and 'codegen' features in its .cfsplugin manifest"
      );
    }

    const pluginDir = path.dirname(cfsPluginInfo.pluginPath);
    this.projectGenerator = new CfsEtaProjectGenerator(
      pluginDir,
      project
    );
    this.codeGenerator = new CfsEtaCodeGenerator(pluginDir, codegen);
    this.propertyProvider = new PropertyProvider(cfsPluginInfo);
    this.projectConfig = new CfsJsonProjectConfig(cfsPluginInfo);
    this.systemConfig = new CfsJsonSystemConfig(cfsPluginInfo);
  }

  async generateProject(
    baseDir: string,
    context: CfsProject
  ): Promise<void> {
    await this.projectGenerator.generateProject(baseDir, context);
    const ssPlusProjectGenerator = new CfsSSPlusProjectGenerator();
    await ssPlusProjectGenerator.generateProject(baseDir, context);
  }

  async generateCode(
    data: Record<string, unknown>,
    baseDir: string
  ): Promise<string[]> {
    return this.codeGenerator.generateCode(data, baseDir);
  }

  getProperties(
    scope: CfsFeatureScope,
    context?: Record<string, unknown>
  ): CfsPluginProperty[] {
    return this.propertyProvider.getProperties(scope, context);
  }

  overrideControls(
    scope: CfsFeatureScope,
    soc: CfsSocDataModel
  ): Record<string, SocControl[]> {
    return this.propertyProvider.overrideControls(scope, soc);
  }

  async configureProject(
    soc: string,
    config: ConfiguredProject
  ): Promise<ConfiguredProject> {
    return this.projectConfig.configureProject(soc, config);
  }

  async configureSystem(config: CfsConfig): Promise<CfsConfig> {
    return this.systemConfig.configureSystem(config);
  }
}

export default ZephyrProjectPlugin;
