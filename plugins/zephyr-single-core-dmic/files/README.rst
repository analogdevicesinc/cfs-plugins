.. zephyr:code-sample:: dmic
   :name: Single core DMIC
   :relevant-api: pdm_interface

   Determine the direction of a sound using DMIC microphones

Overview
********

This sample demonstrates on initialising and reading data from the digital
microphones on the Alif Ensemble E8 using Zephyr's :ref:`DMIC API <dmic_api>`.
This application listens for signals that exceed the threshold value. Upon
receiving such a signal, it determines whether the sound came from the right,
left, or to the centre of the board. These directions were arbitrarily chosen
and assumes the side of the board with the USB ports is facing the user.

Requirements
************

Your board must have at least two digital microphones (DMIC) outputting data to
a PDM interface. 

Building and Running
********************

Run the **Flash & run (Jlink)** task from the ``cm55_he`` project
directly in the CodeFusion Studio (CFS) tool. It builds the application and
flashes the core in one step.

Console output on Alif SoCs
===========================

On the Alif DevKits the console is sent over SEGGER RTT
(``CONFIG_USE_SEGGER_RTT`` and ``CONFIG_RTT_CONSOLE``) instead of a UART, so it
is read through the J-Link debug probe and no serial connection is needed.

- After **flash & run (JLink)**, a J-Link GDB server is left running in the
  background and serves the RTT output on TCP port ``19021``. It keeps
  running after flashing, including while you debug in CodeFusion Studio,
  so the log stays available. Connect a TCP terminal, such as the VS Code
  Serial Monitor in TCP mode (``localhost``, port ``19021``), to view it.
- Alternatively, open the SEGGER J-Link RTT Viewer, connect over
  USB/SWD to the ``CM55_HE`` core and set the RTT control block address to the
  address of the ``_SEGGER_RTT`` symbol in ``build/zephyr/zephyr.map``.

Only one client can be connected to the RTT output at a time.

The Alif Ensemble SoC does not select ``HAS_SEGGER_RTT`` in Zephyr, so the
project's ``Kconfig`` selects it to make ``CONFIG_USE_SEGGER_RTT`` available.
