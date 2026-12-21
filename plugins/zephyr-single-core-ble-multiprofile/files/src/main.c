/* Copyright (C) 2026 Alif Semiconductor - All Rights Reserved.
 * Use, distribution and modification of this code is permitted under the
 * terms stated in the Alif Semiconductor Software License Agreement
 *
 * You should have received a copy of the Alif Semiconductor Software
 * License Agreement with this file. If not, please write to:
 * contact@alifsemi.com, or visit: https://alifsemi.com/license
 */

/* BLE peripheral exposing only services backed by real hardware:
 *   - Environmental Sensing: temperature from the on-board BMI323
 *   - Link Loss: blinks LED0 when the link drops with an alert set
 *   - Blinky: the Automation IO service, whose Digital characteristic turns LED0 on and off
 *
 * Adapted from Alif Semiconductor's le_multiprofile sample.
 */

#include <stdlib.h>

#include <zephyr/kernel.h>
#include <zephyr/logging/log.h>
#include <zephyr/drivers/gpio.h>
#include <zephyr/drivers/sensor.h>
#include <zephyr/sys/byteorder.h>

#include "alif_ble.h"
#include "gapm.h"
#include "gap_le.h"
#include "gapc_le.h"
#include "gapm_le_adv.h"
#include "co_buf.h"
#include "address_verification.h"
#include <alif/bluetooth/bt_adv_data.h>
#include <alif/bluetooth/bt_scan_rsp.h>
#include "gapm_api.h"
#include "ble_gpio.h"

#include "prf.h"
#include "prf_utils.h"
#include "gatt_db.h"
#include "gatt_srv.h"

#include "prxp_app.h"

LOG_MODULE_REGISTER(main, LOG_LEVEL_DBG);

/* LED0: Blinky service and Link Loss alert. LED2: blinks while advertising. */
static const struct gpio_dt_spec led0 = GPIO_DT_SPEC_GET(DT_ALIAS(led0), gpios);
static const struct gpio_dt_spec led2 = GPIO_DT_SPEC_GET(DT_ALIAS(led2), gpios);

static void status_led_handler(struct k_work *work);
static K_WORK_DELAYABLE_DEFINE(statusLedWork, status_led_handler);

static void link_loss_work_handler(struct k_work *work);
static K_WORK_DELAYABLE_DEFINE(linkLossWork, link_loss_work_handler);
static uint16_t link_loss_period_ms;

static const struct device *const bmi323 = DEVICE_DT_GET(DT_NODELABEL(bmi323));

static bool connected;
static uint8_t conn_idx;
static uint8_t adv_type;
static uint8_t adv_actv_idx;

#define BLE_MUTEX_TIMEOUT_MS 10000

/* ENVIRONMENTAL SENSING - one custom characteristic holding the temperature as text
 * (e.g. "24.54 °C"), read or notified once a second. Not defined in the SDK headers.
 */
#define ESS_UUID_SVC GATT_UUID_16_LSB(0x181A) /* Environmental Sensing */

/* Custom Temperature Text characteristic 4c5ba98d-ddd4-416e-b69c-c96ca21946bd, LSB first */
#define ESS_UUID_TEMP_TEXT                                                                         \
	{ 0xbd, 0x46, 0x19, 0xa2, 0x6c, 0xc9, 0x9c, 0xb6,                                          \
	  0x6e, 0x41, 0xd4, 0xdd, 0x8d, 0xa9, 0x5b, 0x4c }

/* The reading is kept in hundredths of a degree Celsius */
#define ESS_TEMP_UNKNOWN ((int16_t)0x8000)
#define ESS_METAINFO_TEMP_TEXT_NTF 1

/* Longest text is "-327.68 °C" (the degree sign is 2 bytes in UTF-8) */
#define ESS_TEMP_TEXT_MAX_LEN 12

enum {
	ESS_IDX_SVC,
	ESS_IDX_TEMP_TEXT_DECL,
	ESS_IDX_TEMP_TEXT_VAL,
	ESS_IDX_TEMP_TEXT_CCC,
	ESS_IDX_TEMP_TEXT_USER_DESC,
	ESS_IDX_NB,
};

static const uint8_t ess_svc_uuid[] = {ESS_UUID_SVC & 0xFF, ESS_UUID_SVC >> 8};

/* Shown by phone apps that display characteristic labels */
static const char ess_temp_text_user_desc[] = "Temperature (text)";

