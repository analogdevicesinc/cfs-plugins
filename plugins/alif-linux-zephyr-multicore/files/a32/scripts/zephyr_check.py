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

"""Check that a Zephyr build is safe to flash.

The link address is read from the linked ``zephyr.elf``, not from the build
configuration, which can change without a successful rebuild. ``zephyr.bin`` is
written from that ELF after linking, so a ``zephyr.bin`` older than the ELF is
left over from an earlier build and is never accepted.
"""
from __future__ import annotations

import struct
from pathlib import Path

ELF_MAGIC = bytes([0x7F]) + b"ELF"
ELFCLASS32 = 1
ELFDATA2LSB = 1
PT_LOAD = 1


def zephyr_build_dir(project: Path) -> Path:
    return project / "build" / "zephyr"


def read_load_address(elf: Path) -> int:
    """The lowest physical address of the loadable segments of a 32-bit little-endian ELF.

    That is where the image starts in MRAM. The physical (load) address is used
    because for Zephyr's XIP builds the run address of initialised data is in RAM.
    """
    data = elf.read_bytes()
    if data[:6] != ELF_MAGIC + bytes([ELFCLASS32, ELFDATA2LSB]):
        raise ValueError(f"{elf} is not a 32-bit little-endian ELF file")
    (phoff,) = struct.unpack_from("<I", data, 0x1C)
    phentsize, phnum = struct.unpack_from("<2H", data, 0x2A)

    addresses = []
    for index in range(phnum):
        p_type, _offset, _vaddr, paddr, filesz, *_ = struct.unpack_from(
            "<8I", data, phoff + index * phentsize
        )
        if p_type == PT_LOAD and filesz:
            addresses.append(paddr)
    if not addresses:
        raise ValueError(f"{elf} has no loadable segments")
    return min(addresses)


def check_zephyr_build(
    name: str, project: Path, expected_address: int, load_offset: int
) -> list[str]:
    """Problems that stop this core's image being written, empty if it is fine.

    ``expected_address`` is where the ATOC places the image and ``load_offset``
    the ``CONFIG_FLASH_LOAD_OFFSET`` that links it there.
    """
    build = zephyr_build_dir(project)
    binary = build / "zephyr.bin"
    elf = build / "zephyr.elf"
    rebuild = f"Build the {name} project first (task 'build') in {project}."

    for path in (binary, elf):
        if not path.is_file():
            return [f"{name}: {path} not found. {rebuild}"]

    if binary.stat().st_mtime_ns < elf.stat().st_mtime_ns:
        return [
            f"{name}: {binary} is older than {elf}, so it is left over from an earlier "
            f"build. {rebuild}"
        ]

    try:
        link = read_load_address(elf)
    except (ValueError, struct.error, OSError) as error:
        return [f"{name}: cannot read {elf}: {error}. {rebuild}"]

    if link != expected_address:
        return [
            f"{name}: linked at {link:#010x} but the ATOC places it at "
            f"{expected_address:#010x}. Set CONFIG_FLASH_LOAD_OFFSET={load_offset:#x} in "
            f"{project / 'prj.conf'} and rebuild (pristine)."
        ]
    return []
