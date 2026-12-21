# A32 Linux + M55 Zephyr multi-core (Alif Ensemble E8)

This workspace runs a **prebuilt Alif Linux image** on the Cortex-A32 and a Zephyr
application on each Cortex-M55 core (`cm55_he` and `cm55_hp`), and writes all three to
the board with one task.

It does **not** build Linux. Linux images are prebuilt and delivered in a separate
package. The Zephyr projects are built with their own `build` tasks.

## Selecting a Linux image

Each image lives in its own folder inside the Linux images package.
[IMAGES.md](IMAGES.md) summarises every available image and is generated
automatically the first time the workspace is opened. Run the
**"List Linux images for flash"** task to regenerate it. Choose an image by setting
`cfs.alif.linuxImage` in [.vscode/settings.json](.vscode/settings.json) to that
folder name. The workspace is set up for `BASE_IMAGE2_SCP_SSH`, which adds support for
`scp` and `ssh` to `BASE_IMAGE2`.

> **Warning:** `BASE_IMAGE2_SCP_SSH` allows root login without a password. Only connect
> a board running it directly to your PC, not to a shared network.

## MRAM layout

MRAM is 5.5 MB (`0x80000000` - `0x8057FFFF`). Linux uses the start of it. The Zephyr
images are linked into the space that is left:

| Image              | MRAM address                         | Reserved size |
| ------------------ | ------------------------------------ | ------------- |
| Linux (selected)   | from the image's `APSS_<image>.json` |               |
| M55-HP (`cm55_hp`) | `0x80460000`                         | 384 KB        |
| M55-HE (`cm55_he`) | `0x804C0000`                         | 704 KB        |
| ATOC package       | placed by SETOOLS at the top of MRAM | about 12 KB   |

The addresses are set in two places that must agree:

- `CONFIG_FLASH_LOAD_OFFSET` and `CONFIG_FLASH_LOAD_SIZE` in each Zephyr project's
  `prj.conf`, which control where the image is linked.
- [scripts/multicore_layout.json](scripts/multicore_layout.json), which controls where
  the flash task tells the Secure Enclave to start each core.

A Zephyr image has to run from the address it was linked at, so the flash task reads the
load address from each project's linked `build/zephyr/zephyr.elf` and refuses to write if
it differs from the layout. It also refuses to write a `zephyr.bin` that is older than
that ELF, as it is left over from an earlier build whose conversion to `.bin` did not
finish. A larger Linux image moves the end of Linux, so the task refuses to write if any
image would overlap another or leave MRAM.

## Flashing

1. Build both Zephyr projects: run the `build` task in `cm55_he` and in `cm55_hp`.
2. Run the **"Flash multi-core system"** task from this folder.

The task checks everything first and writes nothing to the board if any check fails. It
then generates one ATOC that combines the Linux image with both Zephyr images and writes
it with a single `app-write-mram` call.

If the Linux image has an `OSPI.json` (as `BASE_IMAGE2` does), the root filesystem is
also erased and reprogrammed with J-Flash. This step asks you to power cycle the board
part way through. It is slow and only needed the first time, or when the Linux image
changes. When only the Zephyr code changed, set `cfs.alif.skipOspi` to `true` in
[.vscode/settings.json](.vscode/settings.json) to skip it.

To check an image and the two Zephyr builds without touching the board, run
`flash_multicore.py` with `--dry-run`.

## Erasing

Run the **"Erase multi-core system"** task from this folder. It always erases MRAM. If
the selected Linux image has an `OSPI.json`, it erases the OSPI with J-Flash first, which
asks you to power cycle the board part way through. The OSPI is erased even when
`cfs.alif.skipOspi` is `true`; to erase MRAM only, run `flash_multicore.py` with
`--erase --skip-ospi`.

## The Zephyr projects' own tasks

`cm55_he` and `cm55_hp` only have build tasks. Do **not** use `west flash` or Alif's
erase from either project. They write their own ATOC, which replaces the whole MRAM
contents including Linux. Use the flash and erase tasks in this folder instead. Debug
launch attaches through J-Link and does not flash.

## Console output

Both Zephyr applications print over SEGGER RTT, which is read through the J-Link debug
probe. This leaves the board's single USB serial port, and its UART2/UART4 switch, to
Linux (UART2).

