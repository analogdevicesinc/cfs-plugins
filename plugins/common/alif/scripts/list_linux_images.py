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

"""List the available prebuilt Alif Linux images and generate IMAGES.md.

This is the read-only discovery half of the Linux image flow. It scans the
images package for selectable image folders and, when asked, concatenates their
READMEs into a single IMAGES.md so the descriptions can be opened in the editor.

It runs automatically on folder open (via the workspace-level "List Linux
images" task) and on demand (via the "List Linux images for flash" task). The
flashing operation lives in flash_multicore.py and flash_linux_image.py.
"""
import argparse
import sys
from pathlib import Path

from linux_images import find_image_folders, resolve_images_dir, write_images_md


def list_images(images_dir: str, images_md: str = "") -> int:
    """Print the image folder names available in the Linux images package.

    ``images_dir`` is the package root; each immediate subfolder that carries an
    ``APSS_<name>.json`` is a selectable image. The printed names are exactly the
    values ``cfs.alif.linuxImage`` (and the flashing scripts) accept.
    When ``images_md`` is given, each image folder's ``README.md`` is additionally
    concatenated into that file (``IMAGES.md``).
    """
    if not images_dir:
        print("[LIST] error: no images directory supplied")
        return 1

    root = Path(images_dir)
    if not root.is_dir():
        print(f"[LIST] error: images directory not found: {root}")
        return 1

    folders = find_image_folders(root)

    if not folders:
        print(f"[LIST] no Linux images found in {root}")
        if images_md:
            write_images_md(folders, Path(images_md))
            print(f"[LIST] wrote {images_md}")
        return 0

    print(f"[LIST] Linux images available in {root}:")
    for folder in folders:
        print(f"  {folder.name}")
    print(
        "[LIST] Set cfs.alif.linuxImage in .vscode/settings.json to one of the "
        "names above, then run the 'Flash <...>' task."
    )

    if images_md:
        write_images_md(folders, Path(images_md))
        print(f"[LIST] wrote image descriptions to {images_md}")

    return 0


def main() -> int:
    parser = argparse.ArgumentParser(
        description="List the available Alif Linux images and generate IMAGES.md."
    )
    parser.add_argument("--images-dir", default="", help="Directory containing images.")
    parser.add_argument(
        "--images-md",
        default="",
        help="Also write each image's README into this IMAGES.md file.",
    )
    parser.add_argument(
        "--cfs-cli",
        default="cfs",
        help="Path to the CFS CLI, used to locate the images package when "
        "neither --images-dir nor ALIF_LINUX_IMAGES_DIR is set.",
    )
    parser.add_argument(
        "--skip-if-exists",
        action="store_true",
        help="With --images-md, do nothing if the IMAGES.md file already exists. "
        "Used by the folder-open task to avoid the slow package lookup on every "
        "open. The explicit task omits it to force a refresh.",
    )
    args = parser.parse_args()

    if args.skip_if_exists and args.images_md and Path(args.images_md).is_file():
        return 0

    return list_images(
        resolve_images_dir(args.images_dir, args.cfs_cli), args.images_md
    )


if __name__ == "__main__":
    sys.exit(main())
