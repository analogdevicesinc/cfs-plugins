# GIC base addresses for Alif E8 ARM Cortex-A32 core
# GIC Distributor 
set $GICD_BASE = 0x1C010000
# GIC CPU interface
set $GICC_BASE = 0x1C02F000

# Distributor registers
set $GICD_CTLR      = $GICD_BASE + 0x000
set $GICD_TYPER     = $GICD_BASE + 0x004
# one bit per IRQ, 32 IRQs/reg
set $GICD_ISENABLER = $GICD_BASE + 0x100
set $GICD_ISPENDR   = $GICD_BASE + 0x200
set $GICD_ISACTIVER = $GICD_BASE + 0x300

# CPU interface registers
set $GICC_CTLR = $GICC_BASE + 0x000
set $GICC_PMR  = $GICC_BASE + 0x004
# highest priority pending
set $GICC_HPPIR= $GICC_BASE + 0x018

# Print enabled/pending/active IRQ IDs by walking GIC bits
define gic_scan
    if $argc != 2
        printf "gic_scan needs: <reg_base> <num_irq_ids>\n"
    else
        set $rbase = $arg0
        set $nirqids = $arg1
        # how many 32b GIC register words are needed to cover $nirqids interrupt
        # IDs, rounding up
        set $nregs = ($nirqids + 31) / 32
        set $r = 0
        while $r < $nregs
            set $val = {unsigned int}($rbase + $r * 4)
            if $val != 0
                set $bit = 0
                while $bit < 32
                    if ($val & (1 << $bit)) != 0
                        set $irq = $r * 32 + $bit
                        if $irq < $nirqids
                            printf "  IRQ %d\n", $irq
                        end
                    end
                    set $bit = $bit + 1
                end
            end
            set $r = $r + 1
        end
    end
end

printf "=== Cortex-A (AArch32) Interrupt Status ===\n"
printf "===========================================\n\n"

set $typer   = {unsigned int}$GICD_TYPER
# GICD_TYPER[4:0] encodes the number of 32-bit interrupt register words minus 1
set $itlines = ($typer & 0x1F) + 1
set $irqids = $itlines * 32
# GICv2 reserves interrupt IDs 1020-1023 for special interrupt values
if $irqids > 1020
    set $irqids = 1020
end
printf "GICD_TYPER: 0x%08X -> %d register words (%d interrupt IDs)\n", \
       $typer, $itlines, $irqids


# PMR - priority mask register. Only interrupts with a higher priority than the
# value in this register are signalled to the PE
printf "\nGICD_CTLR: 0x%08X   GICC_CTLR: 0x%08X   PMR: 0x%08X\n", \
       {unsigned int}$GICD_CTLR, {unsigned int}$GICC_CTLR, \
       {unsigned int}$GICC_PMR

printf "\n--- Enabled IRQs (GICD_ISENABLER) ---\n"
gic_scan $GICD_ISENABLER $irqids

printf "\n--- Pending IRQs (GICD_ISPENDR) ---\n"
gic_scan $GICD_ISPENDR $irqids

printf "\n--- Active IRQs (GICD_ISACTIVER) ---\n"
gic_scan $GICD_ISACTIVER $irqids

# Highest priority pending (no side effects, unlike GICC_IAR)
set $hppir = {unsigned int}$GICC_HPPIR & 0x3FF
printf "\nHighest priority pending IRQ (GICC_HPPIR): %d", $hppir
if $hppir == 1023
    printf " (none)\n"
else
    printf "\n"
end

# -----------------------------------------------------
# Cortex-A vector table: SCTLR.V selects low or high vectors
# -----------------------------------------------------
set $sctlr = $SCTLR
set $vector_base = $VBAR
# SCTLR[13] - Vectors bit. This bit selects the base address of the exception
# vectors for exceptions taken to a PE mode other than Monitor mode or Hyp mode.
# 0 - normal exception vectors. Base address is held in VBAR
# 1 - high exception vectors, base address is 0xFFFF0000. This cannot be remapped
if ($sctlr & (1 << 13)) != 0
    set $vector_base = 0xFFFF0000
end
printf "\n=== Exception Vectors ===\n"
printf "SCTLR: 0x%08X (V=%d)\n", $sctlr, ($sctlr >> 13) & 1
printf "Active vector base: 0x%08X\n", $vector_base
printf "Vector table (8 entries: Reset, Undef, SVC, PAbort, DAbort, -, IRQ, FIQ):\n"
x/8i $vector_base
