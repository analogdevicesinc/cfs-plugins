/*
 * Copyright (C) Alif Semiconductor - All Rights Reserved.
 * Use, distribution and modification of this code is permitted under the
 * terms stated in the Alif Semiconductor Software License Agreement
 *
 * A copy of the Alif Semiconductor Software License Agreement is included
 * with this workspace at
 * cm55_he/Alif-Semiconductor-Software-License-Agreement.txt.
 * If not, please write to contact@alifsemi.com, or visit:
 * https://alifsemi.com/license
 *
 * Portions Copyright (c) 2026 Analog Devices, Inc.
 * SPDX-License-Identifier: Apache-2.0
 */

#include <zephyr/kernel.h>
#include <zephyr/device.h>
#include <zephyr/devicetree.h>
#include <zephyr/irq.h>
#include <zephyr/sys/sys_io.h>
#include <zephyr/sys/atomic.h>
#include <zephyr/audio/dmic.h>
#include <zephyr/drivers/pdm/pdm_alif.h>
#include <string.h>
#include <zephyr/logging/log.h>

LOG_MODULE_REGISTER(PDM, LOG_LEVEL_INF);

#define CHANNEL_4  4
#define CHANNEL_5  5

#define GAIN 0x100
#define PHASE 0x0
#define PEAK_THRESHOLD 0x01000000
#define PEAK_INTERVAL 0x0004002D

#define SAMPLE_BIT_WIDTH    16
#define TIMEOUT				1000

// PDM registers used directly (offsets from the driver's alif_pdm_reg.h)
#define PDM_NODE			DT_NODELABEL(pdm)
#define PDM_BASE			DT_REG_ADDR(PDM_NODE)
#define PDM_AUDIO_DETECT_IRQ_REG	(PDM_BASE + 0x18)
#define PDM_INTERRUPT_EN_REG		(PDM_BASE + 0x1C)
#define PDM_AUDIO_DET_EN(ch_mask)	((ch_mask) << 8)
#define PDM_AUDIO_DET_IRQ		DT_IRQ_BY_NAME(PDM_NODE, audio_det_intr, irq)
#define PDM_AUDIO_DET_PRIO		DT_IRQ_BY_NAME(PDM_NODE, audio_det_intr, priority)

#define CHANNEL_MASK		(PDM_MASK_CHANNEL_4 | PDM_MASK_CHANNEL_5)
#define NUM_CHANNELS	    2
#define PCMJ_BLOCK_SIZE		8000
#define MEM_SLAB_NUM_BLOCKS	4
#define DATA_SIZE	        (PCMJ_BLOCK_SIZE * MEM_SLAB_NUM_BLOCKS)

#define PDM_MODE_SEL        PDM_MODE_STANDARD_VOICE_512_CLK_FRQ
#define SAMPLE_RATE_HZ      8000    // PDM_MODE_STANDARD_VOICE_512_CLK_FRQ

#define MIC_SPACING_MM      84      // Distance between microphones on PCB
#define SPEED_OF_SOUND_MM_S 343000
#define MAX_LAG  (((MIC_SPACING_MM * SAMPLE_RATE_HZ) + SPEED_OF_SOUND_MM_S - 1) \
                  / SPEED_OF_SOUND_MM_S + 1)

BUILD_ASSERT(DT_IRQ_HAS_NAME(PDM_NODE, audio_det_intr),
             "pdm node needs a dedicated audio_det_intr line");
BUILD_ASSERT(!IS_ENABLED(CONFIG_SHARED_INTERRUPTS),
             "irq_connect_dynamic would chain, not replace, the driver ISR");

struct pdm_ch_config pdm_coef_reg;

uint32_t fir[18] = {0x00000001, 0x00000003, 0x00000003, 0x000007F4,
        0x00000004, 0x000007ED, 0x000007F5, 0x000007F4, 0x000007D3,
        0x000007FE, 0x000007BC, 0x000007E5, 0x000007D9, 0x00000793,
        0x00000029, 0x0000072C, 0x00000072, 0x000002FD};

K_MEM_SLAB_DEFINE(mem_slab, PCMJ_BLOCK_SIZE, MEM_SLAB_NUM_BLOCKS, 4);

static atomic_t detect_status, detect_pending;
static K_SEM_DEFINE(detect_sem, 0, 1);

