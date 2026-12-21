/* Copyright (C) 2026 Alif Semiconductor - All Rights Reserved.
 * Use, distribution and modification of this code is permitted under the
 * terms stated in the Alif Semiconductor Software License Agreement
 *
 * You should have received a copy of the Alif Semiconductor Software
 * License Agreement with this file. If not, please write to:
 * contact@alifsemi.com, or visit: https://alifsemi.com/license
 */

#ifndef PRXP_APP_H
#define PRXP_APP_H

/** Register the Link Loss service (Immediate Alert and Tx Power are not included). */
void prxp_server_configure(void);

/**
 * Handle a disconnection. If it was not user-initiated and the central set an
 * alert level, start the link loss alert.
 */
void prxp_disc_notify(uint16_t reason);

/** Start blinking LED0 until a central reconnects (implemented in main.c). */
void prxp_link_lost_alert(uint16_t blink_period_ms);

#endif /* PRXP_APP_H */
