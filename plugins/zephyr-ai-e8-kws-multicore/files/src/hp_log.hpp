/*
 * Copyright (c) 2026 Analog Devices, Inc.
 * SPDX-License-Identifier: Apache-2.0
 *
 * CM55-HP writes its printk output to a log in SRAM1, and CM55-HE prints it,
 * so both cores' messages appear on HE's single RTT connection. SRAM1 is
 * unused by both images, has the same address on both cores, and is cached,
 * so the writer cleans and the reader invalidates what it touches.
 */

#pragma once

#include <zephyr/cache.h>
#include <zephyr/kernel.h>
#include <zephyr/sys/printk.h>
extern "C" {
#include <zephyr/sys/printk-hooks.h> /* has no C++ guards of its own */
}

struct hp_log {
	volatile uint32_t wr; /* bytes written since HP booted */
	uint32_t pad[7];      /* keep data[] off wr's cache line */
	char data[16 * 1024];
};

#define HP_LOG ((struct hp_log *)0x027F0000) /* last 64 KB of SRAM1 */

/* CM55-HP: printk hook that appends to the log. */
static inline int hp_log_putc(int c)
{
	struct hp_log *log = HP_LOG;
	uint32_t wr = log->wr;

	if (wr < sizeof(log->data)) {
		log->data[wr] = (char)c;
		sys_cache_data_flush_range(&log->data[wr], 1);
		log->wr = wr + 1;
		sys_cache_data_flush_range((void *)&log->wr, sizeof(log->wr));
	}
	return c;
}

/* CM55-HP: clear the log and send printk to it. Run from SYS_INIT. */
static inline int hp_log_install(void)
{
	HP_LOG->wr = 0;
	sys_cache_data_flush_range((void *)&HP_LOG->wr, sizeof(HP_LOG->wr));
	__printk_hook_install(hp_log_putc);
	return 0;
}

/* CM55-HE: print HP's log, then keep printing anything new. Never returns. */
static inline void hp_log_print(void)
{
	struct hp_log *log = HP_LOG;
	uint32_t rd = 0;

	printk("\n===== CM55-HP =====\n");
	for (;;) {
		sys_cache_data_invd_range((void *)&log->wr, sizeof(log->wr));
		uint32_t wr = log->wr;
    if (wr > sizeof(log->data)) {
 			k_msleep(20);
 			continue;
 		}

		if (wr < rd) {
			rd = 0; /* HP rebooted and cleared the log */
		}
		if (wr > rd) {
			sys_cache_data_invd_range(&log->data[rd], wr - rd);
			printk("%.*s", (int)(wr - rd), &log->data[rd]);
			rd = wr;
		}
		k_msleep(20);
	}
}
