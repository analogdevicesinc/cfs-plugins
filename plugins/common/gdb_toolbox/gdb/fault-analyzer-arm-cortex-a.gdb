# =============================================================================
# ARM Cortex-A (ARMv8-A AArch32) Fault Status Analyzer
#
# Requirements:
#   This script reads CP15 coprocessor registers via GDB aliases:
#     $DFSR, $IFSR, $DFAR, $IFAR, $SCTLR
#   These must be exposed by the target description of the connected debug
#   session (e.g. the GDB server's register map / XML). If any alias is not
#   available it evaluates to 'void' and comparisons will error, aborting the
#   script. Run against an ARMv8-A (AArch32) target with CP15 registers
#   exposed, and ensure the Python-enabled GDB build is used (for esfInfo).
# =============================================================================

define faultStatusRegisters
    printf "=== ARMv8-A (AArch32) Fault Status Analysis ===\n\n"

    # Data Fault Status Register (DFSR) - CP15 c5, 0, c0, 0
    printf "Data Fault Status Register (DFSR): 0x%08X\n", $DFSR
    if $DFSR != 0 && ($cpsr & 0x1F) == 0x17 && $abort_kind == 1
        # Write not Read bit. This field indicates whether the abort was caused
        # by a write or a read access
        # Note: UNKNOWN for some external-abort fault codes.
        set $DFSR_wnr = ($DFSR >> 11) & 0x1
        printf "  WnR: %d (0=read, 1=write)\n", $DFSR_wnr

        # Bit [9] LPAE selects the descriptor format and status encoding.
        set $DFSR_lpae = ($DFSR >> 9) & 0x1
        if $DFSR_lpae
            # Long-descriptor: status is DFSC[5:0], distinct meanings.
            set $DFSR_status = $DFSR & 0x3F
            printf "  Format: Long-descriptor (LPAE)\n"
            printf "  Fault Status Code (DFSC[5:0]): 0x%02X\n", $DFSR_status
            decodeLongDescriptorFS $DFSR_status
        else
            # Short-descriptor: status is {bit[10], bits[3:0]}.
            set $DFSR_status = ($DFSR & 0x0F) | (($DFSR >> 6) & 0x10)
            printf "  Format: Short-descriptor\n"
            printf "  Fault Status Code: 0x%02X\n", $DFSR_status
            decodeShortDescriptorDataFS $DFSR_status
        end

        # Data Fault Address Register (DFAR) - CP15 c6, 0, c0, 0
        printf "  Data Fault Address (DFAR): 0x%08X\n", $DFAR
    else
        printf "  No Data faults detected\n"
    end

    # Instruction Fault Status Register (IFSR) - CP15 c5, 0, c0, 1
    printf "Instruction Fault Status Register (IFSR): 0x%08X\n", $IFSR
    if $IFSR != 0 && ($cpsr & 0x1F) == 0x17 && $abort_kind == 2
        # IFSR doesn't contain a WnR bit, unlike DFSR
        set $IFSR_lpae = ($IFSR >> 9) & 0x1
        if $IFSR_lpae
            set $IFSR_status = $IFSR & 0x3F
            printf "  Format: Long-descriptor (LPAE)\n"
            printf "  Fault Status Code (IFSC[5:0]): 0x%02X\n", $IFSR_status
            decodeLongDescriptorFS $IFSR_status
        else
            set $IFSR_status = ($IFSR & 0x0F) | (($IFSR >> 6) & 0x10)
            printf "  Format: Short-descriptor\n"
            printf "  Fault Status Code: 0x%02X\n", $IFSR_status
            decodeShortDescriptorInstrFS $IFSR_status
        end

        # Instruction Fault Address Register (IFAR) - CP15 c6, 0, c0, 2
        printf "  Instruction Fault Address (IFAR): 0x%08X\n", $IFAR
    else
        printf "  No Instruction faults detected\n"
    end

    # Current processor mode from CPSR
    set $mode = ($cpsr & 0x1F)
    printf "Current CPSR: 0x%08X, Mode: 0x%02X", $cpsr, $mode
    if $mode == 0x10
        printf " (User)\n"
    end
    if $mode == 0x11
        printf " (FIQ)\n"
    end
    if $mode == 0x12
        printf " (IRQ)\n"
    end
    if $mode == 0x13
        printf " (Supervisor/SVC)\n"
    end
    if $mode == 0x16
        printf " (Monitor)\n"
    end
    if $mode == 0x17
        printf " (Abort)\n"
    end
    if $mode == 0x1A
        printf " (Hyp)\n"
    end
    if $mode == 0x1B
        printf " (Undefined)\n"
    end
    if $mode == 0x1F
        printf " (System)\n"
    end
