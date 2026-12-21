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

"""Flash a prebuilt Alif Linux image plus the two Zephyr M55 images in one go.

The Linux image's own ``APSS_<image>.json`` is extended with an entry for each
Zephyr image (HP and HE), so a single ATOC and a single ``app-write-mram`` call
write everything. Nothing is written to the board until every check has passed:

* both Zephyr builds exist, their ``zephyr.elf`` was linked at the address the
  ATOC will use, and ``zephyr.bin`` is not older than that ELF (an older one is
  left over from an earlier build),
* every MRAM image (Linux and Zephyr) lies inside MRAM and none overlap,
* the ATOC package that SETOOLS places at the top of MRAM overlaps nothing.

``multicore_layout.json`` (next to this script) holds the MRAM placement.

After a successful flash a J-Link GDB server is left running in the background
for the HP core, so its SEGGER RTT output can be read without a debug session.

With ``--erase`` the script erases instead: MRAM always, and the OSPI as well
when the selected Linux image has an ``OSPI.json``.
"""
from __future__ import annotations

import argparse
import json
import re
import shutil
import sys
import time
from dataclasses import dataclass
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
from rtt_server import start_server, stop_servers
from zephyr_check import check_zephyr_build, zephyr_build_dir

E8_PART = "AE822FA0E5597LS0"

# The core whose RTT output is served once the flash has finished.
RTT_DEVICE = "AE822FA0E5597_HP"

# SETOOLS pads every user-managed image to a multiple of this.
ALIGNMENT = 16

LAYOUT_FILE = Path(__file__).resolve().parent / "multicore_layout.json"

MAP_LINE = re.compile(r"^(0x[0-9a-fA-F]+)\s+(0x[0-9a-fA-F]+)\s+(\d+)\s+(.*)$")


@dataclass(frozen=True)
class Core:
    name: str
    atoc_key: str
    cpu_id: str
    staged_name: str
    load_offset: int
    load_size: int


@dataclass(frozen=True)
class Layout:
    mram_base: int
    mram_size: int
    cores: tuple[Core, ...]

    @property
    def mram_end(self) -> int:
        return self.mram_base + self.mram_size

    def address(self, core: Core) -> int:
        return self.mram_base + core.load_offset


@dataclass(frozen=True)
class Region:
    name: str
    start: int
    size: int
    limit: int | None = None

    @property
    def end(self) -> int:
        return self.start + self.size


def to_int(value) -> int:
    return int(str(value), 0)


def align_up(value: int) -> int:
    return (value + ALIGNMENT - 1) // ALIGNMENT * ALIGNMENT


def parse_bool(value: str) -> bool:
    text = str(value).strip().lower()
    if text in ("", "0", "false", "no", "off"):
        return False
    if text in ("1", "true", "yes", "on"):
        return True
    raise argparse.ArgumentTypeError(f"not a boolean: {value!r}")


def load_layout(path: Path) -> Layout:
    with open(path, encoding="utf-8") as handle:
        data = json.load(handle)
    cores = tuple(
        Core(
            name=name,
            atoc_key=entry["atoc_key"],
            cpu_id=entry["cpu_id"],
            staged_name=entry["staged_name"],
            load_offset=to_int(entry["flash_load_offset"]),
            load_size=to_int(entry["flash_load_size"]),
        )
        for name, entry in data["cores"].items()
    )
    return Layout(to_int(data["mram_base"]), to_int(data["mram_size"]), cores)


# Extract Linux regions from the image directory and APSs entries
def linux_regions(image_dir: Path, apss: dict) -> tuple[list[Region], list[str]]:
    regions, errors = [], []
    for key, name in mram_binaries(apss).items():
        binary = image_dir / name
        if not binary.is_file():
            errors.append(f"{key}: {binary} not found")
            continue
        regions.append(
            Region(key, to_int(apss[key]["mramAddress"]), align_up(binary.stat().st_size))
        )
    return regions, errors


def zephyr_regions(layout: Layout, projects: dict[str, Path]) -> list[Region]:
    regions = []
    for core in layout.cores:
        binary = zephyr_build_dir(projects[core.name]) / "zephyr.bin"
        if binary.is_file():
            regions.append(
                Region(
                    f"{core.atoc_key} (Zephyr {core.name})",
                    layout.address(core),
                    align_up(binary.stat().st_size),
                    core.load_size,
                )
            )
    return regions


