/**
 * Copyright (c) 2024-2026 Analog Devices, Inc.
 *
 * Licensed under the Apache License, Version 2.0 (the "License");
 * you may not use this file except in compliance with the License.
 *
 * Unless required by applicable law or agreed to in writing, software
 * distributed under the License is distributed on an "AS IS" BASIS,
 * WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
 * See the License for the specific language governing permissions and
 * limitations under the License.
 *
 */

if (it.cfsconfig.Package.toUpperCase() === "TQFN24") {

peripheralData = [
    { zephyr: "flc0", datamodel: "FLC", enable: "ENABLE"},
    { zephyr: "rtc_counter", datamodel: "RTC"},
    { zephyr: "uart0", datamodel: "UART0", enable: "UART0_ENABLE",
      pins: [
          { signal: "RTS", pin: "18", name: "uart0_rts_p0_7"},
          { signal: "CTS", pin: "19", name: "uart0_cts_p0_6"},
          { signal: "RX", pin: "20", name: "uart0_rx_p0_5"},
          { signal: "TX", pin: "21", name: "uart0_tx_p0_4"}
      ],
      config: [
          { name: "current-speed", type: "int", control: "BAUD", cfg_default: "115200"},
          { name: "hw-flow-control", type: "boolean", control: "HW_FLOW_CTRL", cfg_default: "DISABLED",
            value: x => x !== "DISABLED"},
          { name: "parity", type: "string", control: "PARITY", cfg_default: "DISABLED",
            value: x => (x === "DISABLED" ? "none" : x.toLowerCase()) },
          { name: "stop-bits", type: "string", control: "STOP_BITS", cfg_default: "1",
            value: x => (x === "1" ? "1" : (getAssignedPeripheral("UART0").Config?.CHAR_SIZE === "5" ? "1_5" : "2"))},
          { name: "data-bits", type: "int", control: "CHAR_SIZE", cfg_default: "5"}
      ]},
    { zephyr: "uart1", datamodel: "UART1", enable: "UART1_ENABLE",
      pins: [
          { signal: "RX", pin: "1", name: "uart1_rx_p0_1"},
          { signal: "RX", pin: "16", name: "uart1_rx_p0_11"},
          { signal: "TX", pin: "17", name: "uart1_tx_p0_10"},
          { signal: "RX", pin: "18", name: "uart1_rx_p0_7"},
          { signal: "TX", pin: "19", name: "uart1_tx_p0_6"},
          { signal: "TX", pin: "2", name: "uart1_tx_p0_0"},
          { signal: "RTS", pin: "4", name: "uart1_rts_p0_13"},
          { signal: "CTS", pin: "5", name: "uart1_cts_p0_12"}
      ],
      config: [
          { name: "current-speed", type: "int", control: "BAUD", cfg_default: "115200"},
          { name: "hw-flow-control", type: "boolean", control: "HW_FLOW_CTRL", cfg_default: "DISABLED",
            value: x => x !== "DISABLED"},
          { name: "parity", type: "string", control: "PARITY", cfg_default: "DISABLED",
            value: x => (x === "DISABLED" ? "none" : x.toLowerCase()) },
          { name: "stop-bits", type: "string", control: "STOP_BITS", cfg_default: "1",
            value: x => (x === "1" ? "1" : (getAssignedPeripheral("UART1").Config?.CHAR_SIZE === "5" ? "1_5" : "2"))},
          { name: "data-bits", type: "int", control: "CHAR_SIZE", cfg_default: "5"}
      ]}
];

} else if (it.cfsconfig.Package.toUpperCase() === "TQFN20") {

peripheralData = [
    { zephyr: "flc0", datamodel: "FLC", enable: "ENABLE"},
    { zephyr: "rtc_counter", datamodel: "RTC"},
    { zephyr: "uart0", datamodel: "UART0", enable: "UART0_ENABLE",
      pins: [
          { signal: "RTS", pin: "15", name: "uart0_rts_p0_7"},
          { signal: "CTS", pin: "16", name: "uart0_cts_p0_6"},
          { signal: "RX", pin: "17", name: "uart0_rx_p0_5"},
          { signal: "TX", pin: "18", name: "uart0_tx_p0_4"}
      ],
      config: [
          { name: "current-speed", type: "int", control: "BAUD", cfg_default: "115200"},
          { name: "hw-flow-control", type: "boolean", control: "HW_FLOW_CTRL", cfg_default: "DISABLED",
            value: x => x !== "DISABLED"},
          { name: "parity", type: "string", control: "PARITY", cfg_default: "DISABLED",
            value: x => (x === "DISABLED" ? "none" : x.toLowerCase()) },
          { name: "stop-bits", type: "string", control: "STOP_BITS", cfg_default: "1",
            value: x => (x === "1" ? "1" : (getAssignedPeripheral("UART0").Config?.CHAR_SIZE === "5" ? "1_5" : "2"))},
          { name: "data-bits", type: "int", control: "CHAR_SIZE", cfg_default: "5"}
      ]},
    { zephyr: "uart1", datamodel: "UART1", enable: "UART1_ENABLE",
      pins: [
          { signal: "RX", pin: "1", name: "uart1_rx_p0_1"},
          { signal: "RX", pin: "13", name: "uart1_rx_p0_11"},
          { signal: "TX", pin: "14", name: "uart1_tx_p0_10"},
          { signal: "RX", pin: "15", name: "uart1_rx_p0_7"},
          { signal: "TX", pin: "16", name: "uart1_tx_p0_6"},
          { signal: "TX", pin: "2", name: "uart1_tx_p0_0"},
          { signal: "RTS", pin: "3", name: "uart1_rts_p0_13"},
          { signal: "CTS", pin: "4", name: "uart1_cts_p0_12"}
      ],
      config: [
          { name: "current-speed", type: "int", control: "BAUD", cfg_default: "115200"},
          { name: "hw-flow-control", type: "boolean", control: "HW_FLOW_CTRL", cfg_default: "DISABLED",
            value: x => x !== "DISABLED"},
          { name: "parity", type: "string", control: "PARITY", cfg_default: "DISABLED",
            value: x => (x === "DISABLED" ? "none" : x.toLowerCase()) },
          { name: "stop-bits", type: "string", control: "STOP_BITS", cfg_default: "1",
            value: x => (x === "1" ? "1" : (getAssignedPeripheral("UART1").Config?.CHAR_SIZE === "5" ? "1_5" : "2"))},
          { name: "data-bits", type: "int", control: "CHAR_SIZE", cfg_default: "5"}
      ]}
];

} else if (it.cfsconfig.Package.toUpperCase() === "WLP") {

peripheralData = [
    { zephyr: "flc0", datamodel: "FLC", enable: "ENABLE"},
    { zephyr: "rtc_counter", datamodel: "RTC"},
    { zephyr: "uart0", datamodel: "UART0", enable: "UART0_ENABLE",
      pins: [
          { signal: "CTS", pin: "C3", name: "uart0_cts_p0_6"},
          { signal: "RTS", pin: "C4", name: "uart0_rts_p0_7"},
          { signal: "TX", pin: "D3", name: "uart0_tx_p0_4"},
          { signal: "RX", pin: "D4", name: "uart0_rx_p0_5"}
      ],
      config: [
          { name: "current-speed", type: "int", control: "BAUD", cfg_default: "115200"},
          { name: "hw-flow-control", type: "boolean", control: "HW_FLOW_CTRL", cfg_default: "DISABLED",
            value: x => x !== "DISABLED"},
          { name: "parity", type: "string", control: "PARITY", cfg_default: "DISABLED",
            value: x => (x === "DISABLED" ? "none" : x.toLowerCase()) },
          { name: "stop-bits", type: "string", control: "STOP_BITS", cfg_default: "1",
            value: x => (x === "1" ? "1" : (getAssignedPeripheral("UART0").Config?.CHAR_SIZE === "5" ? "1_5" : "2"))},
          { name: "data-bits", type: "int", control: "CHAR_SIZE", cfg_default: "5"}
      ]},
    { zephyr: "uart1", datamodel: "UART1", enable: "UART1_ENABLE",
      pins: [
          { signal: "TX", pin: "C1", name: "uart1_tx_p0_0"},
          { signal: "RX", pin: "C2", name: "uart1_rx_p0_1"},
          { signal: "TX", pin: "C3", name: "uart1_tx_p0_6"},
          { signal: "RX", pin: "C4", name: "uart1_rx_p0_7"}
      ],
      config: [
          { name: "current-speed", type: "int", control: "BAUD", cfg_default: "115200"},
          { name: "parity", type: "string", control: "PARITY", cfg_default: "DISABLED",
            value: x => (x === "DISABLED" ? "none" : x.toLowerCase()) },
          { name: "stop-bits", type: "string", control: "STOP_BITS", cfg_default: "1",
            value: x => (x === "1" ? "1" : (getAssignedPeripheral("UART1").Config?.CHAR_SIZE === "5" ? "1_5" : "2"))},
          { name: "data-bits", type: "int", control: "CHAR_SIZE", cfg_default: "5"}
      ]}
];

}