end

# Short-descriptor data fault status decode. $arg0 = {bit[10], bits[3:0]}.
define decodeShortDescriptorDataFS
    set $fs = $arg0
    if $fs == 0x01
        printf "    Alignment fault\n"
    end
    if $fs == 0x02
        printf "    Debug event\n"
    end
    if $fs == 0x03
        printf "    Access flag fault (section)\n"
    end
    if $fs == 0x04
        printf "    Instruction cache maintenance fault\n"
    end
    if $fs == 0x05
        printf "    Translation fault (section)\n"
    end
    if $fs == 0x06
        printf "    Access flag fault (page)\n"
    end
    if $fs == 0x07
        printf "    Translation fault (page)\n"
    end
    if $fs == 0x08
        printf "    Synchronous external abort, non-translation\n"
    end
    if $fs == 0x09
        printf "    Domain fault (section)\n"
    end
    if $fs == 0x0B
        printf "    Domain fault (page)\n"
    end
    if $fs == 0x0C
        printf "    Synchronous external abort on translation table walk (L1)\n"
    end
    if $fs == 0x0D
        printf "    Permission fault (section)\n"
    end
    if $fs == 0x0E
        printf "    Synchronous external abort on translation table walk (L2)\n"
    end
    if $fs == 0x0F
        printf "    Permission fault (page)\n"
    end
    if $fs == 0x10
        printf "    TLB conflict abort\n"
    end
    if $fs == 0x15
        printf "    LDREX or STREX abort\n"
    end
    if $fs == 0x16
        printf "    Asynchronous external abort\n"
    end
    if $fs == 0x18
        printf "    Asynchronous parity error on memory access\n"
    end
    if $fs == 0x19
        printf "    Synchronous parity error on memory access\n"
    end
    if $fs == 0x1C
        printf "    Synchronous parity error on translation table walk (L1)\n"
    end
    if $fs == 0x1E
        printf "    Synchronous parity error on translation table walk (L2)\n"
    end
end

# Short-descriptor instruction fault status decode. $arg0 = {bit[10], bits[3:0]}.
define decodeShortDescriptorInstrFS
    set $fs = $arg0
    if $fs == 0x01
        printf "    Alignment fault\n"
    end
    if $fs == 0x02
        printf "    Debug event\n"
    end
    if $fs == 0x03
        printf "    Access flag fault, section\n"
    end
    if $fs == 0x05
        printf "    Translation fault, section\n"
    end
    if $fs == 0x06
        printf "    Access flag fault, page\n"
    end
    if $fs == 0x07
        printf "    Translation fault, page\n"
    end
    if $fs == 0x08
        printf "    Synchronous external abort, non-translation\n"
    end
    if $fs == 0x09
        printf "    Domain fault, section\n"
    end
    if $fs == 0x0B
        printf "    Domain fault, page\n"
    end
    if $fs == 0x0C
        printf "    Synchronous external abort on translation table walk (L1)\n"
    end
    if $fs == 0x0D
        printf "    Permission fault, section\n"
    end
    if $fs == 0x0E
        printf "    Synchronous external abort on translation table walk (L2)\n"
    end
    if $fs == 0x0F
        printf "    Permission fault, page\n"
    end
    if $fs == 0x10
        printf "    TLB conflict abort\n"
    end
    if $fs == 0x19
        printf "    Synchronous parity error on memory access\n"
    end
    if $fs == 0x1C
        printf "    Synchronous parity error on translation table walk (L1)\n"
    end
    if $fs == 0x1E
        printf "    Synchronous parity error on translation table walk (L2)\n"
    end