static void audio_detect_isr(const void *arg)
{
    ARG_UNUSED(arg);

    uint32_t status = sys_read32(PDM_AUDIO_DETECT_IRQ_REG);

    if (status != 0U) {
        atomic_or(&detect_status, (atomic_val_t)status);
        atomic_set(&detect_pending, 1);
        k_sem_give(&detect_sem);
    }
}

static void detect_thread(void *p1, void *p2, void *p3)
{
    ARG_UNUSED(p1);
    ARG_UNUSED(p2);
    ARG_UNUSED(p3);

    for (;;) {
        k_sem_take(&detect_sem, K_FOREVER);

        // this contains the value of the audio detect irq register
        uint32_t status = (uint32_t)atomic_clear(&detect_status);
        // PDM_AUDIO_DETECT_IRQ[7:0] contains the audio detect irq status for
        // channels 0-7
        uint32_t ch_bits = status & 0xFF;

        LOG_DBG("audio detect raw status 0x%08x", status);

        for (uint8_t ch = 0; ch < 8; ch++) {
            if (ch_bits & BIT(ch)) {
                LOG_INF("Sound above threshold on channel %u", ch);
            }
        }

        // rate limiting
        k_msleep(100);
    }
}

// must be lower priority than main (0) to prevent buffer overflow as main
// clears the buffer
K_THREAD_DEFINE(detect_tid, 1024, detect_thread, NULL, NULL, NULL, 7, 0, 0);

// this lets us define our own irq handler. The interrupts must be disabled
// before calling irq_connect_dynamic
static int install_audio_detect_isr(void)
{
    int rc;

    irq_disable(PDM_AUDIO_DET_IRQ);

    rc = irq_connect_dynamic(PDM_AUDIO_DET_IRQ, PDM_AUDIO_DET_PRIO,
                 audio_detect_isr, NULL, 0);
    if (rc < 0) {
        LOG_ERR("irq_connect_dynamic failed: %d", rc);
        return rc;
    }

    irq_enable(PDM_AUDIO_DET_IRQ);
    return 0;
}

// frames is a buffer that holds interleaved samples
// e.g. buffer = [ch4_0, ch5_0, ch4_1, ch5_1, ch4_2, ch5_2...]
static int estimate_lag(const int16_t *frames, size_t n_frames, int max_lag)
{
    int64_t best = INT64_MIN;
    int best_k = 0;

    if(n_frames <= (size_t)(2 * max_lag)) {
        return 0;
    }

    // for each candidate lag k from -max_lag (ch5 heard the sound first)
    // to +max_lag (ch4 heard the sound first) measure how similar the two
    // signals are when ch5 is shifted by k samples
    for (int k = -max_lag; k <= max_lag; k++) {
        int64_t acc = 0;

        // loop over n runs from max_lag to n_frames-max_lag so that n+k stays
        // inside the buffer
        size_t first = k < 0 ? (size_t)(-k) : 0U;
        size_t end = k > 0 ? n_frames - (size_t)k : n_frames;
        for (size_t n = first; n < end; n++) {
            // calculate Σ ch4[n] × ch5[n+k] this is a measure of how similar
            // the two signals are when ch5 is shifted by k samples
            // example: ch4 = [0,5,9,5,0,0] and ch5 = [0,0,5,9,5,0] so ch5 is
            // one sample late. At k=+1 5*5 + 9*9 + 5*5 = 131, this is the
            // largest sum, so the result is k=+1 and the sound reached ch4
            // first
            acc += (int32_t)frames[2 * n] * frames[2 * (n + k) + 1];
        }
        if (acc > best) {
            best = acc;
            best_k = k;
        }
    }
    return best_k;
}

