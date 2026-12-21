.. zephyr:code-sample:: tflm_kws
   :name: tflm_kws

   Run a keyword spotting (KWS) TensorFlow Lite model on the Ethos-U55 NPU.

Overview
********

This sample runs the MLPerf Tiny keyword spotting reference model (DS-CNN,
int8) over eleven pre-computed audio feature frames. The ``go`` frame is omitted
because the reference model misclassifies it. For each frame it prints the
keyword with the highest score and
the model's confidence in it, followed by a performance summary.

The model recognizes ten words (``down``, ``go``, ``left``, ``no``, ``off``,
``on``, ``right``, ``stop``, ``up``, ``yes``) plus ``silence`` and
``unknown``.

Requirements
************

The ``tflite-micro`` module is in the optional group of the Alif Zephyr
manifest, so it is not available by default. Enable it once in the
``zephyr_alif`` package before the first build:

.. code-block:: console

   cd "$(cfs pkg path zephyr_alif)"
   west config manifest.project-filter -- "+tflite-micro"
   west update

Building and Running
********************

Run the **flash & run (JLink)** task from the ``CM55_HE`` project in
CodeFusion Studio (CFS). It builds the application, selects the SE-UART port,
and flashes the board. Starting the debug configuration does the same.

Console output
==============

The console is sent over SEGGER RTT (``CONFIG_USE_SEGGER_RTT`` and
``CONFIG_RTT_CONSOLE``) instead of a UART, so it is read through the J-Link
debug probe and no serial connection or SW4 switch change is needed.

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

Sample Output
*************

.. code-block:: console

   CM55-HE using NPU-HE: Starting test
   Detected keyword: down (99% confidence)
   Detected keyword: left (99% confidence)
   Detected keyword: no (90% confidence)
   Detected keyword: off (97% confidence)
   Detected keyword: on (99% confidence)
   Detected keyword: right (99% confidence)
   Detected keyword: stop (99% confidence)
   Detected keyword: up (91% confidence)
   Detected keyword: yes (99% confidence)
   Detected keyword: silence (96% confidence)
   Detected keyword: unknown (99% confidence)
   Summary for CM55-HE using NPU-HE:
   Iterations: 11
   Cycles:
           Avg:...
           Min:...
           Max:...
   Average time (ns): ...
   Arena used (bytes): ...
   Test completed successfully!
