/* Copyright (C) 2026 Alif Semiconductor - All Rights Reserved.
 * Use, distribution and modification of this code is permitted under the
 * terms stated in the Alif Semiconductor Software License Agreement
 *
 * You should have received a copy of the Alif Semiconductor Software
 * License Agreement with this file. If not, please write to:
 * contact@alifsemi.com, or visit: https://alifsemi.com/license
 */

#include <zephyr/kernel.h>
#include <zephyr/logging/log.h>
#include "alif_ble.h"
#include "gapm_le_adv.h"
#include "co_buf.h"
#include "llss.h"
#include "prxp_app.h"

LOG_MODULE_REGISTER(prxp, LOG_LEVEL_DBG);

/* Alert level the central asked for in case the link is lost */
static uint8_t ll_level;

static void on_get_level_req(uint8_t conidx, uint16_t token)
{
	co_buf_t *p_buf = NULL;

	/* llss_get_level_cfm() has no error status, so if allocation fails the read is left
	 * unanswered and the central times it out. The pools fall back to the heap, so this only
	 * happens when memory is exhausted.
	 */
	if (prf_buf_alloc(&p_buf, LLS_ALERT_LEVEL_SIZE) != CO_BUF_ERR_NO_ERROR) {
		LOG_ERR("No buffer for Alert Level read");
		return;
	}
	*co_buf_data(p_buf) = ll_level;
	llss_get_level_cfm(conidx, token, p_buf);
	co_buf_release(p_buf);
}

static void on_set_level_req(uint8_t conidx, uint16_t token, co_buf_t *p_buf)
{
	uint8_t level;
	uint16_t status;

	if (co_buf_data_len(p_buf) != LLS_ALERT_LEVEL_SIZE) {
		llss_set_level_cfm(conidx, ATT_ERR_INVALID_ATTRIBUTE_VAL_LEN, token);
		return;
	}

	level = *co_buf_data(p_buf);
	if (level < LLS_ALERT_LEVEL_MAX) {
		ll_level = level;
		status = GAP_ERR_NO_ERROR;
		LOG_INF("Set level requested: %d", level);
	} else {
		status = ATT_ERR_VALUE_NOT_ALLOWED;
	}

	llss_set_level_cfm(conidx, status, token);
}

static const llss_cbs_t llss_cb = {
	.cb_get_level_req = on_get_level_req,
	.cb_set_level_req = on_set_level_req,
};

void prxp_server_configure(void)
{
	uint16_t start_hdl = 0;
	uint16_t err;

	alif_ble_mutex_lock(K_FOREVER);
	err = prf_add_profile(TASK_ID_LLSS, 0, 0, NULL, &llss_cb, &start_hdl);
	alif_ble_mutex_unlock();

	if (err) {
		LOG_ERR("Error %u adding profile", err);
	}
}

void prxp_disc_notify(uint16_t reason)
{
	uint8_t level = ll_level;

	ll_level = LLS_ALERT_LEVEL_NONE;

	if (reason == LL_ERR_REMOTE_USER_TERM_CON || level == LLS_ALERT_LEVEL_NONE) {
		return;
	}

	LOG_WRN("Link lost alert with level 0x%02x", level);
	prxp_link_lost_alert(level == LLS_ALERT_LEVEL_HIGH ? 150 : 500);
}
