/**
 * Unit tests for the SHARC-FX Project Plugin's memory access overrides.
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

import { expect } from "chai";
import { GenericPlugin } from "cfs-plugins-sdk";
import type { CfsPluginInfo } from "cfs-types";
import SharcFxProjectPlugin from "@plugins/sharcfx-project-plugin/index.js";
import { loadPluginInfo } from "@utilities/test-utilities.js";

describe("SHARC-FX Project Plugin getMemoryAccessOverrides", () => {
  let projectPluginInfo: CfsPluginInfo;
  let projectPlugin: SharcFxProjectPlugin;

  before(async () => {
    projectPluginInfo = await loadPluginInfo(
      "plugins/dist/sharcfx-project-plugin/.cfsplugin",
    );
  });

  beforeEach(() => {
    projectPlugin = new SharcFxProjectPlugin(projectPluginInfo);
  });

  for (const partName of ["ADSP-21834", "ADSP-SC835"]) {
    it(`Should disable RAM and Flash access selection for the FX core on ${partName}`, () => {
      expect(
        projectPlugin.getMemoryAccessOverrides(partName, "FX"),
      ).to.deep.equal({ RAM: [], Flash: [] });
    });
  }

  it("Should fall back to the default overrides for the CM33 core", () => {
    const defaultOverrides = new GenericPlugin(
      projectPluginInfo,
    ).getMemoryAccessOverrides("ADSP-SC835", "CM33");

    expect(
      projectPlugin.getMemoryAccessOverrides("ADSP-SC835", "CM33"),
    ).to.deep.equal(defaultOverrides);
  });
});