static int start_recording(const struct device *dmic_dev)
{
    int rc;
    size_t data;
    void *buffer;

    rc = dmic_trigger(dmic_dev, DMIC_TRIGGER_START);
    if (rc < 0) {
        LOG_ERR("dmic_trigger error");
        return rc;
    }

    // by default only the dma fifo overflow irq is enabled
    // this enables audio detect irq for channel 4 and 5
    sys_set_bits(PDM_INTERRUPT_EN_REG, PDM_AUDIO_DET_EN(CHANNEL_MASK));

    LOG_INF("Listening...");

    while(true) {
        rc = dmic_read(dmic_dev, 0, &buffer, &data, TIMEOUT);
        if (rc == -EAGAIN) {
            LOG_WRN("stream stalled, restarting (free blocks %u)",
                    k_mem_slab_num_free_get(&mem_slab));
            dmic_trigger(dmic_dev, DMIC_TRIGGER_STOP);
            rc = dmic_trigger(dmic_dev, DMIC_TRIGGER_START);
            if (rc < 0) {
                LOG_ERR("restart failed %d", rc);
                break;
            }
            sys_set_bits(PDM_INTERRUPT_EN_REG,
                         PDM_AUDIO_DET_EN(CHANNEL_MASK));
            continue;
        }
        if (rc < 0) {
            LOG_ERR("dmic_read error %d", rc);
            break;
        }

        if (atomic_cas(&detect_pending, 1, 0)) {
            size_t n_frames = data / (NUM_CHANNELS * sizeof(int16_t));
            int lag = estimate_lag((const int16_t *)buffer, n_frames, MAX_LAG);

            if (lag > 0) {
                LOG_INF("Sound from LEFT (ch4 leads by %d samples)", lag);
            } else if (lag < 0) {
                LOG_INF("Sound from RIGHT (ch5 leads by %d samples)", -lag);
            } else {
                LOG_INF("Sound from CENTRE (lag 0)");
            }
        }

        k_mem_slab_free(&mem_slab, buffer);
    }

    return dmic_trigger(dmic_dev, DMIC_TRIGGER_STOP);
}

void configure_channel(const struct device *dmic_dev, uint8_t channel)
{
    pdm_set_ch_phase(dmic_dev, channel, PHASE);
    pdm_set_ch_gain(dmic_dev, channel, GAIN);
    pdm_set_peak_detect_th(dmic_dev, channel, PEAK_THRESHOLD);
    pdm_set_peak_detect_itv(dmic_dev, channel, PEAK_INTERVAL);

    pdm_coef_reg.ch_num = channel;
    memcpy(pdm_coef_reg.ch_fir_coef, fir, sizeof(pdm_coef_reg.ch_fir_coef));
    pdm_coef_reg.ch_iir_coef = 0x00000004;

    pdm_channel_config(dmic_dev, &pdm_coef_reg);
}

static int configure_channels(const struct device *dmic_dev, struct dmic_cfg *cfg)
{
    int rc = dmic_configure(dmic_dev, cfg);
    if(rc < 0) {
        LOG_ERR("dmic_configure failed: %d", rc);
        return rc;
    }

    if (dmic_dev == NULL || cfg == NULL) {
        LOG_ERR("%s: input invalid", __func__);
        return EINVAL;
    }

    configure_channel(dmic_dev, CHANNEL_4);
    configure_channel(dmic_dev, CHANNEL_5);

    pdm_mode(dmic_dev, PDM_MODE_SEL);
    return 0;
}

void configure_dmic(struct dmic_cfg *cfg, struct pcm_stream_cfg *stream)
{
    stream->pcm_width = SAMPLE_BIT_WIDTH;
    cfg->streams = stream;
    cfg->streams[0].mem_slab = &mem_slab;
    cfg->streams[0].block_size = PCMJ_BLOCK_SIZE;
    cfg->channel.req_num_streams = 1;
    cfg->channel.req_num_chan = NUM_CHANNELS;
    cfg->channel.req_chan_map_lo = CHANNEL_MASK;

    LOG_INF("channel_map %x block size: %x", CHANNEL_MASK, PCMJ_BLOCK_SIZE);
}

int main(void)
{
    const struct device *pcmj_device = DEVICE_DT_GET(PDM_NODE);
    struct dmic_cfg cfg = {0};
    struct pcm_stream_cfg stream = {0};

    if (!device_is_ready(pcmj_device)) {
        LOG_ERR("device not ready");
        return ENODEV;
    }

    int ret = 0;

    ret = install_audio_detect_isr();

    if (ret < 0) {
        return ret;
    }

    configure_dmic(&cfg, &stream);
    
    ret = configure_channels(pcmj_device, &cfg);

    if (ret < 0) {
        return ret;
    }

    start_recording(pcmj_device);

    k_sleep(K_FOREVER);
    return 0;
}
