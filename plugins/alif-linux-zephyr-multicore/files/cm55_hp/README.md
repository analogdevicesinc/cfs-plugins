# Zephyr application for an Alif E8 M55 core

A Zephyr blinky application that blinks the other LED on the board. It is one part of a
multi-core workspace in which Linux runs on the Cortex-A32 and the two Cortex-M55 cores
each run a Zephyr application.

- **Build** with the `build` task. The image is linked into the MRAM space left over by
  Linux (see `CONFIG_FLASH_LOAD_OFFSET` and `CONFIG_FLASH_LOAD_SIZE` in `prj.conf`).
- **Flash** with the **"Flash multi-core system"** task in the workspace's `a32` folder.
  It writes Linux and both M55 images together.
- Do **not** run `west flash` or an erase from this project. They write their own ATOC
  and wipe Linux.
- Output goes over SEGGER RTT, so it does not use the board's UART2/UART4 serial port
  (UART2 carries the Linux console). RTT is only served while a debug session is attached:
  use the TCP port `19021` (for example the VS Code Serial Monitor in TCP mode, `localhost`),
  or open the SEGGER J-Link RTT Viewer for device `AE822FA0E5597_HP` with the control block address
  `0x20000000`. The 4 KB buffer holds the output printed before you connected.

See `a32/README.md` in the workspace for the memory layout.
