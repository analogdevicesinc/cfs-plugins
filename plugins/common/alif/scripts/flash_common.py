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

"""Shared utilities for Alif Linux image flashing across plugins."""
from __future__ import annotations

import json
import os
import shutil
import subprocess
import sys
from pathlib import Path

JFLASH_EXE_ENV = "CFS_JFLASH_EXE"

# The Linux image that contains passwordless scp and ssh.
SCP_SSH_IMAGE = "BASE_IMAGE2_SCP_SSH"


def warn_if_insecure_image(image: str) -> None:
    """Warn when the selected Linux image must be kept off shared networks."""
    # Windows finds the image folder whatever the case of the setting.
    if image.upper() == SCP_SSH_IMAGE:
        rule = "*" * 72
        lines = (
            rule,
            f"WARNING: {SCP_SSH_IMAGE} allows root login without a password.",
             "Only connect the board directly to your PC, not to a shared network.",
            rule,
        )
        # Set apart from the tool output around it, so it is not missed.
        print("\n" + "\n".join(f"[FLASH] {line}" for line in lines) + "\n", flush=True)


def run_commands(commands: list[list[str]], cwd: Path) -> int:
    """Execute a sequence of commands, stopping on first failure."""
    for command in commands:
        print(f"[FLASH] run {' '.join(command)} in {cwd}")
        result = subprocess.run(command, cwd=cwd)
        if result.returncode != 0:
            return result.returncode
    return 0


def configure_setools(tool: Path, part: str) -> int:
    """Configure SETOOLS for the specified part number."""
    script = Path(__file__).resolve().parent / "configure_setools.py"
    command = [sys.executable, str(script), part]
    print(f"[FLASH] run {' '.join(command)}")
    env = {**os.environ, "ALIF_SE_TOOLS_DIR": str(tool)}
    return subprocess.run(command, env=env).returncode


def load_ospi_entries(ospi_path: Path, src: Path) -> list[dict]:
    """Load and validate OSPI entries from OSPI.json."""
    with open(ospi_path) as handle:
        data = json.load(handle)
    # Accept either a top-level list or a dict wrapping the list.
    if isinstance(data, dict):
        data = next((v for v in data.values() if isinstance(v, list)), None)
    if not isinstance(data, list) or not data:
        raise ValueError(f"{ospi_path} does not contain any OSPI entries")
    for index, entry in enumerate(data):
        if not isinstance(entry, dict):
            raise ValueError(f"{ospi_path} entry {index} is not an object")
        if not entry.get("address"):
            raise ValueError(f"{ospi_path} entry {index} is missing 'address'")
        filename = entry.get("filename")
        if not filename:
            raise ValueError(f"{ospi_path} entry {index} is missing 'filename'")
        if not (src / filename).is_file():
            raise ValueError(
                f"{ospi_path} entry {index} references missing file: {src / filename}"
            )
    return data


def mram_binaries(apss: dict) -> dict[str, str]:
    """The files an ``APSS_<image>.json`` writes to MRAM, as {entry name: binary}.

    Only entries with an ``mramAddress`` are images from the Linux image folder.
    Others, such as ``DEVICE``, name files SETOOLS already has.
    """
    return {
        key: entry["binary"]
        for key, entry in apss.items()
        if isinstance(entry, dict) and "mramAddress" in entry
    }


def stage_mram_binaries(apss: dict, src: Path, images_dst: Path) -> None:
    """Copy the files an APSS config writes to MRAM from ``src`` into ``images_dst``."""
    for name in mram_binaries(apss).values():
        print(f"[FLASH] copy {src / name} -> {images_dst}")
        shutil.copyfile(src / name, images_dst / name)


def stage_ospi_binaries(
    entries: list[dict], src: Path, ospi_dst: Path
) -> list[tuple[Path, str]]:
    """Copy the files named in ``OSPI.json`` from ``src`` into ``ospi_dst`` for J-Flash.
    J-Flash identifies a raw binary by its extension, so each copy is named
    ``<filename>.bin``. ``ospi_dst`` is emptied first, so it must be a folder that
    is used for nothing else.
    Returns (staged file, OSPI address) for each entry.
    """
    if not entries:
        return []
    # Remove what an earlier flash left, such as another image's root filesystem.
    if ospi_dst.exists():
        shutil.rmtree(ospi_dst)
    ospi_dst.mkdir(parents=True)
    staged = []
    for entry in entries:
        filename = entry["filename"]
        bin_path = ospi_dst / f"{filename}.bin"
        print(f"[FLASH] copy {src / filename} -> {bin_path}")
        shutil.copyfile(src / filename, bin_path)
        staged.append((bin_path, entry["address"]))
    return staged


def jflash_executable(jlink_path: str) -> str:
    """Resolve the JFlash executable under the J-Link install directory.

    An explicit path in the ``CFS_JFLASH_EXE`` environment variable always wins.
    Otherwise check the known per-platform locations and return the first that
    exists. SEGGER does not document a macOS command-line path, so JFlash there
    ships inside the ``.app`` bundle. The flat ``JFlashExe`` fallback covers a
    future repackaging. When nothing is found the first candidate is returned so
    the caller's ``is_file()`` check reports a concrete path.
    """
    override = os.environ.get(JFLASH_EXE_ENV, "").strip()
    if override:
        return override

    base = Path(jlink_path)
    if sys.platform == "win32":
        candidates = [base / "JFlash.exe"]
    elif sys.platform == "darwin":
        candidates = [
            base / "JFlash.app" / "Contents" / "MacOS" / "JFlashExe",
            base / "JFlashExe",
        ]
    else:
        candidates = [base / "JFlashExe"]

    for candidate in candidates:
        if candidate.is_file():
            return str(candidate)
    return str(candidates[0])


