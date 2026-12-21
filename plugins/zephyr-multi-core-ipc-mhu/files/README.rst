.. zephyr:code-sample:: ipc-mhuv2-alif
   :name: MHUv2 Inter-Processor Messaging (CM55-HE / CM55-HP)
   :relevant-api: ipm_interface

   Exchange messages between the Cortex-M55 HE and HP cores using the Arm MHUv2.

Overview
********

This sample demonstrates inter-processor communication between the two
Cortex-M55 cores (HE and HP) on the Alif Ensemble E8 using Zephyr's
:ref:`IPM API <ipm_api>` over the Arm Message Handling Unit v2 (MHUv2).
MHUv2 is a dedicated hardware mailbox/doorbell peripheral with separate
sender and receiver register channels per core pair -- it is not shared
memory. Writing a 32-bit value to a sender channel raises a doorbell
interrupt on the paired receiver channel, and the received value is
latched directly into the receiving core's registered callback.

The workspace contains two applications:

- ``CM55_HE`` runs on the Cortex-M55 HE core. It acts as the responder: it
  waits for a message from CM55-HP on MHU0 and then replies.
- ``CM55_HP`` runs on the Cortex-M55 HP core. It acts as the initiator: it
  sends a message to CM55-HE on MHU0 and waits for the reply.

Each side exchanges two values per iteration, one on MHU0 channel 0 and one
on channel 1, for 10 iterations, printing every message sent and received
over the console.

Requirements
************

Your board must have MHUv2 sender and receiver channels configured in the
devicetree for both cores (already the case for the Alif E8 DevKit), and
both the ``CM55_HE`` and ``CM55_HP`` firmware images must be flashed for the
exchange to complete -- flashing only one side will leave it waiting forever
for its peer.

Building and Running
*********************

Run the **Flash & Run Multi-core (Jlink)** task from the ``CM55_HP`` project
directly in the CodeFusion Studio (CFS) tool. It builds both ``CM55_HE``
and ``CM55_HP`` and flashes both cores in one step -- flashing either core
on its own would leave the other core's firmware untouched or overwrite it
with a placeholder stub, so there is no separate per-core flash task.

After flashing both cores, ``CM55_HP`` logs the values both cores send and
receive over RTT (see below).

Console Output
**************

``CM55_HP`` logs the output from both cores over SEGGER RTT
(``CONFIG_USE_SEGGER_RTT`` and ``CONFIG_RTT_CONSOLE``), prefixed ``CM55-HP:``
and ``CM55-HE:``. ``CM55_HE`` does not print anything itself: it reports each
message it sends or receives to ``CM55_HP`` over MHU1 (the example's own
messages use MHU0), and ``CM55_HP`` prints the ``CM55-HE:`` line for it. The
MHU1 channel number says which event happened and the payload is the message
value. ``CM55_HE`` waits for ``CM55_HP`` to take each report before sending the
next, so none are lost.

RTT is read through the J-Link debug probe, so no UART is needed and **SW4**
can stay in the SE position. After flashing, open the SEGGER J-Link RTT
Viewer, connect over USB/SWD to device ``AE822FA0E5597_HP``
(``AE402FA0E5597_HP`` for an E4 workspace) and set the RTT control block
address to ``0x20000000`` (the ``_SEGGER_RTT`` symbol, at the start of DTCM). The 4 KB RTT buffer holds the whole run, so the log can be read
after the example has finished.

After **Flash & Run Multi-core (Jlink)**, a J-Link GDB server is left running
in the background and serves the same output on TCP port ``19021``, so a TCP
terminal such as the VS Code Serial Monitor (TCP mode, ``localhost``, port
``19021``) shows it live. Only one client can be connected at a time. Running
the task again stops that server, and any that another Alif example left on
port ``19021`` or ``19022``, before configuring the SE tools and flashing, so
that a leftover server cannot read the new output first or keep a port that
the new server or a debug session needs.

**CFS: Multi-core Debug with JLink (CM55_HE + CM55_HP)** stops the same servers
before flashing. During debugging, the ``CM55_HP`` debug session serves the
output on port ``19021`` instead. That session starts first, which matters
because J-Link serves RTT only to the first program that connects to the
probe. Both cores stop at ``main``. Continue both to see the output.

The Alif Ensemble SoC does not select ``HAS_SEGGER_RTT`` in Zephyr, so each
project's ``Kconfig`` selects it to make ``CONFIG_USE_SEGGER_RTT`` available.

Attribution
***********

The ``CM55_HE`` and ``CM55_HP`` application sources are adapted from Alif
Semiconductor's `sdk-alif ipm_arm_mhuv2 sample
<https://github.com/alifsemi/sdk-alif/tree/main/samples/drivers/ipm/ipm_arm_mhuv2>`_,
used under the Alif Semiconductor Software License Agreement, a copy of
which is included at ``CM55_HE/Alif-Semiconductor-Software-License-Agreement.txt``
in this workspace.