static struct {
	uint16_t start_hdl;
	uint8_t user_lid;
	int16_t temp;
	char temp_text[ESS_TEMP_TEXT_MAX_LEN];
	uint16_t temp_text_len;
	uint16_t text_ntf_cfg;
	bool text_ntf_ongoing;
} ess = {
	.temp = ESS_TEMP_UNKNOWN,
	.temp_text = "Unknown",
	.temp_text_len = sizeof("Unknown") - 1,
};

static const gatt_att_desc_t ess_att_db[ESS_IDX_NB] = {
	[ESS_IDX_SVC] = { ATT_128_PRIMARY_SERVICE, ATT_UUID(16) | PROP(RD), 0 },
	[ESS_IDX_TEMP_TEXT_DECL] = { ATT_128_CHARACTERISTIC, ATT_UUID(16) | PROP(RD), 0 },
	[ESS_IDX_TEMP_TEXT_VAL] = { ESS_UUID_TEMP_TEXT, ATT_UUID(128) | PROP(RD) | PROP(N),
				    OPT(NO_OFFSET) | ESS_TEMP_TEXT_MAX_LEN },
	[ESS_IDX_TEMP_TEXT_CCC] = { ATT_128_CLIENT_CHAR_CFG, ATT_UUID(16) | PROP(RD) | PROP(WR),
				    0 },
	[ESS_IDX_TEMP_TEXT_USER_DESC] = { ATT_16_TO_128_ARRAY(GATT_DESC_CHAR_USER_DESCRIPTION),
					  ATT_UUID(16) | PROP(RD),
					  sizeof(ess_temp_text_user_desc) - 1 },
};

/* BLINKY - the standard Automation IO service with one Digital characteristic for LED0,
 * so phone apps show it by name. Not defined in the SDK headers.
 */
#define BLINKY_UUID_SVC GATT_UUID_16_LSB(0x1815)	  /* Automation IO */
#define BLINKY_UUID_CHAR GATT_UUID_16_LSB(0x2A56)	  /* Digital */
#define BLINKY_UUID_NUM_DIGITALS GATT_UUID_16_LSB(0x2909) /* Number of Digitals */

/* Digital values are 2 bits per output; LED0 is bits 0-1 */
#define BLINKY_DIGITAL_MASK 0x03
#define BLINKY_DIGITAL_INACTIVE 0x00
#define BLINKY_DIGITAL_ACTIVE 0x01

enum {
	BLINKY_IDX_SVC,
	BLINKY_IDX_CHAR_DECL,
	BLINKY_IDX_CHAR_VAL,
	BLINKY_IDX_CHAR_NUM_DIGITALS,
	BLINKY_IDX_CHAR_USER_DESC,
	BLINKY_IDX_NB,
};

static const uint8_t blinky_num_digitals = 1;

/* Shown by phone apps that display characteristic labels */
static const char blinky_char_user_desc[] = "LED (00 = off, 01 = on)";

static struct {
	uint16_t start_hdl;
	uint8_t user_lid;
	uint8_t value;
} blinky;

static const gatt_att16_desc_t blinky_att_db[BLINKY_IDX_NB] = {
	[BLINKY_IDX_SVC] = { GATT_DECL_PRIMARY_SERVICE, PROP(RD), 0 },
	[BLINKY_IDX_CHAR_DECL] = { GATT_DECL_CHARACTERISTIC, PROP(RD), 0 },
	[BLINKY_IDX_CHAR_VAL] = { BLINKY_UUID_CHAR, PROP(RD) | PROP(WR),
				  OPT(NO_OFFSET) | sizeof(uint8_t) },
	[BLINKY_IDX_CHAR_NUM_DIGITALS] = { BLINKY_UUID_NUM_DIGITALS, PROP(RD),
					   sizeof(blinky_num_digitals) },
	[BLINKY_IDX_CHAR_USER_DESC] = { GATT_DESC_CHAR_USER_DESCRIPTION, PROP(RD),
					sizeof(blinky_char_user_desc) - 1 },
};

static gapm_config_t gapm_cfg = {
	.role = GAP_ROLE_LE_PERIPHERAL,
	.pairing_mode = GAPM_PAIRING_DISABLE,
	.renew_dur = 1500,
	.sugg_max_tx_octets = GAP_LE_MIN_OCTETS,
	.sugg_max_tx_time = GAP_LE_MIN_TIME,
	.tx_pref_phy = GAP_PHY_ANY,
	.rx_pref_phy = GAP_PHY_ANY,
};

