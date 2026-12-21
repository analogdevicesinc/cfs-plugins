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

import type { CfsPluginInfo } from "cfs-types";
import { runWorkspacePluginSuite } from "@services/WorkspacePluginSuite.js";
import {
  loadPluginInfo,
  zephyrBoardCodeGenFiles,
  zephyrCoreDir,
} from "@utilities/test-utilities.js";

const pluginInfo = await loadPluginInfo(
  "plugins/dist/zephyr-single-core-uart-echo/.cfsplugin",
);

const dataDir = "tests/unit-tests/plugins/zephyr-single-core-uart-echo/data";

const isAlif = (soc: string) => soc.toLowerCase().startsWith("ae8");

// Alif SoCs produce no cfsconfig and have no pinned data model, so they skip
// code generation and are run as a separate suite.
const maxPluginInfo: CfsPluginInfo = {
  ...pluginInfo,
  supportedSocs: pluginInfo.supportedSocs.filter((s) => !isAlif(s.name)),
};

const alifPluginInfo: CfsPluginInfo = {
  ...pluginInfo,
  supportedSocs: pluginInfo.supportedSocs.filter((s) => isAlif(s.name)),
};

runWorkspacePluginSuite(maxPluginInfo, {
  suiteTitle: "Unit test for Zephyr Single Core UART Echo (MAX)",
  dataDir,
  core: zephyrCoreDir,
  projectPluginId: "com.analog.project.zephyr.plugin",
  buildWorkspacePrefix: "uart-echo",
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
  suiteTitle: "Unit test for Zephyr Single Core UART Echo (Alif)",
  dataDir,
  core: zephyrCoreDir,
  buildWorkspacePrefix: "uart-echo",
  buildable: true,
  expectedWorkspaceFiles: [
    ".cfs/.cfsdependencies",
    ".cfs/.cfsworkspace",
    ".cfs/gdb_toolbox/configs/crash-cause-zephyr.json",
    ".cfs/gdb_toolbox/configs/fault-analyzer-arm-cortex-a.json",
    ".cfs/gdb_toolbox/configs/heap-analyzer.json",
    ".cfs/gdb_toolbox/configs/interrupt-status-arm-cortex-a.json",
    ".cfs/gdb_toolbox/configs/memory-dump.json",
    ".cfs/gdb_toolbox/configs/register-dump.json",
    ".cfs/gdb_toolbox/configs/thread-analyzer.json",
    ".cfs/gdb_toolbox/gdb/crash-cause-zephyr.gdb",
    ".cfs/gdb_toolbox/gdb/fault-analyzer-arm-cortex-a.gdb",
    ".cfs/gdb_toolbox/gdb/heap-analyzer.gdb",
    ".cfs/gdb_toolbox/gdb/interrupt-status-arm-cortex-a.gdb",
    ".cfs/gdb_toolbox/gdb/thread-analyzer.gdb",
    "{{core}}/.vscode/c_cpp_properties.json",
    "{{core}}/.vscode/cfs.tasks.json",
    "{{core}}/.vscode/launch.json",
    "{{core}}/.vscode/settings.json",
    "{{core}}/CMakeLists.txt",
    "{{core}}/README.rst",
    "{{core}}/prj.conf",
    "{{core}}/scripts/configure_setools.py",
    "{{core}}/src/main.c",
    "{{soc}}-{{board}}-workspace-gen.code-workspace",
  ],
});
