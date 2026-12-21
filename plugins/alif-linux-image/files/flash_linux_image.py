#!/usr/bin/env python3
# Copyright (c) 2026 Analog Devices, Inc.
#
# Licensed under the Apache License, Version 2.0 (the "License");
# you may not use this file except in compliance with the License.
# You may obtain a copy of the License at
#
#     http://www.apache.org/licenses/LICENSE-2.0
#
# Unless required by applicable law or agreed to in writing, software
# distributed under the License is distributed on an "AS IS" BASIS,
# WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
# See the License for the specific language governing permissions and
# limitations under the License.

"""Flash a prebuilt Alif Linux image to the target.

Stages the selected image's components into the flash tool's build tree and runs
the required Alif (and, when the image uses OSPI, SEGGER) flashing commands.

This task only ever runs at the project level, where ``--images-dir`` is already
resolved from ``${cfs:tool.path.alif.linux_images}``, so the image directory is
taken directly from that argument. Discovering which images are available and
generating IMAGES.md is a separate concern handled by list_linux_images.py.

With ``--erase`` the script erases instead: MRAM always, and the OSPI as well
when the selected Linux image has an ``OSPI.json``.
"""
import argparse
import json
import shutil
import sys
from pathlib import Path

from flash_common import (
    check_ospi,
    configure_setools,
    erase_board,
    flash_ospi,
    jflash_executable,
    mram_binaries,
    run_commands,
    stage_mram_binaries,
    stage_ospi_binaries,
    warn_if_insecure_image,
)

# Ensure the SE Tools are configured correctly. configure_setools applies this
# part before flashing.
E8_PART = "AE822FA0E5597LS0"


def flash(
    image: str, images_dir: str, flash_tool: str, jlink_path: str, part: str
) -> int:
    warn_if_insecure_image(image)
    image_path = f"{images_dir}/{image}" if images_dir else image
    print("[STUB] flash parameters:")
    print(f"  image      = '{image}'")
    print(f"  images_dir = '{images_dir}'")
    print(f"  flash_tool = '{flash_tool}'")
    print(f"  jlink_path = '{jlink_path}'")
    print(f"  image_path = '{image_path}'")

    missing = [
        name
        for name, value in (
            ("image", image),
            ("images_dir", images_dir),
            ("flash_tool", flash_tool),
        )
        if not value
    ]
    if missing:
        print(f"[STUB] warning: missing values for: {', '.join(missing)}")
        return 1

    src = Path(image_path)
    if not src.is_dir():
        print(f"[FLASH] error: image folder not found: {src}")
        print(
            "[FLASH] Check that cfs.alif.linuxImage in .vscode/settings.json names "
            "an existing image. Run the 'List Linux images for flash' task to see the "
            "available image names."
        )
        return 1

    config_name = f"APSS_{image}.json"
    apss_path = src / config_name
    if not apss_path.is_file():
        print(f"[FLASH] error: {apss_path} not found")
        return 1
    with open(apss_path, encoding="utf-8") as handle:
        apss = json.load(handle)

    # Everything is checked here, before the board is touched.
    errors = [
        f"{key}: {src / name} not found"
        for key, name in mram_binaries(apss).items()
        if not (src / name).is_file()
    ]
    ospi_entries, segger, ospi_errors = check_ospi(src, jlink_path)
    errors += ospi_errors
    if errors:
        for error in errors:
            print(f"[FLASH] error: {error}")
        print("[FLASH] nothing was written to the board")
        return 1

    tool = Path(flash_tool)
    images_dst = tool / "build" / "images"
    config_dst = tool / "build" / "config"
    images_dst.mkdir(parents=True, exist_ok=True)
    config_dst.mkdir(parents=True, exist_ok=True)

    stage_mram_binaries(apss, src, images_dst)
    print(f"[FLASH] copy {apss_path} -> {config_dst}")
    shutil.copyfile(apss_path, config_dst / config_name)
    try:
        ospi_images = stage_ospi_binaries(ospi_entries, src, tool / "build" / "ospi")
    except OSError as error:
        print(f"[FLASH] error: failed to stage the OSPI images: {error}")
        print("[FLASH] nothing was written to the board")
        return 1

    # Configure SE tools once up front. The MRAM write step depends on it.
    rc = configure_setools(tool, part)
    if rc != 0:
        return rc

    if ospi_images and segger is not None:
        rc = flash_ospi(ospi_images, tool, segger, jflash_executable(jlink_path))
        if rc != 0:
            return rc

    rc = run_commands(
        [[str(tool / "app-gen-toc"), "-f", f"./build/config/{config_name}"]],
        tool,
    )
    if rc != 0:
        return rc
    rc = run_commands([[str(tool / "app-write-mram"), "-p"]], tool)
    if rc != 0:
        return rc
    # Repeated, so the warning is the last thing shown as well as the first.
    warn_if_insecure_image(image)
    return 0


def main() -> int:
    parser = argparse.ArgumentParser(description="Flash a Linux image to the target.")
    parser.add_argument("--image", default="", help="Linux image file name.")
    parser.add_argument("--images-dir", default="", help="Directory containing images.")
    parser.add_argument("--flash-tool", default="", help="Path to the flash tool.")
    parser.add_argument("--jlink-path", default="", help="Path to the Segger J-Link tools.")
    parser.add_argument(
        "--soc",
        default=E8_PART,
        help="Target SoC part number (cfs.project.target) passed to configure_setools.",
    )
    parser.add_argument(
        "--erase",
        action="store_true",
        help="Erase MRAM, and the OSPI too when the selected Linux image uses it, "
        "instead of flashing.",
    )
    parser.add_argument(
        "--skip-ospi",
        action="store_true",
        help="With --erase, erase MRAM only.",
    )
    args = parser.parse_args()
    if args.skip_ospi and not args.erase:
        parser.error("--skip-ospi can only be used with --erase")

    if args.erase:
        return erase_board(
            args.image,
            args.images_dir,
            args.flash_tool,
            args.jlink_path,
            args.soc,
            args.skip_ospi,
        )
    return flash(
        args.image,
        args.images_dir,
        args.flash_tool,
        args.jlink_path,
        args.soc,
    )


if __name__ == "__main__":
    sys.exit(main())
