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

import { PropertyProvider as BasePropertyProvider } from "cfs-plugins-sdk";
import type {
  CfsPluginProperty,
  CfsPropertyProviderService
} from "cfs-types";
import {
  CfsFeatureScope,
  CfsSocDataModel,
  SocControl,
  CfsSocControlsOverrideService
} from "cfs-types";
import os from "os";

export class PropertyProvider
  extends BasePropertyProvider
  implements CfsPropertyProviderService, CfsSocControlsOverrideService
{
  getProperties(
    scope: CfsFeatureScope,
    context?: Record<string, unknown>
  ): CfsPluginProperty[] {
    const properties = super.getProperties(scope, context);

    if (scope === "project") {
      const buildSystemProp = properties.find(
        (prop) => prop.id === "BuildSystem"
      );

      if (buildSystemProp?.enum) {
        if (os.platform() === "win32") {
          const makeIndex = buildSystemProp.enum.findIndex(
            (prop) => prop.value === "make"
          );

          if (makeIndex !== -1) {
            buildSystemProp.enum.splice(makeIndex, 1);
          }
        }
      }
    }

    const { boardId, soc, secure, coreId } = (context ??
      {}) as Partial<{
      boardId: string;
      soc: string;
      secure: boolean;
      coreId: string;
    }>;

    if (boardId && soc) {
      const boardNameProp = properties.find(
        (property) =>
          property.default === "" && property.id === "ZephyrBoardName"
      );

      if (boardNameProp) {
        boardNameProp.default = getZephyrBoardName(
          boardId,
          soc,
          secure,
          coreId
        );
      }

      const zephyrVersionProp = properties.find(
        (property) => property.id === "ZephyrVersion"
      );
      if (
        zephyrVersionProp &&
        (soc.toLowerCase() === "max32657" ||
          soc.toLowerCase() === "max32658")
      ) {
        zephyrVersionProp.default = "4.4.0";
        zephyrVersionProp.enum?.push({
          label: "4.4.0",
          value: "4.4.0"
        });
      }
      if (
        zephyrVersionProp &&
        (soc.toLowerCase().startsWith("ae8") ||
          soc.toLowerCase().startsWith("ae4") ||
          soc.toLowerCase().startsWith("ab1"))
      ) {
        // The Alif SoCs are only supported by the zephyr_alif fork.
        zephyrVersionProp.default = "4.1.0";
        zephyrVersionProp.enum = [{ label: "4.1.0", value: "4.1.0" }];
      }
    }
    return properties;
  }

  override overrideControls(
    scope: CfsFeatureScope,
    soc: CfsSocDataModel
  ): Record<string, SocControl[]> {
    const controls = super.overrideControls(scope, soc);

    return controls;
  }
}

/**
 * Get the core suffix for the Zephyr board name based on the core ID.
 * @param coreId - The core identifier (e.g., "CM4", "RV32").
 * @returns The core suffix (e.g., "/m4", "/rv32").
 */
function getCoreSuffix(coreId?: string): string {
  if (coreId?.startsWith("RV")) {
    return "/rv32";
  }
  return "/m4";
}

/**
 * Get the core suffix for the Alif Zephyr board name based on the core ID.
 * @param coreId - The core identifier (e.g., "M55_HE", "M55_HP").
 * @returns The core suffix (e.g., "/rtss_he"), or an empty string if the
 *   core has no dedicated Zephyr board target.
 */
function getAlifCoreSuffix(coreId?: string): string {
  switch (coreId) {
    case "M55_HE":
      return "/rtss_he";
    case "M55_HP":
      return "/rtss_hp";
    default:
      return "";
  }
}

/**
 * Get the Zephyr SoC name for an Alif part number. Alif part numbers end in a
 * two-letter package code and a revision digit, which Zephyr replaces with
 * "xx" (e.g., "AE822FA0E5597LS0" -> "ae822fa0e5597xx0").
 * @param soc - The Alif part number.
 * @returns The Zephyr SoC name.
 */
function getAlifZephyrSoc(soc: string): string {
  return soc.toLowerCase().replace(/[a-z]{2}(\d)$/, "xx$1");
}

/**
 * Get the board name for Zephyr based on the provided board and SoC.
 * @param board
 * @param soc
 * @param secure
 * @param coreId
 * @returns The board name for Zephyr.
 */
export const getZephyrBoardName = (
  board: string,
  soc: string,
  secure?: boolean,
  coreId?: string
): string => {
  const coreSuffix = getCoreSuffix(coreId);

  switch (board.toLowerCase()) {
    case "ad-apard32690-sl":
      return `apard32690/max32690${coreSuffix}`;
    case "evkit_v1":
      if (soc.toLowerCase() === "max32675c") {
        return "max32675evkit";
      }
      if (["max32650", "max32662", "max32670", "max32672"].includes(soc.toLowerCase())) {
        return `${soc.toLowerCase()}evkit`;
      }
      return `${soc.toLowerCase()}evkit/${soc.toLowerCase()}${
        soc.toLowerCase() === "max32666"
          ? "/cpu0"
          : ["max78000", "max78002", "max32690", "max32655"].includes(
                soc.toLowerCase()
              )
            ? coreSuffix
            : ["max32657", "max32658"].includes(soc.toLowerCase()) &&
                secure === false
              ? "/ns"
              : ""
      }`;
    case "evsys":
      return `${soc.toLowerCase()}evsys`;
    case "fthr":
    case "fthr_reva":
      if (["max32650", "max32672"].includes(soc.toLowerCase())) {
        return `${soc.toLowerCase()}fthr`;
      }
      return `${soc.toLowerCase()}fthr/${soc.toLowerCase()}${soc.toLowerCase() === "max32666" ? "/cpu0" : ["max32657", "max32672", "max32650"].includes(soc.toLowerCase()) ? "" : coreSuffix}`;
    case "fthr_apps_p1":
      return `${soc.toLowerCase()}fthr_apps/${soc.toLowerCase()}${soc.toLowerCase() === "max32657" ? "" : coreSuffix}`;
    case "ad-swiot1l-sl":
      return "ad_swiot1l_sl";
    case "devkit-e8":
      return `alif_e8_dk/${getAlifZephyrSoc(soc)}${getAlifCoreSuffix(coreId)}`;
    case "devkit-b1":
      return "alif_b1_dk/ab1c1f4m51820ph0/rtss_he";
    default:
      return "";
  }
};
