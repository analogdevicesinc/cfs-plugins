###############################################################################
 #
 # Copyright (C) 2024-2026 Analog Devices, Inc.
 #
 # Licensed under the Apache License, Version 2.0 (the "License");
 # you may not use this file except in compliance with the License.
 # You may obtain a copy of the License at
 #
 #     http://www.apache.org/licenses/LICENSE-2.0
 #
 # Unless required by applicable law or agreed to in writing, software
 # distributed under the License is distributed on an "AS IS" BASIS,
 # WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
 # See the License for the specific language governing permissions and
 # limitations under the License.
 #
 ##############################################################################
# This file can be used to set build configuration
# variables.  These variables are defined in a file called 
# "Makefile" that is located next to this one.

# For instructions on how to use this system, see
# https://analogdevicesinc.github.io/msdk/USERGUIDE/#build-system

# **********************************************************

# Add your config here!

# Add library dependencies
include config.mk

# Build with the necessary Core1 startup/system files.
ARM_DUALCORE=1

# Separate directories for Core 0 and Core 1 code.
VPATH += .
VPATH += ../m4-1
VPATH += ../m4-1/src

IPATH += .
IPATH += ../m4-1
IPATH += ../m4-1/src

# Add compiler flags to enable source navigation in ELF File Explorer
PROJ_CFLAGS += -fdump-rtl-expand
PROJ_CFLAGS += -fdump-rtl-dfinish
PROJ_CFLAGS += -fdump-ipa-cgraph
PROJ_CFLAGS += -fstack-usage
PROJ_CFLAGS += -gdwarf-4

# Secure Boot Tools. Set SBT=1 and run make (or make sla) to link memory_sla.ld
# and sign the image. Other goals such as make all or make release build a
# plain image with memory.ld. The signed image boots only on a secure part
# (MAX32651, or a BL-suffix part number) whose customer root key is already
# provisioned.
# See https://www.analog.com/en/education/education-library/videos/6313214207112.html
# Click Clean in CFS or run make clean before switching SLA and non-SLA builds.
SBT ?= 0

# The rule above claimed .DEFAULT_GOAL. Clear it so the Makefile picks sla
# when SBT=1, or all otherwise.
.DEFAULT_GOAL :=

# MSDK fills in the SLA header and signs the image only for the sla goal, so
# only that goal (or no goal, which defaults to sla) links memory_sla.ld.
ifeq ($(SBT)$(or $(MAKECMDGOALS),sla),1sla)
LINKERFILE = memory_sla.ld
else
LINKERFILE = memory.ld
endif