end

# Long-descriptor (LPAE) fault status decode. $arg0 = DFSC/IFSC[5:0].
# Shared by data and instruction aborts; encoding is identical.
define decodeLongDescriptorFS
    set $fs = $arg0
    if $fs == 0x00
        printf "    Address size fault in TTBR0 or TTBR1\n"
    end
    if $fs == 0x04
        printf "    Translation fault, level 0\n"
    end
    if $fs == 0x05
        printf "    Translation fault, level 1\n"
    end
    if $fs == 0x06
        printf "    Translation fault, level 2\n"
    end
    if $fs == 0x07
        printf "    Translation fault, level 3\n"
    end
    if $fs == 0x08
        printf "    Access flag fault, level 0\n"
    end
    if $fs == 0x09
        printf "    Access flag fault, level 1\n"
    end
    if $fs == 0x0A
        printf "    Access flag fault, level 2\n"
    end
    if $fs == 0x0B
        printf "    Access flag fault, level 3\n"
    end
    if $fs == 0x0C
        printf "    Permission fault, level 0\n"
    end
    if $fs == 0x0D
        printf "    Permission fault, level 1\n"
    end
    if $fs == 0x0E
        printf "    Permission fault, level 2\n"
    end
    if $fs == 0x0F
        printf "    Permission fault, level 3\n"
    end
    if $fs == 0x10
        printf "    Synchronous external abort, not on translation table walk\n"
    end
    if $fs == 0x11
        printf "    Asynchronous external abort\n"
    end
    if $fs == 0x14
        printf "    Synchronous external abort on translation table walk, level 0\n"
    end
    if $fs == 0x15
        printf "    Synchronous external abort on translation table walk, level 1\n"
    end
    if $fs == 0x16
        printf "    Synchronous external abort on translation table walk, level 2\n"
    end
    if $fs == 0x17
        printf "    Synchronous external abort on translation table walk, level 3\n"
    end
    if $fs == 0x18
        printf "    Synchronous parity or ECC error on memory access\n"
    end
    if $fs == 0x19
        printf "    Asynchronous parity or ECC error on memory access\n"
    end
    if $fs == 0x1C
        printf "    Sync parity/ECC error on translation table walk, level 0\n"
    end
    if $fs == 0x1D
        printf "    Sync parity/ECC error on translation table walk, level 1\n"
    end
    if $fs == 0x1E
        printf "    Sync parity/ECC error on translation table walk, level 2\n"
    end
    if $fs == 0x1F
        printf "    Sync parity/ECC error on translation table walk, level 3\n"
    end
    if $fs == 0x21
        printf "    Alignment fault\n"
    end
    if $fs == 0x22
        printf "    Debug event\n"
    end
    if $fs == 0x30
        printf "    TLB conflict abort\n"
    end
    if $fs == 0x35
        printf "    LDREX or STREX abort\n"
    end
end

