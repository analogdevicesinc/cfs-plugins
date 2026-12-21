/*
 * Copyright (C) Alif Semiconductor - All Rights Reserved.
 * Use, distribution and modification of this code is permitted under the
 * terms stated in the Alif Semiconductor Software License Agreement
 *
 * A copy of the Alif Semiconductor Software License Agreement is included
 * with this workspace at
 * CM55_HP/Alif-Semiconductor-Software-License-Agreement.txt.
 * If not, please write to contact@alifsemi.com, or visit:
 * https://alifsemi.com/license
 *
 * Portions Copyright (c) 2026 Analog Devices, Inc.
 * SPDX-License-Identifier: Apache-2.0
 */

#include <zephyr/kernel.h>
#include <zephyr/sys/printk.h>
#include <zephyr/drivers/ipm.h>

#define ITERATIONS 10
/* CM55-HE reports 2 receives and 2 sends per round */
#define HE_REPORTS (ITERATIONS * 4U)
#define HE_REPORT_TIMEOUT_MS 1000

static const struct device *mhu0_r;
static const struct device *mhu0_s;
static const struct device *mhu1_r;

static volatile bool msg_sent;
static volatile bool msg_received;
static volatile uint32_t he_reports;
static uint32_t tx_msg;

static void recv_cb(const struct device *dev, void *user_data,
		     uint32_t id, volatile void *data)
{
	ARG_UNUSED(dev);
	ARG_UNUSED(user_data);

	printk("CM55-HP: MSG rcvd on Ch:%d = 0x%x\n", id, *((uint32_t *)data));

	/* CM55-HE replies on Ch:0 then Ch:1 each round; the round is in once Ch:1 arrives */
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

	printk("CM55-HP: MSG sent on Ch:%d = 0x%x\n", id, tx_msg);
	msg_sent = true;
}

/* CM55-HE reports its MHU0 events over MHU1 (see report() in CM55-HE's main.c) */
static void he_report_cb(const struct device *dev, void *user_data,
			 uint32_t id, volatile void *data)
{
	ARG_UNUSED(dev);
	ARG_UNUSED(user_data);

	printk("CM55-HE: MSG %s on Ch:%d = 0x%x\n", (id & 1) ? "sent" : "rcvd", id / 2,
	       *((uint32_t *)data));
	he_reports++;
}

static void send(void)
{
	int size = 4;

	msg_sent = false;
	tx_msg = 0x12345678;
	ipm_send(mhu0_s, 0, 0, &tx_msg, size);
	while (!msg_sent) {
	}

	msg_sent = false;
	tx_msg = 0xA5A5FAFA;
	ipm_send(mhu0_s, 0, 1, &tx_msg, size);
	while (!msg_sent) {
	}
}

int main(void)
{
	int i = 0;

	/* These aliases are defined in the CM55-HP board devicetree. */
	mhu0_r = DEVICE_DT_GET(DT_ALIAS(rtsshemhu0r));
	mhu0_s = DEVICE_DT_GET(DT_ALIAS(rtsshemhu0s));
	mhu1_r = DEVICE_DT_GET(DT_ALIAS(rtsshemhu1r));
	if (!device_is_ready(mhu0_r) || !device_is_ready(mhu0_s) || !device_is_ready(mhu1_r)) {
		printk("MHU devices not ready\n");
		return -1;
	}

	printk("CM55-HE <-> CM55-HP MHU0 example on %s\n", CONFIG_BOARD);

	/* Print CM55-HE's events as they arrive on MHU1 */
	ipm_register_callback(mhu1_r, he_report_cb, NULL);
	ipm_set_enabled(mhu1_r, true);

	ipm_register_callback(mhu0_r, recv_cb, NULL);
	ipm_register_callback(mhu0_s, send_cb, NULL);

	/* Enable Rx MHU interrupt */
	ipm_set_enabled(mhu0_r, true);

	/* Give CM55-HE time to finish enabling its receiver before we start. */
	k_sleep(K_MSEC(500));

	/* CM55-HP is the initiator: send first, then wait for CM55-HE's reply. */
	while (i < ITERATIONS) {
		send();
		while (!msg_received) {
		}
		msg_received = false;
		++i;
	}

	/* Disable Rx MHU interrupt */
	ipm_set_enabled(mhu0_r, false);

	int64_t deadline = k_uptime_get() + HE_REPORT_TIMEOUT_MS;

	while (he_reports < HE_REPORTS && k_uptime_get() < deadline) {
		k_sleep(K_MSEC(1));
	}

	if (he_reports < HE_REPORTS) {
		printk("Missing CM55-HE reports: got %u of %u\n", (unsigned int)he_reports,
		       HE_REPORTS);
		return -1;
	}

	printk("Test completed successfully!\n");

	return 0;
}