#define DEVICE_NAME CONFIG_BLE_DEVICE_NAME

/* Link Loss alert: blink LED0 until a central reconnects */
static void link_loss_work_handler(struct k_work *work)
{
	ble_gpio_led_toggle(&led0);
	k_work_reschedule(&linkLossWork, K_MSEC(link_loss_period_ms));
}

void prxp_link_lost_alert(uint16_t blink_period_ms)
{
	link_loss_period_ms = blink_period_ms;
	k_work_reschedule(&linkLossWork, K_MSEC(blink_period_ms));
}

static void link_loss_alert_stop(void)
{
	struct k_work_sync sync;

	/* Waits for a running handler and blocks it from rescheduling itself */
	k_work_cancel_delayable_sync(&linkLossWork, &sync);
	ble_gpio_led_set(&led0, false);
}

static void status_led_handler(struct k_work *work)
{
	if (connected) {
		ble_gpio_led_set(&led2, false);
	} else {
		ble_gpio_led_toggle(&led2);
		k_work_reschedule(&statusLedWork, K_MSEC(500));
	}
}

/* Reply to a read with a slice of a value held by the application */
static void att_read_cfm(uint8_t conidx, uint8_t user_lid, uint16_t token, const void *val,
			 uint16_t len, uint16_t offset, uint16_t max_len)
{
	co_buf_t *buf = NULL;

	if (!val) {
		gatt_srv_att_read_get_cfm(conidx, user_lid, token, ATT_ERR_REQUEST_NOT_SUPPORTED,
					  0, NULL);
		return;
	}

	if (offset > len) {
		gatt_srv_att_read_get_cfm(conidx, user_lid, token, ATT_ERR_INVALID_OFFSET, 0, NULL);
		return;
	}
	len = MIN(len - offset, max_len);

	if (co_buf_alloc(&buf, GATT_BUFFER_HEADER_LEN, len, GATT_BUFFER_TAIL_LEN) !=
	    CO_BUF_ERR_NO_ERROR) {
		gatt_srv_att_read_get_cfm(conidx, user_lid, token,
					  GAP_ERR_INSUFF_RESOURCES, 0, NULL);
		return;
	}
	memcpy(co_buf_data(buf), (const uint8_t *)val + offset, len);
	gatt_srv_att_read_get_cfm(conidx, user_lid, token, GAP_ERR_NO_ERROR, len, buf);
	co_buf_release(buf);
}

/* Read the BMI323 die temperature in hundredths of a degree */
static void update_ess_temp(void)
{
	struct sensor_value t;
	int32_t micro;
	int ret;

	if (!device_is_ready(bmi323)) {
		ess.temp = ESS_TEMP_UNKNOWN;
		return;
	}

	ret = sensor_sample_fetch_chan(bmi323, SENSOR_CHAN_DIE_TEMP);
	if (!ret) {
		ret = sensor_channel_get(bmi323, SENSOR_CHAN_DIE_TEMP, &t);
	}
	if (ret) {
		LOG_WRN("BMI323 temperature read failed (%d)", ret);
		ess.temp = ESS_TEMP_UNKNOWN;
		return;
	}

	micro = t.val1 * 1000000 + t.val2;
	ess.temp = (int16_t)((micro + (micro >= 0 ? 5000 : -5000)) / 10000);
}

/* Format the reading as text, e.g. "24.54 °C" */
static void update_ess_temp_text(void)
{
	char text[ESS_TEMP_TEXT_MAX_LEN];
	int32_t temp = ess.temp;
	int len;

	if (temp == ESS_TEMP_UNKNOWN) {
		len = snprintk(text, sizeof(text), "Unknown");
	} else {
		len = snprintk(text, sizeof(text), "%s%d.%02d \xC2\xB0" "C",
			       temp < 0 ? "-" : "", abs(temp) / 100, abs(temp) % 100);
	}

	/* The BLE thread reads the text while holding the BLE mutex */
	if (alif_ble_mutex_lock(K_MSEC(BLE_MUTEX_TIMEOUT_MS))) {
		return;
	}
	ess.temp_text_len = MIN(len, sizeof(text) - 1);
	memcpy(ess.temp_text, text, ess.temp_text_len);
	alif_ble_mutex_unlock();
}

