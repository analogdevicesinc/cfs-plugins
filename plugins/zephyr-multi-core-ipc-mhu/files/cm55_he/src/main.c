/*
 * Copyright (C) Alif Semiconductor - All Rights Reserved.
 * Use, distribution and modification of this code is permitted under the
 * terms stated in the Alif Semiconductor Software License Agreement
 *
 * A copy of the Alif Semiconductor Software License Agreement is included
 * with this workspace at
 * CM55_HE/Alif-Semiconductor-Software-License-Agreement.txt.
 * If not, please write to contact@alifsemi.com, or visit:
 * https://alifsemi.com/license
 *
 * Portions Copyright (c) 2026 Analog Devices, Inc.
 * SPDX-License-Identifier: Apache-2.0
 */

#include <zephyr/kernel.h>
#include <zephyr/drivers/ipm.h>

#define ITERATIONS 10

static const struct device *mhu0_r;
static const struct device *mhu0_s;
static const struct device *mhu1_s;

static volatile bool msg_sent;
static volatile bool msg_received;
static volatile bool report_sent;
static uint32_t rx_msg[2];
static uint32_t tx_msg;

/*
 * CM55-HE has no console of its own: it reports each MHU0 event to CM55-HP
 * over MHU1, and CM55-HP prints it. The MHU1 channel says what happened
 * (MHU0 channel * 2, +1 if sent) and the payload is the message value.
 * Called from main(), not the MHU callbacks, since it waits for CM55-HP.
 */
static void report(uint32_t mhu0_ch, bool sent, uint32_t value)
{
	report_sent = false;
	ipm_send(mhu1_s, 0, mhu0_ch * 2 + sent, &value, sizeof(value));
	while (!report_sent) {
	}
}

/* Fires once CM55-HP has cleared the MHU1 channel, i.e. taken the report */
static void report_sent_cb(const struct device *dev, void *user_data,
			   uint32_t id, volatile void *data)
{
	ARG_UNUSED(dev);
	ARG_UNUSED(user_data);
	ARG_UNUSED(id);
	ARG_UNUSED(data);

	report_sent = true;
}

static void recv_cb(const struct device *dev, void *user_data,
		     uint32_t id, volatile void *data)
{
	ARG_UNUSED(dev);
	ARG_UNUSED(user_data);

	if (id < ARRAY_SIZE(rx_msg)) {
		rx_msg[id] = *((uint32_t *)data);
	}

	/* CM55-HP sends Ch:0 then Ch:1 each round; the round is in once Ch:1 arrives */
	if (id == 1) {
		msg_received = true;
	}
}

static void send_cb(const struct device *dev, void *user_data,
		     uint32_t id, volatile void *data)
{
	ARG_UNUSED(dev);
	ARG_UNUSED(user_data);
	ARG_UNUSED(data);

	msg_sent = true;
}

static void send(void)
{
	int size = 4;

	msg_sent = false;
	tx_msg = 0xADDEDACE;
	ipm_send(mhu0_s, 0, 0, &tx_msg, size);
	while (!msg_sent) {
	}
	report(0, true, tx_msg);

	msg_sent = false;
	tx_msg = 0xBEADBEAD;
	ipm_send(mhu0_s, 0, 1, &tx_msg, size);
	while (!msg_sent) {
	}
	report(1, true, tx_msg);
}

int main(void)
{
	int i = 0;

	/* These node labels come from the SoC-level devicetree shared by both cores. */
	mhu0_r = DEVICE_DT_GET(DT_NODELABEL(rtsshp_rtsshe_mhu0_r));
	mhu0_s = DEVICE_DT_GET(DT_NODELABEL(rtsshe_rtsshp_mhu0_s));
	mhu1_s = DEVICE_DT_GET(DT_NODELABEL(rtsshe_rtsshp_mhu1_s));
	if (!device_is_ready(mhu0_r) || !device_is_ready(mhu0_s) || !device_is_ready(mhu1_s)) {
		return -1;
	}

	ipm_register_callback(mhu1_s, report_sent_cb, NULL);
	ipm_register_callback(mhu0_r, recv_cb, NULL);
	ipm_register_callback(mhu0_s, send_cb, NULL);

	/* Enable Rx MHU interrupt */
	ipm_set_enabled(mhu0_r, true);

	/* CM55-HE is the responder: wait for CM55-HP to initiate each exchange. */
	while (i < ITERATIONS) {
		while (!msg_received) {
		}
		msg_received = false;
		report(0, false, rx_msg[0]);
		report(1, false, rx_msg[1]);
		send();
		++i;
	}

	/* Disable Rx MHU interrupt */
	ipm_set_enabled(mhu0_r, false);

	return 0;
}
