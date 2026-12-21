.. zephyr:code-sample:: ble-sensor-alert-alif
   :name: BLE Temperature, Link Loss and LED (Alif Balletto B1)
   :relevant-api: bluetooth

   Report the on-board temperature over BLE, blink an LED on link loss, and control an LED from a phone.

Overview
********

This sample runs the Alif BLE host stack as a peripheral. It advertises as
``ALIF_MULTI`` and exposes three services, all backed by real hardware:

* **Environmental Sensing:** the temperature of the on-board BMI323 sensor.
* **Link Loss (Proximity):** the green LED blinks when the connection drops
  with an alert level set.
* **Blinky LED control** (Automation IO): a phone turns the green LED on and
  off.

While advertising, the status LED blinks every 500 ms. It turns off once a
central connects.

Supported Targets
*****************

* alif_b1_dk/ab1c1f4m51820ph0/rtss_he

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

Testing with a phone
********************

Any generic BLE central works. These steps use the BLE Scanner app on a phone.

1. Scan for ``ALIF_MULTI`` and connect.
2. If the phone connected to an earlier version of this sample, it may show
   the old services. Fully close BLE Scanner, or turn Bluetooth off and on,
   before connecting again.

Each service takes the following input:

.. list-table::
   :header-rows: 1

   * - Service
     - Characteristic
     - Input
     - Result
   * - Environmental Sensing
     - Custom Characteristic
     - None (read only)
     - Shows the temperature as text, for example ``24.54 °C``
   * - Automation IO
     - Digital
     - Hex ``00`` or ``01``
     - Turns the green LED off or on
   * - Link Loss
     - Alert Level
     - Hex ``00``, ``01`` or ``02``
     - Sets no, mild or high alert if the connection drops

Environmental Sensing
=====================

1. Open **Environmental Sensing**, then **Custom Characteristic**.
2. Read it, or enable notifications to get a new value once a second while
   connected. The value is UTF-8 text such as ``24.54 °C``. If the app shows
   hex, switch the value format to UTF-8 or text.
3. It is the BMI323's own temperature, so expect it to read a little above the
   room.

If the sensor cannot be read, the value is ``Unknown``. The characteristic has
a custom 128-bit UUID (``4c5ba98d-ddd4-416e-b69c-c96ca21946bd``), because
Bluetooth defines no standard text temperature, and a User Description,
``Temperature (text)``.

Blinky LED
==========

Blinky uses the standard Automation IO service (``0x1815``) with one Digital
characteristic (``0x2A56``) for the green LED, so phone apps show both by name.

.. list-table::
   :header-rows: 1

   * - Hex
     - Result
   * - ``00``
     - Green LED off
   * - ``01``
     - Green LED on

Write the value as hex to the Digital characteristic. Reading it returns the
current state. Digital values use 2 bits per output and the LED is bits 0-1,
so only those bits are used. Tri-state (``02``) and output-state (``03``) are
rejected.

Text also works for a single character: ``1`` sends ``0x31`` and turns the LED
on, and ``0`` sends ``0x30`` and turns it off. Longer text such as ``on`` is
rejected.

The characteristic also has a Number of Digitals descriptor set to 1 and a
User Description, ``LED (00 = off, 01 = on)``.

Link Loss alert
===============

Write one of these values as hex to the Link Loss **Alert Level**
characteristic. Text does not work, because ``1`` is sent as ``0x31``, which
is rejected.

.. list-table::
   :header-rows: 1

   * - Hex
     - Level
     - When the connection drops
   * - ``00``
     - No alert (default)
     - Nothing happens
   * - ``01``
     - Mild
     - The green LED blinks every 500 ms
   * - ``02``
     - High
     - The green LED blinks every 150 ms

To test it:

1. Connect, then write ``01`` or ``02`` to Alert Level.
2. Make the connection drop without disconnecting from the app, for example by walking out of range.
3. The green LED blinks until a central connects again.

A disconnect from the app does not raise the alert. After an alert, the level
returns to ``00``, so set it again after reconnecting.

Limitations
***********

* The temperature needs the BMI323 on I3C0, which is on the B1 DK. If the
  sensor is not found, an error is logged and the value reads as unknown.
* The temperature is the sensor's own die temperature, not a calibrated room
  temperature.
* Proximity includes the Link Loss service only.
* The Blinky LED and the Link Loss alert share the same LED.

Attribution
***********

The application source is adapted from Alif Semiconductor's `sdk-alif
le_multiprofile sample
<https://github.com/alifsemi/sdk-alif/tree/main/samples/bluetooth/le_multiprofile>`_.
The changes are that the simulated profiles (heart rate, blood pressure,
glucose, continuous glucose monitoring, cycling and running speed and cadence,
and battery) were removed, the Health Thermometer was replaced by an
Environmental Sensing service that reports the on-board BMI323 temperature as
text, the Blinky service uses the standard Automation IO service, and a Link
Loss alert blinks the LED. It is used under the Alif Semiconductor Software
License Agreement, a copy of which is included at
``Alif-Semiconductor-Software-License-Agreement.txt`` in this project.