static void send_ess_temp_text(void)
{
	co_buf_t *buf = NULL;
	uint16_t err;

	if (alif_ble_mutex_lock(K_MSEC(BLE_MUTEX_TIMEOUT_MS))) {
		return;
	}
	if (!connected || ess.text_ntf_cfg != PRF_CLI_START_NTF || ess.text_ntf_ongoing ||
	    ess.temp == ESS_TEMP_UNKNOWN) {
		alif_ble_mutex_unlock();
		return;
	}

	if (co_buf_alloc(&buf, GATT_BUFFER_HEADER_LEN, ess.temp_text_len, GATT_BUFFER_TAIL_LEN) !=
	    CO_BUF_ERR_NO_ERROR) {
		alif_ble_mutex_unlock();
		return;
	}
	memcpy(co_buf_data(buf), ess.temp_text, ess.temp_text_len);

	err = gatt_srv_event_send(conn_idx, ess.user_lid, ESS_METAINFO_TEMP_TEXT_NTF, GATT_NOTIFY,
				  ess.start_hdl + ESS_IDX_TEMP_TEXT_VAL, buf);
	/* Set before unlocking, so ess_event_sent cannot run first and leave it stuck */
	ess.text_ntf_ongoing = !err;
	alif_ble_mutex_unlock();
	co_buf_release(buf);

	if (err) {
		LOG_ERR("ESS notify error %u", err);
	}
}

/* Environmental Sensing GATT callbacks */
static void ess_att_read(uint8_t conidx, uint8_t user_lid, uint16_t token,
			 uint16_t hdl, uint16_t offset, uint16_t max_len)
{
	switch (hdl - ess.start_hdl) {
	case ESS_IDX_TEMP_TEXT_VAL:
		att_read_cfm(conidx, user_lid, token, ess.temp_text, ess.temp_text_len, offset,
			     max_len);
		break;
	case ESS_IDX_TEMP_TEXT_CCC:
		att_read_cfm(conidx, user_lid, token, &ess.text_ntf_cfg, sizeof(ess.text_ntf_cfg),
			     offset, max_len);
		break;
	case ESS_IDX_TEMP_TEXT_USER_DESC:
		att_read_cfm(conidx, user_lid, token, ess_temp_text_user_desc,
			     sizeof(ess_temp_text_user_desc) - 1, offset, max_len);
		break;
	default:
		att_read_cfm(conidx, user_lid, token, NULL, 0, offset, max_len);
		break;
	}
}

static void ess_att_write(uint8_t conidx, uint8_t user_lid, uint16_t token,
			  uint16_t hdl, uint16_t offset, co_buf_t *data)
{
	uint16_t cfg;

	if (hdl - ess.start_hdl != ESS_IDX_TEMP_TEXT_CCC) {
		gatt_srv_att_val_set_cfm(conidx, user_lid, token, ATT_ERR_REQUEST_NOT_SUPPORTED);
		return;
	}
	if (co_buf_data_len(data) != sizeof(cfg)) {
		gatt_srv_att_val_set_cfm(conidx, user_lid, token,
					 ATT_ERR_INVALID_ATTRIBUTE_VAL_LEN);
		return;
	}

	/* Notifications only, no indications */
	cfg = sys_get_le16(co_buf_data(data));
	if (cfg != PRF_CLI_START_NTF && cfg != PRF_CLI_STOP_NTFIND) {
		gatt_srv_att_val_set_cfm(conidx, user_lid, token, PRF_CCCD_IMPR_CONFIGURED);
		return;
	}

	ess.text_ntf_cfg = cfg;
	LOG_INF("ESS: notifications %s", cfg == PRF_CLI_START_NTF ? "enabled" : "disabled");
	gatt_srv_att_val_set_cfm(conidx, user_lid, token, GAP_ERR_NO_ERROR);
}

static void ess_event_sent(uint8_t conidx, uint8_t user_lid, uint16_t metainfo, uint16_t status)
{
	if (metainfo == ESS_METAINFO_TEMP_TEXT_NTF) {
		ess.text_ntf_ongoing = false;
	}
}

static const gatt_srv_cb_t ess_gatt_cbs = {
	.cb_att_read_get = ess_att_read,
	.cb_att_val_set = ess_att_write,
	.cb_event_sent = ess_event_sent,
};

