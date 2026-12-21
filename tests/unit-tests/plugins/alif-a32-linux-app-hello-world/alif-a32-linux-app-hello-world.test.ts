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

import { runWorkspacePluginSuite } from "@services/WorkspacePluginSuite.js";
import { loadPluginInfo } from "@utilities/test-utilities.js";

const pluginInfo = await loadPluginInfo(
  "plugins/dist/alif-a32-linux-app-hello-world/.cfsplugin",
);

// A32 Linux Hello World is a workspace plugin that emits the whole `linux/`
// application folder itself (the Alif Linux pattern): there is no separate
// project plugin and the single supported SoC (Ensemble E8) has no pinned SoC
// data model, so there is no code-generation step. The harness therefore runs
// only the workspace-generation check.
//
// The list below is the complete expected workspace tree. The shared harness
// fails if any manifest-declared file is missing or if a stray file appears, so
// a template added to or removed from the manifest must be mirrored here.
// `.cfs/.cfsworkspace` is injected by the SDK, not the manifest.
runWorkspacePluginSuite(pluginInfo, {
  suiteTitle: "Unit test for Alif A32 Linux Hello World application",
  dataDir: "tests/unit-tests/plugins/alif-a32-linux-app-hello-world/data",
  core: "linux",
  expectedWorkspaceFiles: [
    ".cfs/.cfsdependencies",
    ".cfs/.cfsworkspace",
    "{{workspaceName}}.code-workspace",
    "linux/.vscode/c_cpp_properties.json",
    "linux/.vscode/cfs.tasks.json",
    "linux/.vscode/settings.json",
    "linux/Makefile",
    "linux/README.md",
    "linux/src/main.c",
  ],
});
