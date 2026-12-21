.. zephyr:code-sample:: tflm_prof_alif
   :name: tflm_prof_alif

   Profile TensorFlow Lite model inference on the Alif M55 HE/HP core and its
   dedicated Ethos-U55 NPU.

Overview
********

The example runs sample inferences on a model and reports how long each one
takes. The number of inferences is determined by the size of the dataset where:
num inferences = dataset size / input size. If no dataset is provided, ten
inferences are run on random input data. The output is not checked.

The console output is sent over SEGGER RTT; see `Console Output`_.

Building and Running
********************

Set **SW4** to **SE** so the SE tools can communicate with the board. It can
stay in this position, because the console output does not use a UART.

Run the **flash & run (JLink)** task to build and flash the application. The
inferences run after flashing and their results are printed to the console.

Console Output
**************

The console output is sent over SEGGER RTT (``CONFIG_USE_SEGGER_RTT`` and
``CONFIG_RTT_CONSOLE``) instead of a UART, so no UART is needed and **SW4** can
stay in the SE position.

After **flash & run (JLink)**, a J-Link GDB server for the core is left running
in the background and serves the output over TCP on port ``19021``. A TCP
terminal such as the VS Code Serial Monitor (TCP mode, ``localhost``, port
``19021``) shows it, and it can be captured from the command line, for example
``nc localhost 19021 > prof.log``. The server keeps the output until the first
client connects, so the monitor can be opened after flashing. Only one client
can be connected at a time. Running the task again stops that server, whichever
core it was started for, before configuring the SE tools and flashing, so that a
leftover server cannot read the new output first or keep port ``19021``.

The Alif Ensemble SoC does not select ``HAS_SEGGER_RTT`` in Zephyr, so the
project's ``Kconfig`` selects it to make ``CONFIG_USE_SEGGER_RTT`` available.

Sample Output
*************

.. code-block:: console

  TFLM arena usage:
  - Used=22720 bytes
  - Total=27740 bytes
  - Free=5020 bytes

  Inference 1: 90290 cycles, 564312 ns
  Inference 2: 85870 cycles, 536687 ns
  Inference 3: 85406 cycles, 533787 ns
  Inference 4: 85478 cycles, 534237 ns
  Inference 5: 85432 cycles, 533950 ns
  Inference 6: 85491 cycles, 534318 ns
  Inference 7: 85461 cycles, 534131 ns
  Inference 8: 85382 cycles, 533637 ns
  Inference 9: 85465 cycles, 534156 ns
  Inference 10: 85352 cycles, 533450 ns
  Inferences: 10
  Average cycles: 85962
  Average time (ns): 537262
