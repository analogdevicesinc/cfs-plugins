/* Copyright 2023 The TensorFlow Authors. All Rights Reserved.

Portions Copyright (c) 2026 Analog Devices, Inc.

Licensed under the Apache License, Version 2.0 (the "License");
you may not use this file except in compliance with the License.
You may obtain a copy of the License at

    http://www.apache.org/licenses/LICENSE-2.0

Unless required by applicable law or agreed to in writing, software
distributed under the License is distributed on an "AS IS" BASIS,
WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
See the License for the specific language governing permissions and
limitations under the License.
==============================================================================*/

// Standard headers
#include <stdlib.h>
#include <string.h>

#include <zephyr/kernel.h>
#include <zephyr/timing/timing.h>

// ADI Generated model header
#include "adi_tflm.hpp"


void print_model_output(void *output) {
#ifdef PRINT_OUTPUT
  int line = 16;
  int i, c;
  unsigned char* cbuf = (unsigned char*)output;
  for(i = 0; i < MODEL_OUTPUT_0_LEN; i++) {
    for(c = 0; c < MODEL_OUTPUT_0_WIDTH; c++) {
      printk("%02x", *cbuf++);
    }
    printk(", ");
    if ((i+1) % line == 0) {
      printk("\n");
    }
  }
  if (MODEL_OUTPUT_0_LEN % line != 0) {
    printk("\n");
  }
#endif
}

#ifndef MODEL_DATASET_LEN
#define NUM_ITERS (10)
// No dataset provided, so generate random values
unsigned char dataset[MODEL_INPUT_0_LEN * MODEL_INPUT_0_WIDTH] = {0};
int iteration = 0;

unsigned char* get_next_dataset_input() {
  for (int i = 0; i < MODEL_INPUT_0_LEN * MODEL_INPUT_0_WIDTH; i++) {
    dataset[i] = rand() % 256;
  }
  if (iteration++ >= NUM_ITERS) {
    return NULL;
  } else {
    return dataset;
  }
}
#else
// Dataset provided, so return each input sequentially until the end of the dataset is reached
unsigned char* curr_dataset_pos = (unsigned char*) model_dataset;
unsigned char* get_next_dataset_input() {
  const size_t input_size = MODEL_INPUT_0_LEN * MODEL_INPUT_0_WIDTH;
  unsigned char* dataset;
  // If the current input set would spill over the dataset then stop
  if (curr_dataset_pos + input_size > model_dataset + MODEL_DATASET_LEN) {
    dataset = NULL;
  } else {
    dataset = curr_dataset_pos;
    curr_dataset_pos += input_size;
  }
  return dataset;
}
#endif


int main() {
  tflite::InitializeTarget();
  const tflite::Model* tflite_model = ::tflite::GetModel(model);
  TFLITE_CHECK_EQ(tflite_model->version(), TFLITE_SCHEMA_VERSION);

  // Call op resolver function provided by ADI generated file to avoid
  // having to identify which operators are used by the model.
  tflite::MicroMutableOpResolver<MODEL_NUM_OPERATORS> op_resolver;
  TF_LITE_ENSURE_STATUS(adi_resolve_ops_model(op_resolver));

  // Set up interpreter. The arena details are provided by the ADI generated file
  tflite::MicroInterpreter interpreter(tflite_model,
                                       op_resolver,
                                       model_arena,
                                       MODEL_ARENA_SIZE);

  TF_LITE_ENSURE_STATUS(interpreter.AllocateTensors());

  size_t used = interpreter.arena_used_bytes();
  MicroPrintf("TFLM arena usage: \n- Used=%u bytes\n- Total=%u bytes\n- Free=%u bytes\n",
            (unsigned int)used, (unsigned int)MODEL_ARENA_SIZE, (unsigned int)(MODEL_ARENA_SIZE - used));

  timing_init();
  timing_start();
  timing_t start;
  timing_t end;
  uint64_t total_cycles = 0;
  uint32_t num_inferences = 0;

  unsigned char *input_data = get_next_dataset_input();
  while(input_data != NULL) {
    // Copy the next inference worth of data to input buffer
    memcpy(interpreter.input(0)->data.raw, input_data, (MODEL_INPUT_0_LEN * MODEL_INPUT_0_WIDTH));
    // Invoke the inference, measuring the number of cycles it takes
    start = timing_counter_get();
    TfLiteStatus status = interpreter.Invoke();
    end = timing_counter_get();
    TF_LITE_ENSURE_STATUS(status);

    uint64_t cycles = timing_cycles_get(&start, &end);
    total_cycles += cycles;
    num_inferences++;
    MicroPrintf("Inference %u: %llu cycles, %llu ns", (unsigned int)num_inferences,
                (unsigned long long)cycles, (unsigned long long)timing_cycles_to_ns(cycles));

    #ifdef PRINT_OUTPUT
    // Print the output buffer in hex format for debugging purposes.
    print_model_output(interpreter.output(0)->data.raw);
    #endif

    // Get the next inference worth of input data, or NULL if we've reached the end of the dataset.
    input_data = get_next_dataset_input();
  }

  timing_stop();

  if (num_inferences > 0) {
    uint64_t avg_cycles = total_cycles / num_inferences;
    MicroPrintf("Inferences: %u", (unsigned int)num_inferences);
    MicroPrintf("Average cycles: %llu", (unsigned long long)avg_cycles);
    MicroPrintf("Average time (ns): %llu", (unsigned long long)timing_cycles_to_ns(avg_cycles));
  }

  return 0;
}