### Viewing the output

RTT is served over TCP by a J-Link GDB server. The **"Flash multi-core system"** task
leaves one running in the background for the M55-HP core, so no debug session is needed.
Connect a TCP terminal such as the VS Code Serial Monitor (TCP mode, `localhost`, port
`19021`). Only one client can be connected to a port at a time.

The J-Link serves one RTT stream at a time, so only one core can be read at once. To read
the M55-HE core, restart the server for that core as described below.

| Core               | RTT TCP port | J-Link device      |
| ------------------ | ------------ | ------------------ |
| M55-HP (`cm55_hp`) | `19021`      | `AE822FA0E5597_HP` |
| M55-HE (`cm55_he`) | `19022`      | `AE822FA0E5597_HE` |

This also applies when more than one J-Link GDB server is running, such as during a
multi-core debug session: every port carries the output of the core whose server started
first, so one core's output can appear on the port assigned to the other.

Without a J-Link GDB server, open the SEGGER J-Link RTT Viewer instead, connect over
USB/SWD to the device above, and set the RTT control block address to `0x20000000` (the
start of DTCM). The 4 KB buffer holds the output printed before you connected.

### Restarting the RTT server

The output stops when the board is reset or power cycled. To get it back, or to read the
M55-HE core instead, stop the server and start it again from a terminal. The commands
below are for the M55-HP core. Replace the J-Link folder with your own if it is installed
somewhere else.

#### Windows (PowerShell)

```powershell
Stop-Process -Name JLinkGDBServerCL -ErrorAction SilentlyContinue; Start-Sleep 1
Start-Process "C:\Program Files\SEGGER\JLink\JLinkGDBServerCL.exe" "-device AE822FA0E5597_HP -if SWD -nohalt -nogui" -WindowStyle Hidden
```

#### Linux

```sh
pkill -f JLinkGDBServerCLExe; sleep 1
nohup /opt/SEGGER/JLink/JLinkGDBServerCLExe -device AE822FA0E5597_HP -if SWD -nohalt -nogui >/dev/null 2>&1 &
```

#### macOS

```sh
pkill -f JLinkGDBServerCLExe; sleep 1
nohup /Applications/SEGGER/JLink/JLinkGDBServerCLExe -device AE822FA0E5597_HP -if SWD -nohalt -nogui >/dev/null 2>&1 &
```

For the M55-HE core, change the device to `AE822FA0E5597_HE` and add
`-rtttelnetport 19022` after `-nogui`. Its output is then on port `19022`.

These commands stop every running J-Link GDB server, which also ends a debug session that
is using one.

## Debugging the Zephyr cores

In order to start an interactive debug session for the Zephyr cores, the ACCESS_REQUEST
bit on the four A32-to-M55 transmit frames must be cleared. This is performed as a pre-launch
task using `ssh` to communicate with Linux on the A32. It requires that the board is connected
to your PC via an Ethernet cable, and that a direct Ethernet connection exists.

Flash with the multi-core task first, then start the debug session. "CFS: Multi-core Debug
with JLink (CM55_HE + CM55_HP)" in `cm55_hp` resets both M55 cores, downloads their
Zephyr images, and runs them to `main`; it does not preserve their running state.

A debug session serves its own core's output (port `19021` for `cm55_hp`, `19022` for
`cm55_he`), so it first stops the RTT server left running by the flash task. Left
running, that server would hold port `19021` and, having started first, put the M55-HP
output on the M55-HE port as well. It is not started again when the session ends:
restart it as described in
[Restarting the RTT server](#restarting-the-rtt-server) to keep reading the output.

### Zephyr configuration

The Alif Ensemble SoC does not select `HAS_SEGGER_RTT` in Zephyr, so each project's
`Kconfig` selects it to make `CONFIG_USE_SEGGER_RTT` available.

## Environment

The flash task resolves the Linux images, Alif SETools and J-Link paths from
CodeFusion Studio's installed package and tool configuration.

In order to debug the Zephyr cores, the board must be connected to the host computer
using an Ethernet cable and a direct Ethernet connection must exist. See
`Debugging the Zephyr cores` for information.
