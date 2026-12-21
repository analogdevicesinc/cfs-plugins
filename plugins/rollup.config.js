// Copyright (c) 2025-2026 Analog Devices, Inc.
// Licensed under the Apache License, Version 2.0 (the "License");
// you may not use this file except in compliance with the License.
//
// Unless required by applicable law or agreed to in writing, software
// distributed under the License is distributed on an "AS IS" BASIS,
// WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
// See the License for the specific language governing permissions and
// limitations under the License.

import commonjs from "@rollup/plugin-commonjs";
import { nodeResolve } from "@rollup/plugin-node-resolve";
import typescript from "@rollup/plugin-typescript";
import fg from "fast-glob";
import { dirname, resolve } from "path";
import { fileURLToPath } from "url";
import copy from "rollup-plugin-copy";
import { existsSync, lstatSync } from "fs";

const __dirname = dirname(fileURLToPath(import.meta.url));

const getTopLevelDir = (globPath) => {
  const normalizedPath = globPath.replace(/^[.][/]/, "");
  const firstSlashIdx = normalizedPath.indexOf("/");

  return firstSlashIdx === -1
    ? normalizedPath
    : normalizedPath.slice(0, firstSlashIdx);
};

const sharedAssets = [
  {
    src: ["common/sharcfx/scripts/**"],
    appliesTo: (dir) => dir.startsWith("sharcfx-")
  },
  {
    src: ["common/gdb_toolbox/**"],
    appliesTo: () => true
  },
  {
    src: [
      "common/sharcfx-qemu/scripts/**",
      "common/sharcfx-qemu/templates/**"
    ],
    appliesTo: (dir) => dir.startsWith("sharcfx-")
  },
  {
    src: ["common/alif/scripts/**"],
    appliesTo: (dir) => {
      const ALIF_PLUGINS = new Set([
        "alif-linux-image",
        "zephyr-ai-e8-kws-multicore",
        "alif-linux-zephyr-multicore",
        "zephyr-project-plugin",
        "zephyr-single-core-blinky",
        "zephyr-single-core-ble-multiprofile",
        "zephyr-multi-core-ipc-mhu",
        "zephyr-single-core-uart-echo",
        "zephyr-single-core-tflm-kws",
        "zephyr-single-core-dmic",
        "zephyr-single-core-tflm-prof-alif"
      ]);
      return ALIF_PLUGINS.has(dir);
    }
  }
];

const getSharedAssetTargets = (dir) =>
  sharedAssets
    .filter(({ appliesTo }) => appliesTo(dir))
    .map(({ src, dest }) => ({
      src,
      dest:
        dest != null ? `dist/${dir}/${dest}` : `dist/${dir}/files/`
    }));

const config = async () => {
  const files = await fg.glob("./**/*.ts", {
    ignore: ["./**/dist/**", "./**/*.test.ts"],
    cwd: __dirname
  });

  // Get all plugin directories (those with .cfsplugin files)
  let pluginDirs = await fg.glob("./*/.cfsplugin", {
    cwd: __dirname
  });
  // Convert .cfsplugin paths to directory names
  pluginDirs = pluginDirs.map((file) => getTopLevelDir(file));

  const configs = [];

  // Process TypeScript files
  configs.push(
    ...files.map((file) => {
      const dir = getTopLevelDir(file);
      const dirAbsolutePath = resolve(__dirname, dir);

      const isDirectory =
        existsSync(dirAbsolutePath) &&
        lstatSync(dirAbsolutePath).isDirectory();

      const copyTargets = [
        {
          src: [`${dir}/**`, `!${dir}/**/*.ts`],
          dest: `dist/${dir}`
        },
        ...getSharedAssetTargets(dir)
      ];

      const copyPlugin = isDirectory
        ? copy({
            targets: copyTargets,
            dot: true,
            flatten: false,
            onlyFiles: true
          })
        : null;

      return {
        input: file,
        output: {
          dir: "dist",
          entryFileNames: file.replace(/\.ts$/, ".cjs"),
          format: "commonjs",
          sourcemap: true,
          exports: "auto"
        },
        plugins: [
          nodeResolve({
            extensions: [".ts", ".js"],
            preferBuiltins: true
          }),
          commonjs({
            extensions: [".js", ".ts"]
          }),
          typescript({
            tsconfig: "./tsconfig.json",
            outDir: "dist",
            rootDir: "."
          }),
          ...(copyPlugin ? [copyPlugin] : [])
        ],
        external: [
          "eta",
          "path",
          "fs",
          "url",
          /node_modules[\\/](?!cfs-plugins-sdk(?:[\\/]|$))/
        ],
        onwarn(warning, warn) {
          throw new Error(warning.message);
        }
      };
    })
  );

  // Process plugin directories without TypeScript files
  const processedDirs = new Set(
    files.map((file) => getTopLevelDir(file))
  );

  pluginDirs.forEach((dir) => {
    if (!processedDirs.has(dir)) {
      configs.push({
        input: "virtual:empty",
        output: { dir: "dist", format: "es" },
        plugins: [
          {
            name: "virtual-empty",
            resolveId(id) {
              if (id === "virtual:empty") return id;
            },
            load(id) {
              if (id === "virtual:empty") return "export {}";
            }
          },
          copy({
            targets: [
              { src: [`${dir}/**`], dest: `dist/${dir}` },
              ...getSharedAssetTargets(dir)
            ],
            dot: true,
            flatten: false,
            onlyFiles: true
          })
        ],
        external: () => true
      });
    }
  });

  // Copy top-level cfsai assets once into dist/
  configs.push({
    input: "virtual:empty",
    output: { dir: "dist", format: "es" },
    plugins: [
      {
        name: "virtual-empty-cfsai",
        resolveId(id) {
          if (id === "virtual:empty") return id;
        },
        load(id) {
          if (id === "virtual:empty") return "export {}";
        }
      },
      copy({
        targets: [{ src: ["cfsai/**"], dest: "dist/cfsai" }],
        flatten: false,
        onlyFiles: true
      })
    ],
    external: () => true
  });

  return configs;
};

export default config;