static uint16_t ess_init(void)
{
	uint16_t err;

	err = gatt_user_srv_register(L2CAP_LE_MTU_MIN, 0, &ess_gatt_cbs, &ess.user_lid);
	if (err) {
		return err;
	}

	return gatt_db_svc_add(ess.user_lid, SVC_UUID(16), ess_svc_uuid, ESS_IDX_NB, NULL,
			       ess_att_db, ESS_IDX_NB, &ess.start_hdl);
}

/* Blinky GATT callbacks */
static void blinky_att_read(uint8_t conidx, uint8_t user_lid, uint16_t token,
			    uint16_t hdl, uint16_t offset, uint16_t max_len)
{
	switch (hdl - blinky.start_hdl) {
	case BLINKY_IDX_CHAR_VAL:
		att_read_cfm(conidx, user_lid, token, &blinky.value, sizeof(blinky.value), offset,
			     max_len);
		break;
	case BLINKY_IDX_CHAR_NUM_DIGITALS:
		att_read_cfm(conidx, user_lid, token, &blinky_num_digitals,
			     sizeof(blinky_num_digitals), offset, max_len);
		break;
	case BLINKY_IDX_CHAR_USER_DESC:
		att_read_cfm(conidx, user_lid, token, blinky_char_user_desc,
			     sizeof(blinky_char_user_desc) - 1, offset, max_len);
		break;
	default:
		att_read_cfm(conidx, user_lid, token, NULL, 0, offset, max_len);
		break;
	}
}

static void blinky_att_write(uint8_t conidx, uint8_t user_lid, uint16_t token,
			     uint16_t hdl, uint16_t offset, co_buf_t *data)
{
	uint8_t value;

	if (co_buf_data_len(data) != sizeof(uint8_t)) {
		gatt_srv_att_val_set_cfm(conidx, user_lid, token,
					 ATT_ERR_INVALID_ATTRIBUTE_VAL_LEN);
		return;
	}

	/* Only inactive and active are supported, not tri-state or output-state */
	value = *co_buf_data(data) & BLINKY_DIGITAL_MASK;
	if (value != BLINKY_DIGITAL_INACTIVE && value != BLINKY_DIGITAL_ACTIVE) {
		gatt_srv_att_val_set_cfm(conidx, user_lid, token, ATT_ERR_VALUE_NOT_ALLOWED);
		return;
	}

	blinky.value = value;
	ble_gpio_led_set(&led0, value == BLINKY_DIGITAL_ACTIVE);
	gatt_srv_att_val_set_cfm(conidx, user_lid, token, GAP_ERR_NO_ERROR);
}

static const gatt_srv_cb_t blinky_gatt_cbs = {
	.cb_att_read_get = blinky_att_read,
	.cb_att_val_set = blinky_att_write,
};

static uint16_t blinky_init(void)
{
	uint16_t err;

	err = gatt_user_srv_register(L2CAP_LE_MTU_MIN, 0, &blinky_gatt_cbs, &blinky.user_lid);
	if (err) {
		return err;
	}

	return gatt_db_svc16_add(blinky.user_lid, SVC_UUID(16), BLINKY_UUID_SVC, BLINKY_IDX_NB,
				 NULL, blinky_att_db, BLINKY_IDX_NB, &blinky.start_hdl);
}

/* Service UUIDs in the advertising packet, device name in the scan response */
static uint16_t set_advertising_data(uint8_t actv_idx)
{
	uint16_t svc[] = {
		ESS_UUID_SVC,
		GATT_SVC_LINK_LOSS,
		BLINKY_UUID_SVC,
	};

	if (bt_adv_data_set_tlv(GAP_AD_TYPE_COMPLETE_LIST_16_BIT_UUID, svc, sizeof(svc))) {
		LOG_ERR("AD profile set fail");
		return ATT_ERR_INSUFF_RESOURCE;
	}

	return bt_gapm_advertiment_data_set(actv_idx);
}

static uint16_t set_scan_data(uint8_t actv_idx)
{
	if (bt_scan_rsp_data_set_name_auto(DEVICE_NAME, strlen(DEVICE_NAME))) {
		LOG_ERR("Scan response set fail");
		return ATT_ERR_INSUFF_RESOURCE;
	}

	return bt_gapm_scan_response_set(actv_idx);
}