def check_jflash_inputs(src: Path, jlink_path: str) -> tuple[Path, list[str]]:
    """Validate what J-Flash needs to reach the OSPI; returns (project, problems)."""
    errors = []
    segger = src / "seggerflash.jflash"
    if not segger.exists():
        errors.append(f"{src / 'OSPI.json'} exists but {segger} is missing")
    if not jlink_path:
        errors.append("J-Link path (cfs.jlink.path) is not set")
    elif not Path(jflash_executable(jlink_path)).is_file():
        errors.append(f"J-Flash executable not found: {jflash_executable(jlink_path)}")
    return segger, errors


def check_ospi(src: Path, jlink_path: str) -> tuple[list[dict], Path | None, list[str]]:
    """Validate the OSPI inputs; returns (entries, J-Flash project, problems)."""
    ospi = src / "OSPI.json"
    if not ospi.exists():
        return [], None, []
    segger, errors = check_jflash_inputs(src, jlink_path)
    entries = []
    try:
        entries = load_ospi_entries(ospi, src)
    except (ValueError, json.JSONDecodeError) as error:
        errors.append(str(error))
    return entries, segger, errors


def check_jflash(jflash: str) -> int:
    """Report a missing J-Flash executable; returns 0 when it exists."""
    if Path(jflash).is_file():
        return 0
    print(f"[FLASH_OSPI] error: J-Flash executable not found: {jflash}")
    print(
        f"[FLASH_OSPI] Set {JFLASH_EXE_ENV} to the JFlash executable if SEGGER has "
        "changed its install layout."
    )
    return 1


def erase_mram(tool: Path) -> int:
    """Erase the application area of MRAM, including the ATOC.

    app-write-mram exits before the erase finishes, so wait for it here on the
    port chosen by ``configure_setools`` or the next flash will fail.
    """
    rc = run_commands([[str(tool / "app-write-mram"), "-e", "app", "-v"]], tool)
    if rc != 0:
        return rc

    # Imported here so pyserial is only needed when the board is erased.
    from configure_setools import finish_erase, read_saved_port

    finish_erase(read_saved_port(tool))
    return 0


def erase_ospi(tool: Path, segger: Path, jflash: str) -> int:
    """Erase the whole OSPI flash using SEGGER J-Flash.

    J-Flash can only reach the OSPI while the CPU stubs are running, so this
    first replaces the MRAM contents with the stub ATOC and asks for a power
    cycle. MRAM is left holding the stubs afterwards.
    """
    rc = check_jflash(jflash)
    if rc != 0:
        return rc

    rc = run_commands(
        [[str(tool / "app-gen-toc"), "-f", "build/config/app-cpu-stubs.json"]],
        tool,
    )
    if rc != 0:
        return rc
    rc = run_commands([[str(tool / "app-write-mram"), "-p"]], tool)
    if rc != 0:
        return rc

    input("[FLASH_OSPI] Power cycle the board, then press Enter to continue...")

    return run_commands(
        [[jflash, "-openprj", str(segger), "-erasechip", "-exit"]],
        tool,
    )


def erase_board(
    image: str,
    images_dir: str,
    flash_tool: str,
    jlink_path: str,
    part: str,
    skip_ospi: bool = False,
    dry_run: bool = False,
) -> int:
    """Erase MRAM, and the OSPI too when the selected Linux image uses it."""
    if not flash_tool:
        print("[FLASH] error: missing values for: flash_tool")
        return 1

    # The image only decides whether the OSPI is erased, but if it cannot be
    # found that cannot be decided, so stop rather than leave the OSPI behind.
    segger = None
    if not skip_ospi:
        src = Path(images_dir) / image
        if not image or not images_dir or not src.is_dir():
            where = src if image and images_dir else "image or images_dir not set"
            print(f"[FLASH] error: Linux image folder not found ({where})")
            print(
                "[FLASH] It is needed to tell whether the Linux image uses OSPI. Check "
                "that cfs.alif.linuxImage in .vscode/settings.json names an existing "
                "image, or pass --skip-ospi to erase MRAM only."
            )
            return 1
        if (src / "OSPI.json").exists():
            segger, errors = check_jflash_inputs(src, jlink_path)
            if errors:
                for error in errors:
                    print(f"[FLASH] error: {error}")
                print("[FLASH] nothing was erased")
                return 1

    targets = "MRAM and OSPI" if segger is not None else "MRAM"
    if dry_run:
        print(f"[FLASH] dry run: would erase {targets}, nothing was erased")
        return 0
    print(f"[FLASH] erasing {targets}")

    tool = Path(flash_tool)
    rc = configure_setools(tool, part)
    if rc != 0:
        return rc

    # Erasing the OSPI leaves the CPU stubs in MRAM, so it has to come first.
    if segger is not None:
        rc = erase_ospi(tool, segger, jflash_executable(jlink_path))
        if rc != 0:
            return rc

    return erase_mram(tool)


def flash_ospi(
    images: list[tuple[Path, str]], tool: Path, segger: Path, jflash: str
) -> int:
    """Flash the images staged by ``stage_ospi_binaries`` using SEGGER J-Flash.

    The images are staged by the caller before the board is touched, since the
    steps below modify the board and erase the existing OSPI image.
    """
    rc = check_jflash(jflash)
    if rc != 0:
        return rc

    rc = erase_ospi(tool, segger, jflash)
    if rc != 0:
        return rc

    for bin_path, address in images:
        rc = run_commands(
            [
                [
                    jflash,
                    "-openprj",
                    str(segger),
                    "-open",
                    f"{bin_path},{address}",
                    "-programverify",
                    "-exit",
                ]
            ],
            tool,
        )
        if rc != 0:
            return rc
    return 0