// Manually added entries: sub-feature and clock-specific warnings.
const manuallyAddedUnsupportedList = [
    {clocknode: "ERTCO Mux", diag: "Bypass of the ERTCO is not currently supported in devicetree.", ctrl: "MUX", value: "ERTCO_CLK"},
    {datamodel: "RTC", clocknode: "32KCAL", diag: "Enabling 32KCAL from the RTC is not currently supported in devicetree.", ctrl: "32KCAL", value: "1HZ"},
    {datamodel: "RTC", clocknode: "32KCAL", diag: "Enabling 32KCAL from the RTC is not currently supported in devicetree.", ctrl: "32KCAL", value: "512HZ"},
    {datamodel: "RTC", clocknode: "32KCAL", diag: "Enabling 32KCAL from the RTC is not currently supported in devicetree.", ctrl: "32KCAL", value: "4KHZ"},
    {datamodel: "RTC", clocknode: "32KCAL", diag: "Enabling 32KCAL from the RTC is not currently supported in devicetree.", ctrl: "32KCAL", value: "32KHZ"},
];

// Auto-generated: peripherals not in peripheralData + version-filtered peripherals.
const { supported, unsupported } = buildUnsupportedZephyrEntries(peripheralData, manuallyAddedUnsupportedList);

// Update peripheralData and unsupported_in_dts
unsupported_in_dts = unsupported;
peripheralData = supported;

function mapClockName(clock) {
    if (clock === "HFIO") {
        return "ipo";
    } else if (clock === "PCLK") {
        return undefined;
    } else if (clock === "SYS_CLK") {
        return undefined;
    }
    return clock.toLowerCase();
}

function getClocksUsed() {
    let clocksUsed = new Set();
    for (const peri of supported) {
        if (peri.clock_mux && isPeripheralClockSetTo(peri.datamodel, peri.enable, "TRUE")) {
            const clockName = mapClockName(getPeripheralClockSetting(peri.datamodel, peri.clock_mux, peri.clock_default));
            if (clockName) {
                clocksUsed.add(clockName);
            }
        }
    }
    clocksUsed.add(mapClockName(getClockSetting("SYS_OSC Mux", "MUX", "IPO")));
    return Array.from(clocksUsed).sort();
}