static uint16_t create_advertising(void)
{
	gapm_le_adv_create_param_t adv_create_params = {
		.prop = GAPM_ADV_PROP_UNDIR_CONN_MASK,
		.disc_mode = GAPM_ADV_MODE_GEN_DISC,
		.filter_pol = GAPM_ADV_ALLOW_SCAN_ANY_CON_ANY,
		.prim_cfg = {
			.adv_intv_min = 160,
			.adv_intv_max = 800,
			.ch_map = ADV_ALL_CHNLS_EN,
			.phy = GAPM_PHY_TYPE_LE_1M,
		},
	};

	return bt_gapm_le_create_advertisement_service(adv_type, &adv_create_params, NULL,
						       &adv_actv_idx);
}

void app_connection_status_update(enum gapm_connection_event con_event, uint8_t con_idx,
				  uint16_t status)
{
	switch (con_event) {
	case GAPM_API_SEC_CONNECTED_KNOWN_DEVICE:
	case GAPM_API_DEV_CONNECTED:
		connected = true;
		conn_idx = con_idx;
		link_loss_alert_stop();
		LOG_INF("Connection index %u connected", con_idx);
		break;
	case GAPM_API_DEV_DISCONNECTED:
		LOG_INF("Connection index %u disconnected for reason %u", con_idx, status);
		connected = false;
		/* Raises the Link Loss alert if the disconnect was not user-initiated */
		prxp_disc_notify(status);
		ble_gpio_led_set(&led0, false);
		blinky.value = BLINKY_DIGITAL_INACTIVE;
		k_work_reschedule(&statusLedWork, K_MSEC(1));
		/* The phone must re-enable notifications after reconnecting */
		ess.text_ntf_cfg = PRF_CLI_STOP_NTFIND;
		ess.text_ntf_ongoing = false;
		break;
	case GAPM_API_PAIRING_FAIL:
		LOG_INF("Connection pairing index %u fail for reason %u", con_idx, status);
		break;
	}
}

static gapm_user_cb_t gapm_user_cb = {
	.connection_status_update = app_connection_status_update,
};

int main(void)
{
	uint16_t err;

	err = ble_gpio_led_init();
	if (err) {
		LOG_ERR("Led Init fail %u", err);
		return -1;
	}

	if (!device_is_ready(bmi323)) {
		LOG_ERR("BMI323 not ready, temperature will not report");
	} else {
		/* BMI323 only updates die temperature while the accelerometer or gyro is running */
		struct sensor_value odr = { .val1 = 50 };
		struct sensor_value on = { .val1 = 1 };

		if (sensor_attr_set(bmi323, SENSOR_CHAN_ACCEL_XYZ,
				    SENSOR_ATTR_SAMPLING_FREQUENCY, &odr) ||
		    sensor_attr_set(bmi323, SENSOR_CHAN_ACCEL_XYZ,
				    SENSOR_ATTR_FEATURE_MASK, &on)) {
			LOG_ERR("BMI323 accelerometer enable failed");
		}
	}

	alif_ble_enable(NULL);

	if (address_verification(ALIF_STATIC_RAND_ADDR, &adv_type, &gapm_cfg)) {
		LOG_ERR("Address verification failed");
		return -EADV;
	}

	err = bt_gapm_init(&gapm_cfg, &gapm_user_cb, DEVICE_NAME, strlen(DEVICE_NAME));
	if (err) {
		LOG_ERR("gapm_configure error %u", err);
		return -1;
	}

	if (alif_ble_mutex_lock(K_FOREVER)) {
		LOG_ERR("BLE mutex acquisition failed");
		return -1;
	}
	err = blinky_init();
	if (err) {
		LOG_ERR("Error %u adding Blinky service", err);
	}
	err = ess_init();
	if (err) {
		LOG_ERR("Error %u adding Environmental Sensing service", err);
	}
	alif_ble_mutex_unlock();
	prxp_server_configure();

	err = create_advertising();
	if (!err) {
		err = set_advertising_data(adv_actv_idx);
	}
	if (!err) {
		err = set_scan_data(adv_actv_idx);
	}
	if (!err) {
		err = bt_gapm_advertisement_start(adv_actv_idx);
	}
	if (err) {
		LOG_ERR("Advertising setup failed %u", err);
		return -1;
	}

	print_device_identity();
	k_work_reschedule(&statusLedWork, K_MSEC(1));

	while (1) {
		k_sleep(K_SECONDS(1));
		if (!connected) {
			continue;
		}

		update_ess_temp();
		update_ess_temp_text();
		send_ess_temp_text();
	}
}