def check_regions(regions: list[Region], layout: Layout) -> list[str]:
    errors = []
    for region in regions:
        if region.start < layout.mram_base or region.end > layout.mram_end:
            errors.append(
                f"{region.name} ({region.start:#010x}-{region.end - 1:#010x}) is outside MRAM "
                f"({layout.mram_base:#010x}-{layout.mram_end - 1:#010x})"
            )
        if region.limit is not None and region.size > region.limit:
            errors.append(
                f"{region.name} is {region.size:,} bytes but only {region.limit:,} bytes are "
                f"reserved for it. It would run into the next image."
            )
    previous = None
    for region in sorted(regions, key=lambda item: item.start):
        if previous is not None and region.start < previous.end:
            errors.append(
                f"{region.name} ({region.start:#010x}) overlaps {previous.name} "
                f"(ends {previous.end - 1:#010x})"
            )
        if previous is None or region.end > previous.end:
            previous = region
    return errors


def print_regions(regions: list[Region]) -> None:
    print(f"[FLASH] {'start':>12} {'end':>12} {'size':>10}  image")
    for region in sorted(regions, key=lambda item: item.start):
        print(
            f"[FLASH] {region.start:#12x} {region.end - 1:#12x} {region.size:>10,}  {region.name}"
        )


def build_combined_apss(apss: dict, layout: Layout) -> dict:
    combined = dict(apss)
    for core in layout.cores:
        if core.atoc_key in combined:
            raise ValueError(
                f"The Linux image already defines '{core.atoc_key}'. It cannot be combined."
            )
        combined[core.atoc_key] = {
            "binary": core.staged_name,
            "version": "1.0.0",
            "signed": False,
            "cpu_id": core.cpu_id,
            "mramAddress": f"{layout.address(core):#x}",
            "flags": ["boot"],
        }
    return combined


def parse_package_map(text: str) -> list[Region]:
    regions = []
    for line in text.splitlines():
        match = MAP_LINE.match(line.strip())
        if match:
            regions.append(
                Region(match.group(4).strip(), to_int(match.group(1)), int(match.group(3)))
            )
    return regions


def check_package_map(path: Path, layout: Layout) -> list[str]:
    if not path.is_file():
        return [f"{path} not found, cannot verify the ATOC package placement"]
    regions = parse_package_map(path.read_text(encoding="utf-8", errors="replace"))
    if not regions:
        return [
            f"no entries could be parsed from {path}, "
            "cannot verify the ATOC package placement"
        ]
    return check_regions(regions, layout)


def stop_gdb_servers() -> None:
    """Stop the J-Link GDB servers left running by an RTT task or a debug session.

    They are attached to cores that are about to be restarted, and share the
    J-Link with J-Flash.
    """
    for pid in stop_servers():
        print(
            f"[FLASH] warning: could not stop the J-Link GDB server (PID {pid}). "
            "Stop it yourself if the flash or erase fails."
        )


def start_rtt_server(jlink_path: str) -> None:
    """Leave a J-Link GDB server running that serves the HP core's RTT output."""
    # The cores restart once the ATOC has been written.
    time.sleep(1)
    if start_server(jlink_path, RTT_DEVICE) != 0:
        print(
            "[FLASH] warning: the board was flashed, but its RTT output is not being "
            "served. See `Restarting the RTT server` in README.md for instructions on "
            "how to start the RTT server."
        )


