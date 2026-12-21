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

"""Shared helpers for locating and describing the prebuilt Alif Linux images.

Both list_linux_images.py (used for discovery and IMAGES.md generation) and
the flashing scripts (flash_linux_image.py and flash_multicore.py) need to
find the images package root and recognise the selectable image folders inside
it, so that logic lives here.
"""
import os
import subprocess
from pathlib import Path

# Name of the CFS package that provides the Linux images (see .cfsdependencies).
IMAGES_PACKAGE = "alif_linux_images"


def is_image_folder(folder: Path) -> bool:
    """A folder is a flashable image if it carries that image's APSS config.

    Every image folder ships an ``APSS_<folder-name>.json`` alongside the image
    binaries, so its presence is what distinguishes an image folder from any
    other directory the package might contain.
    """
    return (folder / f"APSS_{folder.name}.json").is_file()


def find_image_folders(root: Path) -> list[Path]:
    """Return the selectable image folders under ``root``, sorted by name."""
    return sorted(
        (child for child in root.iterdir() if child.is_dir() and is_image_folder(child)),
        key=lambda folder: folder.name,
    )


def write_images_md(folders: list[Path], output: Path) -> None:
    """Concatenate each image folder's README into a single ``IMAGES.md``.

    Each image contributes a ``# <folder-name>`` section followed by that
    folder's ``README.md``; a folder without one still gets a heading with a
    note, so the file always lists every selectable image.
    """
    sections = ["# Available Linux images", ""]
    for folder in folders:
        sections.append(f"# {folder.name}")
        sections.append("")
        readme = folder / "README.md"
        if readme.is_file():
            sections.append(readme.read_text(encoding="utf-8").strip())
        else:
            sections.append("_(no README provided)_")
        sections.append("")

    output.write_text("\n".join(sections).rstrip() + "\n", encoding="utf-8")


def query_images_dir(cfs_cli: str) -> str:
    """Locate the images package via the CFS CLI's ``pkg path`` command.

    ``${cfs:tool.path.alif.linux_images}`` is only resolved inside a project's
    cfs.tasks.json, not in the workspace-level .code-workspace file, so a
    workspace-level task cannot rely on it. Asking the CLI is the fallback for
    that context (it is slow, hence a last resort in resolve_images_dir).
    """
    cli = f"{cfs_cli}.cmd" if os.name == "nt" and not cfs_cli.lower().endswith(".cmd") else cfs_cli
    try:
        result = subprocess.run(
            [cli, "pkg", "path", IMAGES_PACKAGE],
            capture_output=True,
            text=True,
            timeout=120,
        )
    except (OSError, subprocess.TimeoutExpired) as exc:
        print(f"[LIST] error: could not run '{cli} pkg path {IMAGES_PACKAGE}': {exc}")
        return ""

    lines = [line.strip() for line in result.stdout.splitlines() if line.strip()]
    if result.returncode != 0 or not lines:
        print(f"[LIST] error: '{cli} pkg path {IMAGES_PACKAGE}' failed: {result.stderr.strip()}")
        return ""
    return lines[-1]


def resolve_images_dir(images_dir: str, cfs_cli: str) -> str:
    """Pick the images directory, preferring values already resolved by CFS.

    Order: ``--images-dir``, the ``ALIF_LINUX_IMAGES_DIR`` environment variable
    (set only by the flash task's ``env`` in cfs.tasks.json, where
    ``${cfs:...}`` resolves), then ``cfs pkg path`` (slow, so only used when
    neither is available).
    """
    return (
        images_dir
        or os.environ.get("ALIF_LINUX_IMAGES_DIR", "")
        or query_images_dir(cfs_cli)
    )
