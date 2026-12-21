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

import os
import re
import subprocess
import sys
import time
from pathlib import Path

import serial.tools.list_ports

SEGGER_VID = 0x1366
PORT_CONFIG_FILE = "isp_config_data.cfg"
ANSI_ESCAPE = re.compile(r"\x1b\[[0-9;?]*[A-Za-z]")
DEFAULT_PORT_CONFIG = (
    "comport\n"
    "timeout tx 2.0\n"
    "timeout rx 0.5\n"
    "stopbits 1\n"
    "bytesize 8\n"
    "rtscts   False\n"
    "xonxoff  False\n"
)
PART_REVISIONS = {"AE822FA0E5597LS0": "A1", "AB1C1F4M51820PH0": "A8"}


def run_commands(tools_dir, name, *args, **kwargs):
    # CreateProcess adds ".exe" on Windows, so no extension handling is needed.
    return subprocess.run(
        [os.path.join(tools_dir, name), *args],
        cwd=tools_dir,
        stdin=subprocess.DEVNULL,
        **kwargs,
    )

def list_segger_ports():
    return sorted(
        p.device for p in serial.tools.list_ports.comports() if p.vid == SEGGER_VID
    )


def read_part_from_port(tools_dir, port):
    part, failure = None, "no response"
    try:
        result = run_commands(
            tools_dir, "maintenance", "-c", port, "-opt", "getrevision",
            capture_output=True, text=True, timeout=30,
        )
        output = ANSI_ESCAPE.sub("", result.stdout + result.stderr)
        match = re.search(r"ALIF_PN\s*=\s*(\w+)", output)
        if result.returncode == 0 and match:
            part = match.group(1).upper()
    except subprocess.TimeoutExpired:
        failure = "timed out"
    if not part:
        print(f"  {failure}", flush=True)
    return part

def write_saved_port(tools_dir, port):
    config = Path(tools_dir) / PORT_CONFIG_FILE
    # A freshly installed package ships without this file.
    text = config.read_text(encoding="utf-8") if config.exists() else DEFAULT_PORT_CONFIG
    lines = text.split("\n")
    lines[0] = f"comport {port}"
    with open(config, "w", encoding="utf-8", newline="\n") as f:
        f.write("\n".join(lines))

def read_saved_port(tools_dir):
    # The first line is "comport <port>", as written by write_saved_port().
    config = Path(tools_dir) / PORT_CONFIG_FILE
    return config.read_text(encoding="utf-8").split("\n", 1)[0].split(" ", 1)[1].strip()

def finish_erase(port):
    # app-write-mram exits before the erase finishes (~11 s), so its own
    # STOP_ISP and reset are lost and the SE stops responding. Retry STOP_ISP
    # until the SE ACKs it (the erase's own ACK may arrive before the port
    # opens), then reset.
    print("Waiting for the MRAM erase to complete...", flush=True)
    ack = b"\x03\xfe\xff"
    stop_isp = b"\x03\x01\xfc"
    deadline = time.monotonic() + 60
    with serial.Serial(port, 57600, timeout=1) as uart:
        while True:
            uart.write(stop_isp)
            if uart.read_until(ack).endswith(ack):
                break
            if time.monotonic() > deadline:
                sys.exit("The SE did not respond within 60 s of the MRAM erase.")

        uart.write(b"\x03\x09\xf4")  # COMMAND_RESET_DEVICE
        uart.flush()
    print("Erase complete.")

def choose_port(matching_ports, part):
    if len(matching_ports) == 1:
        return matching_ports[0]
    for number, port in enumerate(matching_ports, 1):
        print(f"{number} {port}")
    count = len(matching_ports)
    while True:
        try:
            answer = input(f"Several {part} boards found. Port number (1-{count}): ")
        except EOFError:
            sys.exit("No port selected.")
        try:
            choice = int(answer)
        except ValueError:
            choice = 0
        if 1 <= choice <= count:
            return matching_ports[choice - 1]
        print(f"Enter a number from 1 to {count}.")

def main():
    part = sys.argv[1].upper()
    rev = PART_REVISIONS[part]
    tools_dir = os.environ["ALIF_SE_TOOLS_DIR"]
    ports = list_segger_ports()

    print(f"Configuring SE tools for {part}...", flush=True)
    run_commands(tools_dir, "tools-config", "-k", part, "-r", rev, check=True)
    matching_ports = [port for port in ports if read_part_from_port(tools_dir, port) == part]

    if not matching_ports:
        sys.exit(f"No matching ports found for {part}.")

    port = choose_port(matching_ports, part)

    write_saved_port(tools_dir, port)

    print(f"SE-UART port set to {port}.")

    if "--erase" in sys.argv[2:]:
        run_commands(tools_dir, "app-write-mram", "-e", "app", "-v", check=True)
        finish_erase(port)

if __name__ == "__main__":
    main()
