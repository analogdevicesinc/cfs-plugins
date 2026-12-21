/**
 *
 * Copyright (c) 2026 Analog Devices, Inc.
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

#include <cstdint>
#include <cstring>

#include <zephyr/init.h>
#include <zephyr/kernel.h>
#include <zephyr/sys/printk.h>
#include <zephyr/timing/timing.h>

// ADI Generated model header
#include "adi_tflm.hpp"

// CM55-HP logs to shared SRAM and CM55-HE prints it over RTT
#include "hp_log.hpp"

// Each core has its own model (kws0 on CM55_HE, kws1 on CM55_HP)
#if defined(KWS0_NUM_OPERATORS)
#define CORE_NAME "CM55-HE using NPU-HE"
#define KWS_SYM(suffix) kws0##suffix
#define KWS_DEF(suffix) KWS0_##suffix
#define KWS_RESOLVE_OPS adi_resolve_ops_kws0
#elif defined(KWS1_NUM_OPERATORS)
#define CORE_NAME "CM55-HP using NPU-HP"
#define KWS_SYM(suffix) kws1##suffix
#define KWS_DEF(suffix) KWS1_##suffix
#define KWS_RESOLVE_OPS adi_resolve_ops_kws1

/* Send printk to the shared log that CM55-HE prints. */
SYS_INIT(hp_log_install, PRE_KERNEL_2, 0);
#endif

// Keyword classes in the order of the model's output scores
const char* const keywords[] = {
  "down", "go", "left", "no", "off", "on",
  "right", "stop", "up", "yes", "silence", "unknown"
};
static_assert(sizeof(keywords) / sizeof(keywords[0]) == KWS_DEF(OUTPUT_0_LEN),
              "Keyword list must match the number of model output classes");

// Index into keywords[] of the reference model's output for each dataset frame.
// The frames are in keyword order, but the pre-trained model classifies the
// "go" frame (1) as "no" (3), so is not tested.
const int expected_keywords[] = {0, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11};
#define NUM_EXPECTED_KEYWORDS ((int)(sizeof(expected_keywords) / sizeof(expected_keywords[0])))

// Inference statistics for the summary printed at the end of the run
struct PerformanceData {
  uint32_t arena_used = 0;
  uint32_t num_iters = 0;
  uint32_t max_cycles = 0;
  uint32_t min_cycles = 0;
  uint32_t total_cycles = 0;
  uint32_t failures = 0;

  void cycles_update(uint32_t cycles) {
    num_iters++;
    total_cycles += cycles;
    if (max_cycles < cycles) {
      max_cycles = cycles;
    }
    if (min_cycles == 0 || min_cycles > cycles) {
      min_cycles = cycles;
    }
  }

  void print() {
    uint32_t avg_cycles = num_iters ? total_cycles / num_iters : 0;
    printk("Summary for %s:\n", CORE_NAME);
    printk("Iterations: %u\n", (unsigned int)num_iters);
    printk("Cycles: \n\tAvg:%u\n\tMin:%u\n\tMax:%u\n", (unsigned int)avg_cycles,
           (unsigned int)min_cycles, (unsigned int)max_cycles);
    printk("Average time (ns): %u\n", (unsigned int)timing_cycles_to_ns(avg_cycles));
    printk("Arena used (bytes): %u\n", (unsigned int)arena_used);
  }
};

// Print the keyword with the highest int8 score, and return 1 if it isn't the
// keyword expected for this dataset frame
int print_model_output(void *output, int frame) {
  int8_t* scores = (int8_t*)output;
  int best = 0;
  for (int i = 1; i < KWS_DEF(OUTPUT_0_LEN); i++) {
    if (scores[i] > scores[best]) {
      best = i;
    }
  }
  // Convert signed int to a percentage
  int confidence = (scores[best] + 128) * 100 / 256;
  printk("Detected keyword: %s (%d%% confidence)\n", keywords[best], confidence);
  // Frames beyond the expected list are not checked
  if (frame < NUM_EXPECTED_KEYWORDS && best != expected_keywords[frame]) {
    printk("\t Failure. Expected keyword: %s\n", keywords[expected_keywords[frame]]);
    return 1;
  }
  return 0;
}

// Return each input from the dataset sequentially until the end of the dataset is reached
unsigned char* curr_dataset_pos = (unsigned char*) KWS_SYM(_dataset);
unsigned char* get_next_dataset_input() {
  const size_t input_size = KWS_DEF(INPUT_0_LEN) * KWS_DEF(INPUT_0_WIDTH);
  unsigned char* dataset;
  // If the current input set would spill over the dataset then stop
  if (curr_dataset_pos + input_size > KWS_SYM(_dataset) + KWS_DEF(DATASET_LEN)) {
    dataset = NULL;
  } else {
    dataset = curr_dataset_pos;
    curr_dataset_pos += input_size;
  }
  return dataset;
}

int run_kws_model(PerformanceData *perf_data) {
  const tflite::Model* model = ::tflite::GetModel(KWS_SYM());
  TFLITE_CHECK_EQ(model->version(), TFLITE_SCHEMA_VERSION);

  // Call op resolver function provided by ADI generated file to avoid
  // having to identify which operators are used by the model.
  tflite::MicroMutableOpResolver<KWS_DEF(NUM_OPERATORS)> op_resolver;
  TF_LITE_ENSURE_STATUS(KWS_RESOLVE_OPS(op_resolver));

  // Set up interpreter. The arena details are provided by the ADI generated file
  tflite::MicroInterpreter interpreter(model,
                                       op_resolver,
                                       KWS_SYM(_arena),
                                       KWS_DEF(ARENA_SIZE));

  TF_LITE_ENSURE_STATUS(interpreter.AllocateTensors());
  perf_data->arena_used = interpreter.arena_used_bytes();

  unsigned char *input_data = get_next_dataset_input();
  for (int i = 0; input_data != NULL; i++) {
    // Copy the next inference worth of data to input buffer
    memcpy(interpreter.input(0)->data.raw, input_data, (KWS_DEF(INPUT_0_LEN) * KWS_DEF(INPUT_0_WIDTH)));

    // Invoke the inference and record how many cycles it took
    timing_t start = timing_counter_get();
    TF_LITE_ENSURE_STATUS(interpreter.Invoke());
    timing_t end = timing_counter_get();
    perf_data->cycles_update(timing_cycles_get(&start, &end));

    // Print out the predicted keyword and its confidence
    perf_data->failures += print_model_output(interpreter.output(0)->data.raw, i);

    // Get the next inference worth of input data, or NULL if we've reached the end of the dataset.
    input_data = get_next_dataset_input();
  }

  return perf_data->failures;
}

int main(void) {
  PerformanceData perf_data;

  printk("%s: Starting test\n", CORE_NAME);

  timing_init();
  timing_start();

  tflite::InitializeTarget();
  int failures = run_kws_model(&perf_data);
  perf_data.print();

  timing_stop();

  if (failures == 0) {
    printk("Test completed successfully!\n");
  } else {
    printk("Test completed with %d failures!\n", failures);
  }

#if defined(KWS0_NUM_OPERATORS)
  /* Print CM55-HP's output below HE's. */
  hp_log_print();
#endif

  return 0;
}
