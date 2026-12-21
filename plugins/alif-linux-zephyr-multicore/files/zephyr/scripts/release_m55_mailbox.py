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

"""Release the MHUv2 ACCESS_REQUEST that Linux holds on the A32 -> M55 transmit frames.

While it is 1, that core's AIRCR.SYSRESETREQ is dropped, J-Link falls back to the
reset pin and the whole SoC (Linux included) reboots. Run before a debug "launch"
session.

The registers are cleared with ``devmem`` on the board, over SSH. The board is
taken from the ``BOARD`` environment variable (default ``root@192.168.7.2``) and
is pinged first, so that a board that is off or unplugged is reported as such.
"""
from __future__ import annotations

import argparse
import os
import subprocess
import sys

DEFAULT_BOARD = "root@192.168.7.2"

# The sender frames Linux transmits on: devkit-e8.dtb mailbox@1b0x0000, *_tx.
SENDER_FRAMES = {
    "hp": (0x1B000000, 0x1B020000),
    "he": (0x1B040000, 0x1B060000),
}
ACCESS_REQUEST_OFFSET = 0xF88

PING_TIMEOUT = 5  # seconds

SSH_OPTIONS = [
    "ConnectTimeout=8",
    "StrictHostKeyChecking=no",
    "UserKnownHostsFile=/dev/null",
    "LogLevel=ERROR",
]

# Run by the board's shell: clear each register, then read it back.
REMOTE_SCRIPT = """\
fail=0
for a in {registers}; do
  devmem $a 32 0
  v=$(devmem $a 32)
  echo "$a = $v"
  [ "$v" = 0x00000000 ] || fail=1
done
exit $fail
"""


def access_request_registers(core: str) -> list[str]:
    """The ACCESS_REQUEST register addresses for ``core`` (``hp``, ``he`` or ``all``)."""
    cores = SENDER_FRAMES if core == "all" else [core]
    return [
        f"0x{frame + ACCESS_REQUEST_OFFSET:08X}" for name in cores for frame in SENDER_FRAMES[name]
    ]


def responds_to_ping(host: str) -> bool:
    """Whether ``host`` answers a single ping within ``PING_TIMEOUT`` seconds."""
    windows = sys.platform == "win32"
    command = ["ping", "-n" if windows else "-c", "1", host]
    try:
        result = subprocess.run(
            command, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, timeout=PING_TIMEOUT
        )
    except (OSError, subprocess.TimeoutExpired):
        return False
    if result.returncode != 0:
        return False
    # Windows ping also exits with 0 on "Destination host unreachable"; only a
    # reply from the host itself carries a TTL.
    return not windows or b"TTL=" in result.stdout


def release(board: str, core: str) -> int:
    """Clear the ACCESS_REQUEST registers on ``board``; returns 0 once all read back as 0."""
    command = ["ssh"]
    for option in SSH_OPTIONS:
        command += ["-o", option]
    # The script goes over stdin so that it needs no quoting for the local shell.
    command += [board, "sh", "-s"]
    script = REMOTE_SCRIPT.format(registers=" ".join(access_request_registers(core)))
    try:
        result = subprocess.run(command, input=script.encode("ascii"))
    except OSError as error:
        print(f"cannot run ssh: {error}", file=sys.stderr)
        return 1
    return result.returncode


def main() -> int:
    parser = argparse.ArgumentParser(
        description="Release the MHUv2 ACCESS_REQUEST that Linux holds on the M55 cores.",
        epilog=f"The board is taken from the BOARD environment variable (default {DEFAULT_BOARD}).",
    )
    parser.add_argument(
        "core",
        nargs="?",
        choices=["hp", "he", "all"],
        default="all",
        help="The core to release (default: all).",
    )
    args = parser.parse_args()

    board = os.environ.get("BOARD") or DEFAULT_BOARD
    host = board.rsplit("@", 1)[-1]
    if not responds_to_ping(host):
        print(
            f"The board at {host} does not respond to ping. Check that it is powered, has"
            " booted Linux and is connected to this machine, or set the BOARD environment"
            " variable if it is at a different address.",
            file=sys.stderr,
        )
        return 1

    if release(board, args.core) != 0:
        print("ACCESS_REQUEST not cleared", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