define controlRegisters
    printf "=== Control Register Information ===\n"

    # System Control Register (SCTLR) - CP15 c1, 0, c0, 0
    printf "System Control Register (SCTLR): 0x%08X\n", $SCTLR
    if $SCTLR & 0x00000001
        printf "  [0] M: MMU enabled\n"
    else
        printf "  [0] M: MMU disabled\n"
    end
    if $SCTLR & 0x00000002
        printf "  [1] A: Alignment check enabled\n"
    end
    if $SCTLR & 0x00000004
        printf "  [2] C: Data cache enabled\n"
    end
    if $SCTLR & 0x00001000
        printf "  [12] I: Instruction cache enabled\n"
    end
    if $SCTLR & 0x00002000
        printf "  [13] V: High exception vectors (0xFFFF0000)\n"
    else
        printf "  [13] V: Normal exception vectors (0x00000000)\n"
    end
    printf "\n"

    # CPSR interrupt mask bits
    printf "Interrupt Mask State (CPSR): 0x%08X\n", $cpsr
    if $cpsr & 0x80
        printf "  [7] I: IRQ masked (disabled)\n"
    else
        printf "  [7] I: IRQ enabled\n"
    end
    if $cpsr & 0x40
        printf "  [6] F: FIQ masked (disabled)\n"
    else
        printf "  [6] F: FIQ enabled\n"
    end
    if $cpsr & 0x100
        printf "  [8] A: Asynchronous abort masked\n"
    end
    if $cpsr & 0x20
        printf "  [5] T: Thumb state\n"
    else
        printf "  [5] T: ARM state\n"
    end
end

# Determines the active abort kind from the entry vector
define detectAbortKind
    set $abort_kind = 0
    if $abort_kind == 0 && $_any_caller_matches("z_arm_data_abort|z_arm_fault_data", 10)
        set $abort_kind = 1
    end
    if $abort_kind == 0 && $_any_caller_matches("z_arm_prefetch_abort|z_arm_fault_prefetch", 10)
        set $abort_kind = 2
    end
    if $abort_kind == 0 && $_any_caller_matches("z_arm_undef_instruction|z_arm_fault_undef", 10)
        set $abort_kind = 3
    end
end

define esfInfo
python
import gdb

def _find_esf():
    try:
        frame = gdb.newest_frame()
    except gdb.error:
        return None, None

    while frame is not None:
        try:
            esf_val = frame.read_var("esf")
        except (ValueError, gdb.error):
            esf_val = None

        if esf_val is not None:
            # Must be a non-null pointer we can actually dereference.
            try:
                ptr = int(esf_val)
            except (gdb.error, gdb.MemoryError):
                ptr = 0

            if ptr != 0:
                try:
                    pc = int(esf_val["basic"]["pc"]) & 0xFFFFFFFF
                    return frame, pc
                except (gdb.error, gdb.MemoryError, KeyError):
                    pass

        try:
            frame = frame.older()
        except gdb.error:
            break

    return None, None

frame, esf_pc = _find_esf()

if frame is None:
    print("  No valid exception stack frame (esf) found")
else:
    frame.select()
    gdb.execute("set $esf_pc = 0x%08X" % esf_pc)
    print("ESF faulting PC: 0x%08X" % esf_pc)

    # Confirm the PC is in readable memory before disassembling.
    try:
        gdb.selected_inferior().read_memory(esf_pc, 4)
        gdb.execute("info line *$esf_pc")
        gdb.execute("x/i $esf_pc")
    except gdb.MemoryError:
        print("  Faulting PC is not in accessible memory")
end
end

define stackInfo
    printf "=== Additional System Information ===\n"

    set $mode = ($cpsr & 0x1F)
    if $mode == 0x17
        if $abort_kind == 0
            printf "Unknown Abort mode\n"
        end
        if $abort_kind == 1
            printf "In Data Abort mode\n"
        end
        if $abort_kind == 2
            printf "In Prefetch Abort mode\n"
        end
        if $abort_kind == 3
            printf "In Undefined mode\n"
        end

        esfInfo
    else
        if $mode == 0x1B
            printf "In Undefined mode\n"
            esfInfo
        else
            printf "Not in an abort/undef handler (mode 0x%02X)\n", $mode
            printf "Current PC: 0x%08X\n", $pc
        end
    end

    printf "Current SP: 0x%08X\n", $sp

    printf "Stack Trace:\n"
    backtrace

    printf "Registers:\n"
    info registers
end

printf "=== ARM Cortex-A Fault Status Analysis ===\n"
printf "==========================================\n\n"

detectAbortKind
faultStatusRegisters
controlRegisters
stackInfo

printf "\n==========================================\n"