def flash(
    image: str,
    images_dir: str,
    flash_tool: str,
    jlink_path: str,
    part: str,
    he_project: Path,
    hp_project: Path,
    skip_ospi: bool,
    dry_run: bool,
    layout_path: Path = LAYOUT_FILE,
) -> int:
    warn_if_insecure_image(image)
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
        print(f"[FLASH] error: missing values for: {', '.join(missing)}")
        return 1

    src = Path(images_dir) / image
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

    layout = load_layout(layout_path)
    projects = {"HE": he_project, "HP": hp_project}

    # Everything is checked here, before the board is touched.
    errors: list[str] = []
    for core in layout.cores:
        errors += check_zephyr_build(
            core.name, projects[core.name], layout.address(core), core.load_offset
        )
    linux, linux_errors = linux_regions(src, apss)
    errors += linux_errors
    regions = linux + zephyr_regions(layout, projects)
    errors += check_regions(regions, layout)
    try:
        combined = build_combined_apss(apss, layout)
    except ValueError as error:
        errors.append(str(error))
        combined = {}
    ospi_entries, segger, ospi_errors = ([], None, [])
    if not skip_ospi:
        ospi_entries, segger, ospi_errors = check_ospi(src, jlink_path)
        errors += ospi_errors

    print_regions(regions)
    if errors:
        for error in errors:
            print(f"[FLASH] error: {error}")
        print("[FLASH] nothing was written to the board")
        return 1

    if skip_ospi and (src / "OSPI.json").exists():
        print("[FLASH] skipping the OSPI root filesystem (cfs.alif.skipOspi / --skip-ospi)")
    if dry_run:
        print("[FLASH] dry run: all initial checks passed, nothing was written")
        return 0

    stop_gdb_servers()

    tool = Path(flash_tool)
    images_dst = tool / "build" / "images"
    config_dst = tool / "build" / "config"
    images_dst.mkdir(parents=True, exist_ok=True)
    config_dst.mkdir(parents=True, exist_ok=True)

    stage_mram_binaries(apss, src, images_dst)
    for core in layout.cores:
        binary = zephyr_build_dir(projects[core.name]) / "zephyr.bin"
        print(f"[FLASH] copy {binary} -> {images_dst / core.staged_name}")
        shutil.copyfile(binary, images_dst / core.staged_name)
    try:
        ospi_images = stage_ospi_binaries(ospi_entries, src, tool / "build" / "ospi")
    except OSError as error:
        print(f"[FLASH] error: failed to stage the OSPI images: {error}")
        print("[FLASH] nothing was written to the board")
        return 1

    combined_name = f"APSS_{image}_MULTICORE.json"
    with open(config_dst / combined_name, "w", encoding="utf-8") as handle:
        json.dump(combined, handle, indent=4)
        handle.write("\n")
    print(f"[FLASH] wrote {config_dst / combined_name}")

    rc = configure_setools(tool, part)
    if rc != 0:
        return rc

    # Build the final ATOC once up front so its package placement can be
    # checked before the OSPI step erases anything.
    toc = [str(tool / "app-gen-toc"), "-f", f"./build/config/{combined_name}"]
    rc = run_commands([toc], tool)
    if rc != 0:
        return rc
    map_errors = check_package_map(tool / "build" / "app-package-map.txt", layout)
    if map_errors:
        for error in map_errors:
            print(f"[FLASH] error: ATOC package: {error}")
        print("[FLASH] nothing was written to the board")
        return 1

    if ospi_images and segger is not None:
        rc = flash_ospi(ospi_images, tool, segger, jflash_executable(jlink_path))
        if rc != 0:
            return rc
        rc = run_commands([toc], tool)
        if rc != 0:
            return rc

    rc = run_commands([[str(tool / "app-write-mram"), "-p"]], tool)
    if rc != 0:
        return rc
    start_rtt_server(jlink_path)
    # Repeated, so the warning is the last thing shown as well as the first.
    warn_if_insecure_image(image)
    return 0


def main() -> int:
    workspace = Path(__file__).resolve().parents[2]
    parser = argparse.ArgumentParser(
        description="Flash a Linux image and the two Zephyr M55 images."
    )
    parser.add_argument("--image", default="", help="Linux image folder name.")
    parser.add_argument("--images-dir", default="", help="Directory containing images.")
    parser.add_argument("--flash-tool", default="", help="Path to the flash tool.")
    parser.add_argument("--jlink-path", default="", help="Path to the Segger J-Link tools.")
    parser.add_argument(
        "--soc",
        default=E8_PART,
        help="Target SoC part number (cfs.project.target) passed to configure_setools.",
    )
    parser.add_argument(
        "--he-project",
        type=Path,
        default=workspace / "cm55_he",
        help="The M55-HE Zephyr project (default: the workspace's cm55_he).",
    )
    parser.add_argument(
        "--hp-project",
        type=Path,
        default=workspace / "cm55_hp",
        help="The M55-HP Zephyr project (default: the workspace's cm55_hp).",
    )
    parser.add_argument(
        "--skip-ospi",
        type=parse_bool,
        nargs="?",
        const=True,
        default=False,
        help="Do not erase and reprogram the OSPI root filesystem, for when only "
        "the M55 images changed. With --erase, erase MRAM only. Accepts true/false.",
    )
    parser.add_argument(
        "--erase",
        action="store_true",
        help="Erase MRAM, and the OSPI too when the selected Linux image uses it, "
        "instead of flashing.",
    )
    parser.add_argument(
        "--dry-run",
        action="store_true",
        help="Run every check and print the MRAM map, but write nothing.",
    )
    args = parser.parse_args()

    if args.erase:
        if not args.dry_run:
            stop_gdb_servers()
        return erase_board(
            args.image,
            args.images_dir,
            args.flash_tool,
            args.jlink_path,
            args.soc,
            args.skip_ospi,
            args.dry_run,
        )
    return flash(
        args.image,
        args.images_dir,
        args.flash_tool,
        args.jlink_path,
        args.soc,
        args.he_project,
        args.hp_project,
        args.skip_ospi,
        args.dry_run,
    )


if __name__ == "__main__":
    sys.exit(main())
