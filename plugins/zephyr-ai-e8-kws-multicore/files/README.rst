.. zephyr:code-sample:: tflite-kws-alif
   :name: TensorFlow KWS (CM55-HE / CM55-HP)
   :relevant-api: tflm

   Run a tflite model inference on the HE and HP NPU's

Overview
********

This sample runs a key word spotting Tensorflow Lite Micro model on each
core using the associated Ethos U55 NPU.
It runs through an input array and prints the keyword detected for each sample.

The workspace runs the same application on each core. ``CM55_HE`` prints the
output of both cores over SEGGER RTT; see `Console Output`_.

Building and Running
********************

Set **SW4** to **SE** so the SE tools can communicate with the board. It can
stay in this position, because the console output does not use a UART.

Run the **Flash & Run Multi-core (Jlink)** task from the ``CM55_HP`` project
directly in the CodeFusion Studio (CFS) tool. It builds both ``CM55_HE``
and ``CM55_HP`` and flashes both cores in one step -- flashing either core
on its own would leave the other core's firmware untouched or overwrite it
with a placeholder stub, so there is no separate per-core flash task.

After flashing both cores, each core runs inference on its local dataset, and
``CM55_HE`` prints both cores' detected keywords and performance summaries.

To use the U85 instead, change the accelerator to ``NPU_HG`` and update the
``prj.conf`` and ``app.overlay`` files.

Console Output
**************

Both cores send their console output over SEGGER RTT
(``CONFIG_USE_SEGGER_RTT`` and ``CONFIG_RTT_CONSOLE``) instead of a UART, so
no UART is needed and **SW4** can stay in the SE position.

Only one core's RTT can be read reliably at a time through the single J-Link
probe, so ``CM55_HE`` prints both cores' output. ``CM55_HP`` sends its
``printk`` output to a 16 KB log at ``0x027F0000``, in the last 64 KB of SRAM1,
which both images leave unused. After its own test, ``CM55_HE`` prints that log under
a ``===== CM55-HP =====`` header and keeps printing anything new.
``src/hp_log.hpp`` holds this code and both cores include it.

After **Flash & Run Multi-core (Jlink)**, a J-Link GDB server for ``CM55_HE`` is
left running in the background and serves the combined output over TCP on port
``19021``. A TCP terminal such as the VS Code Serial Monitor (TCP mode,
``localhost``, port ``19021``) shows it, and it can be captured from the
command line, for example ``nc localhost 19021 > kws.log``. The server keeps
the output until the first client connects, so the monitor can be opened after
flashing. Only one client can be connected at a time. Running the task again
stops that server, and any that another Alif example left on port ``19021`` or
``19022``, before configuring the SE tools and flashing, so that a leftover
server cannot read the new output first or keep a port that the new server or
a debug session needs.

Debugging
=========

**CFS: Multi-core Debug with JLink (CM55_HE + CM55_HP)**, in the ``CM55_HP``
project, stops the same servers, flashes both cores and then starts a debug
session for each one. J-Link serves RTT only to the first program that
connects to the probe, so the ``CM55_HE`` session starts first and serves the
combined output on port ``19021``, the same port as after
**Flash & Run Multi-core (Jlink)**. The ``CM55_HP`` session starts second and
uses port ``19022``, which carries no output.

Both cores stop at ``main``. Continue both to see the output. ``CM55_HP``'s
output appears only after ``CM55_HE`` finishes its own test and reaches
``hp_log_print()``.

The Alif Ensemble SoC does not select ``HAS_SEGGER_RTT`` in Zephyr, so each
project's ``Kconfig`` selects it to make ``CONFIG_USE_SEGGER_RTT`` available.

