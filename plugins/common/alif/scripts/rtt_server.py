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

"""Serve one M55 core's SEGGER RTT output over TCP, without a debug session.

``start_server()`` starts a J-Link GDB server in the background for the core. It
attaches without halting or resetting the core and serves its RTT output on a
local TCP port, where a TCP terminal such as the VS Code Serial Monitor can read
it.

The J-Link serves one RTT stream at a time: with two servers running, both
carry the output of the core whose server started first. So before a server is
started, ``stop_servers()`` stops every J-Link GDB server that is already
running, including the one behind a debug session.

Run as a script with ``--stop``, the servers that do not belong to a debug
session are stopped, which frees their RTT port for a debug session that is
about to start.
"""
from __future__ import annotations

import argparse
import os
import signal
import subprocess
import sys
import tempfile
import time
from pathlib import Path

SERVER_NAME = "JLinkGDBServerCL.exe" if sys.platform == "win32" else "JLinkGDBServerCLExe"

# Passed by cortex-debug to every server it starts for a debug session.
DEBUG_SESSION_ARG = "-singlerun"
# Printed by the server once it has attached to the core.
READY_TEXT = "Waiting for GDB connection"
# The RTT port a J-Link GDB server uses when it is not given one.
DEFAULT_RTT_PORT = 19021
START_TIMEOUT = 20.0
STOP_TIMEOUT = 5.0

LOG_FILE = Path(tempfile.gettempdir()) / "cfs_rtt_server.log"


def running_servers() -> list[int]:
    """The process IDs of every running J-Link GDB server."""
    if sys.platform == "win32":
        command = ["tasklist", "/FI", f"IMAGENAME eq {SERVER_NAME}", "/FO", "CSV", "/NH"]
        result = subprocess.run(command, capture_output=True, text=True)
        fields = (line.strip().strip('"').split('","') for line in result.stdout.splitlines())
        return [int(row[1]) for row in fields if len(row) > 1 and row[1].isdigit()]
    result = subprocess.run(["pgrep", "-f", SERVER_NAME], capture_output=True, text=True)
    return [int(pid) for pid in result.stdout.split() if pid.isdigit()]


def debug_servers() -> list[int]:
    """The process IDs of the running J-Link GDB servers that belong to a debug session."""
    if sys.platform == "win32":
        # tasklist does not report a process's arguments.
        query = f"Name='{SERVER_NAME}' AND CommandLine LIKE '%{DEBUG_SESSION_ARG}%'"
        command = [
            "powershell",
            "-NoProfile",
            "-Command",
            f'(Get-CimInstance Win32_Process -Filter "{query}").ProcessId',
        ]
    else:
        command = ["pgrep", "-f", f"{SERVER_NAME}.* {DEBUG_SESSION_ARG}"]
    result = subprocess.run(command, capture_output=True, text=True)
    return [int(pid) for pid in result.stdout.split() if pid.isdigit()]


def stop_servers(standalone_only: bool = False) -> list[int]:
    """Stop every running J-Link GDB server; returns the ones that would not stop.

    With ``standalone_only`` the servers that belong to a debug session are left
    running.
    """
    pids = running_servers()
    if standalone_only and pids:
        debug = debug_servers()
        pids = [pid for pid in pids if pid not in debug]
    if not pids:
        return []
    for pid in pids:
        print(f"[RTT] stopping the J-Link GDB server (PID {pid})")
        if sys.platform == "win32":
            subprocess.run(["taskkill", "/F", "/PID", str(pid)], capture_output=True)
        else:
            try:
                os.kill(pid, signal.SIGTERM)
            except OSError:
                pass
    # A server takes a moment to exit and release the J-Link.
    deadline = time.monotonic() + STOP_TIMEOUT
    while True:
        remaining = [pid for pid in running_servers() if pid in pids]
        if not remaining or time.monotonic() >= deadline:
            return remaining
        time.sleep(0.25)


def start_server(jlink_path: str, device: str) -> int:
    """Start a background J-Link GDB server serving ``device``'s RTT output.

    The server is left to use its own default RTT port.
    """
    server = Path(jlink_path) / SERVER_NAME
    if not jlink_path or not server.is_file():
        print(f"[RTT] error: J-Link GDB server not found: {server}")
        return 1

    command = [str(server), "-device", device, "-if", "SWD", "-nohalt", "-nogui"]
    # The server has to outlive this script and the terminal the task ran in.
    if sys.platform == "win32":
        detached = {
            "creationflags": subprocess.CREATE_NEW_PROCESS_GROUP | subprocess.CREATE_NO_WINDOW
        }
    else:
        detached = {"start_new_session": True}
    print(f"[RTT] run {' '.join(command)}")
    with open(LOG_FILE, "w", encoding="utf-8") as log:
        process = subprocess.Popen(
            command,
            stdin=subprocess.DEVNULL,
            stdout=log,
            stderr=subprocess.STDOUT,
            **detached,
        )

    deadline = time.monotonic() + START_TIMEOUT
    while process.poll() is None and time.monotonic() < deadline:
        if READY_TEXT in LOG_FILE.read_text(encoding="utf-8", errors="replace"):
            print(f"[RTT] the J-Link GDB server for {device} is running (PID {process.pid})")
            print(f"[RTT] RTT output is on TCP port {DEFAULT_RTT_PORT} (localhost)")
            return 0
        time.sleep(0.25)

    if process.poll() is None:
        process.kill()
        print(f"[RTT] error: the J-Link GDB server did not attach to {device}")
    else:
        print(f"[RTT] error: the J-Link GDB server exited with code {process.returncode}")
    print(f"[RTT] its output ({LOG_FILE}):")
    print(LOG_FILE.read_text(encoding="utf-8", errors="replace").rstrip())
    return 1


def main() -> int:
    parser = argparse.ArgumentParser(
        description="Stop the J-Link GDB servers that serve RTT output without a debug session."
    )
    parser.add_argument(
        "--stop",
        action="store_true",
        required=True,
        help="Stop the servers that do not belong to a debug session.",
    )
    parser.parse_args()

    remaining = stop_servers(standalone_only=True)
    if remaining:
        pids = ", ".join(str(pid) for pid in remaining)
        print(f"[RTT] error: could not stop the J-Link GDB server already running (PID {pids})")
        print(
            "[RTT] It may have been started as administrator. Stop it yourself, then "
            "try again."
        )
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
