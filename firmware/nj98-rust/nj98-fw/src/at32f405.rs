//! Clean-room bare-metal AT32F405 peripheral drivers verified against the NJ98-CP V4S PCB & v4.11 dump.
//!
//! Hardware pinout (NJ98-CP V4S):
//! - Analog Hall inputs (ADC1 16-channel regular sequence):
//!     Ranks 0..3:  PC0..PC3 (ADC ch 10..13)
//!     Ranks 4..11: PA0..PA7 (ADC ch 0..7)
//!     Ranks 12..13: PC4..PC5 (ADC ch 14..15)
//!     Ranks 14..15: PB0..PB1 (ADC ch 8..9)
//! - 74HC4051 7-bank analog mux select: PB7 (A), PB8 (B), PB9 (C)
//! - Hall sensor & RGB power rail enables: PB13 (HIGH), PC6 (HIGH)
//! - WS2812B LED data (SPI2 MOSI, AF5, DMA1_CH1 DMAMUX req 13): PA10
//! - Rotary encoder: PC12 (A), PC11 (B), PC10 (push switch, active-low)
//! - USB 2.0 High-Speed (480 Mbps): OTGHS1 (`0x4004_0000`) internal HS PHY
//! - Mask ROM DFU bootloader (`2e3c:df11`): `0x1FFF_A400`

use core::ptr::{read_volatile, write_volatile};

// ---- Base addresses (AT32F405 Reference Manual) ----
pub const CRM_BASE: usize = 0x4002_3800;
pub const FLASH_BASE: usize = 0x4002_3C00;
pub const GPIOA_BASE: usize = 0x4002_0000;
pub const GPIOB_BASE: usize = 0x4002_0400;
pub const GPIOC_BASE: usize = 0x4002_0800;
pub const DMA1_BASE: usize = 0x4002_6000;
pub const ADC1_BASE: usize = 0x4001_2000;
pub const SPI2_BASE: usize = 0x4000_3800;
pub const PWC_BASE: usize = 0x4000_7000;
pub const OTGHS1_BASE: usize = 0x4004_0000;

/// AT32F405 20 KiB mask ROM bootloader vector table (`2e3c:df11` USB DFU).
pub const ROM_BOOTLOADER_BASE: u32 = 0x1FFF_A400;

/// Core clock after PLL lock: 216 MHz (HEXT 12 MHz / MS=1 * NS=72 / FP=4).
pub const SYSCLK_HZ: u32 = 216_000_000;

/// Exact NJ98-CP V4S 16-channel ADC1 regular sequence (ranks 1..16).
pub const ADC1_RANK_CHANNELS: [u8; 16] = [10, 11, 12, 13, 0, 1, 2, 3, 4, 5, 6, 7, 14, 15, 8, 9];

#[inline(always)]
pub unsafe fn rd(addr: usize) -> u32 {
    unsafe { read_volatile(addr as *const u32) }
}

#[inline(always)]
pub unsafe fn wr(addr: usize, val: u32) {
    unsafe { write_volatile(addr as *mut u32, val) }
}

#[inline(always)]
pub unsafe fn modify(addr: usize, clear: u32, set: u32) {
    unsafe {
        let v = (read_volatile(addr as *const u32) & !clear) | set;
        write_volatile(addr as *mut u32, v);
    }
}

/// Enable Cortex-M4F FPU (`CP10`/`CP11` full access) and DWT cycle counter (`CYCCNT`).
pub fn enable_fpu_and_dwt() {
    unsafe {
        // SCB->CPACR |= 0xF << 20
        modify(0xE000_ED88, 0, 0x00F0_0000);
        cortex_m::asm::dsb();
        cortex_m::asm::isb();
        // DEMCR->TRCENA = 1, DWT->CYCCNT = 0, DWT->CTRL->CYCCNTENA = 1
        modify(0xE000_EDFC, 0, 1 << 24);
        wr(0xE000_1004, 0);
        modify(0xE000_1000, 0, 1);
    }
}

/// Read free-running 216 MHz DWT cycle counter (1 cycle = 4.63 ns).
#[inline(always)]
pub fn cycles() -> u32 {
    unsafe { rd(0xE000_1004) }
}

/// Busy-wait a precise number of microseconds using hardware DWT `CYCCNT`.
#[inline]
pub fn delay_us(us: u32) {
    let start = cycles();
    let ticks = us.saturating_mul(SYSCLK_HZ / 1_000_000);
    while cycles().wrapping_sub(start) < ticks {}
}

/// Configure AT32F405 clocks to 216 MHz (AHB=216 MHz, APB1=108 MHz, APB2=108 MHz) + PLLU + peripheral clocks.
/// Sequence & bit positions verified directly against NJ98-CP V4S stock v4.11 (`0x08017F94`, `0x0801BBA0`, `0x080172C8`).
pub fn init_clocks_216mhz() {
    unsafe {
        // 0. Exact stock crm_reset() (`0x08017F94`): vendor IAP boots us with SYSCLK ALREADY on 216 MHz PLL.
        // AT32F405 hardware locks PLLEN=1 while SCLKSEL==PLL, so we MUST step down to HICK before touching PLL!
        modify(CRM_BASE + 0xA4, 0, 0x30); // CRM_MISC2 auto step-mode ON
        modify(CRM_BASE + 0x00, 0, 1);    // HICKEN = 1
        while (rd(CRM_BASE + 0x00) & 2) == 0 {}
        modify(CRM_BASE + 0x08, 0x3, 0);  // SCLKSEL = HICK
        while ((rd(CRM_BASE + 0x08) >> 2) & 0x3) != 0 {}
        wr(CRM_BASE + 0x08, 0x4000_0000);
        modify(CRM_BASE + 0x00, 0x010D_0000, 0); // PLLEN=0, HEXTEN=0, HEXTBYPS=0, CFDEN=0
        while (rd(CRM_BASE + 0x00) & (1 << 25)) != 0 {}
        wr(CRM_BASE + 0x04, 0x0000_07C1); // reset CRM_PLLCFG (clears PLLU_EN)
        modify(CRM_BASE + 0xA4, 0x30, 0); // auto step-mode OFF

        // Flash PSR (0x4002_3C00): 0x156 = 6 wait states + PFT_EN + PFT_EN2 + NZW_BST (exact v4.11 value).
        wr(FLASH_BASE + 0x00, 0x156);

        // Enable PWC clock (CRM_APB1EN bit 28) and raise core LDO to 1.3 V (PWC_LDOOV bits [1:0] = 0b11) for 216 MHz.
        modify(CRM_BASE + 0x40, 0, 1 << 28);
        modify(PWC_BASE + 0x10, 0, 0x3);

        // Enable HEXT (12 MHz crystal on NJ98-CP V4S) and wait for HEXTSTBL (CRM_CTRL bit 17).
        modify(CRM_BASE + 0x00, 0, 1 << 16);
        let mut timeout = 400_000u32;
        while (rd(CRM_BASE + 0x00) & (1 << 17)) == 0 && timeout > 0 {
            timeout -= 1;
        }
        let use_hext = (rd(CRM_BASE + 0x00) & (1 << 17)) != 0;

        // AT32F405 CRM_PLLCFG (0x4002_3804) bit layout (verified from stock 0x08017F28..0x08017F90):
        //   [3:0]   PLL_MS  = 1
        //   [14:6]  PLL_NS  = 72 (HEXT 12 MHz -> 864 MHz VCO) or 108 (HICK 8 MHz fallback)
        //   [19:16] PLL_FP  = 2 (/4 -> 216 MHz SYSCLK)
        //   [22:20] PLL_FU  = 5 (PLLU divider -> 48 MHz USB clock, exact v4.11 value)
        //   [29]    PLLU_EN = enabled after main PLL locks
        //   [30]    PLL_RCS = 1 for HEXT, 0 for HICK
        let (ms, ns, rcs) = if use_hext { (1u32, 72u32, 1u32 << 30) } else { (1u32, 108u32, 0u32) };
        let pllcfg = (ms & 0xF) | ((ns & 0x1FF) << 6) | (2u32 << 16) | (5u32 << 20) | rcs;
        wr(CRM_BASE + 0x04, pllcfg);

        // Enable main PLL and wait for PLLSTBL (CRM_CTRL bit 25).
        modify(CRM_BASE + 0x00, 0, 1 << 24);
        while (rd(CRM_BASE + 0x00) & (1 << 25)) == 0 {}

        // CRM_CFG (0x08): AHB=/1 (bits [7:4]=0), APB1=/2 (bits [12:10]=0b100 -> 108 MHz), APB2=/2 (bits [15:13]=0b100 -> 108 MHz).
        modify(CRM_BASE + 0x08, (0xF << 4) | (0x7 << 10) | (0x7 << 13), (0x4 << 10) | (0x4 << 13));

        // Enable auto step-mode (CRM_MISC2 at 0x4002_38A4, bits [5:4] = 0x30) while switching SYSCLK to PLL.
        modify(CRM_BASE + 0xA4, 0, 0x30);
        modify(CRM_BASE + 0x08, 0x3, 0x2);
        while ((rd(CRM_BASE + 0x08) >> 2) & 0x3) != 0x2 {}
        modify(CRM_BASE + 0xA4, 0x30, 0);

        // Enable PLLU output (CRM_PLLCFG bit 29) and wait for PLLUSTBL (CRM_CTRL bit 26),
        // then select PLLU as USB clock source (CRM_MISC2 bit 10 = 0), matching stock 0x080172E4.
        modify(CRM_BASE + 0x04, 0, 1 << 29);
        while (rd(CRM_BASE + 0x00) & (1 << 26)) == 0 {}
        modify(CRM_BASE + 0xA4, 1 << 10, 0);

        // Enable peripheral clocks:
        // AHB1 (0x30): GPIOA(0), GPIOB(1), GPIOC(2), DMA1(22), OTGHS1(29)
        modify(CRM_BASE + 0x30, 0, (1 << 0) | (1 << 1) | (1 << 2) | (1 << 22) | (1 << 29));
        // APB1 (0x40): SPI2(14), PWC(28)
        modify(CRM_BASE + 0x40, 0, (1 << 14) | (1 << 28));
        // APB2 (0x44): ADC1(8)
        modify(CRM_BASE + 0x44, 0, 1 << 8);
    }
}

/// Configure a single GPIO pin mode (`0=in, 1=out, 2=af, 3=analog`), pull (`0=none, 1=up, 2=down`),
/// drive strength (`0..3`), and optional alternate function (`0..15`).
pub fn gpio_config(port: usize, pin: u8, mode: u32, pull: u32, af: Option<u32>) {
    let shift2 = (pin as u32) * 2;
    unsafe {
        // CFGR (0x00): 2 bits/pin
        modify(port + 0x00, 0x3 << shift2, (mode & 0x3) << shift2);
        // ODRVR (0x08): strong drive for outputs/AF
        modify(port + 0x08, 0x3 << shift2, 0x3 << shift2);
        // PULL (0x0C): 2 bits/pin
        modify(port + 0x0C, 0x3 << shift2, (pull & 0x3) << shift2);
        if let Some(mux) = af {
            let reg = if pin < 8 { port + 0x20 } else { port + 0x24 };
            let shift4 = ((pin & 7) as u32) * 4;
            modify(reg, 0xF << shift4, (mux & 0xF) << shift4);
        }
    }
}

/// Configure all NJ98-CP V4S board GPIOs (analog inputs, 74HC4051 mux, power rails, SPI2, encoder).
pub fn init_board_gpios() {
    // 16 ADC1 analog inputs: PA0..PA7, PB0..PB1, PC0..PC5
    for p in 0..8 {
        gpio_config(GPIOA_BASE, p, 3, 0, None);
    }
    gpio_config(GPIOB_BASE, 0, 3, 0, None);
    gpio_config(GPIOB_BASE, 1, 3, 0, None);
    for p in 0..6 {
        gpio_config(GPIOC_BASE, p, 3, 0, None);
    }

    // 74HC4051 7-bank mux select pins: PB7 (A), PB8 (B), PB9 (C)
    gpio_config(GPIOB_BASE, 7, 1, 0, None);
    gpio_config(GPIOB_BASE, 8, 1, 0, None);
    gpio_config(GPIOB_BASE, 9, 1, 0, None);

    // Hall sensor + WS2812B LED power rail enables (exact wired boot sequence from stock 0x08019F6E & 0x08019766):
    // PB6 HIGH, PB12 LOW, PC14 HIGH (Hall sensors!), PC6 HIGH, PB13 HIGH (WS2812B LEDs).
    gpio_config(GPIOB_BASE, 6, 1, 0, None);
    gpio_config(GPIOB_BASE, 12, 1, 0, None);
    gpio_config(GPIOB_BASE, 13, 1, 0, None);
    gpio_config(GPIOC_BASE, 6, 1, 0, None);
    gpio_config(GPIOC_BASE, 14, 1, 0, None);
    unsafe {
        wr(GPIOB_BASE + 0x18, 1 << 6);  // PB6 HIGH
        delay_us(10_000);
        wr(GPIOB_BASE + 0x28, 1 << 12); // PB12 LOW
        delay_us(10_000);
        wr(GPIOC_BASE + 0x18, (1 << 14) | (1 << 6)); // PC14 HIGH + PC6 HIGH (Hall rail ON)
        wr(GPIOB_BASE + 0x18, 1 << 13);              // PB13 HIGH (LED rail ON)
        delay_us(10_000);
    }

    // WS2812B SPI2 MOSI: PA10 AF5 (verified from stock 0x0801ADF2)
    gpio_config(GPIOA_BASE, 10, 2, 0, Some(5));

    // Rotary encoder: PC12 (A), PC11 (B), PC10 (push switch, active-low) with pull-ups
    gpio_config(GPIOC_BASE, 10, 0, 1, None);
    gpio_config(GPIOC_BASE, 11, 0, 1, None);
    gpio_config(GPIOC_BASE, 12, 0, 1, None);
}

/// Exact NJ98-CP V4S 7-bank `[PB9, PB8, PB7]` mux patterns (verified from stock `0x08015A54..0x08015B48`).
const BANK_MUX_BITS: [u8; 7] = [0b110, 0b000, 0b100, 0b010, 0b001, 0b011, 0b111];

/// Select 74HC4051 mux bank `0..7` atomically via `GPIOB->SCR` (`PB7`, `PB8`, `PB9`).
#[inline(always)]
pub fn select_mux_bank(bank: u8) {
    let bits = BANK_MUX_BITS[(bank as usize).min(6)] as u32;
    let set = bits << 7;
    let clr = (!bits & 0x7) << (7 + 16);
    unsafe {
        wr(GPIOB_BASE + 0x18, set | clr);
    }
}

/// Read rotary encoder `(ab, btn_pressed)` from `GPIOC->IDT` (`PC12=A, PC11=B, PC10=btn active-low`).
#[inline(always)]
pub fn read_encoder_pins() -> (u8, bool) {
    let idt = unsafe { rd(GPIOC_BASE + 0x10) };
    let a = ((idt >> 12) & 1) as u8;
    let b = ((idt >> 11) & 1) as u8;
    let btn_pressed = ((idt >> 10) & 1) == 0;
    ((b << 1) | a, btn_pressed)
}

/// Initialize ADC1 + DMA1 Channel 6 (`0x4002_606C`, `DMAMUX` CH6 at `0x4002_6118` = req 5)
/// for fast 16-channel regular bank scans (matched to stock v4.11 `0x08016D80..0x08016FFE`).
pub fn init_adc1_dma() {
    unsafe {
        // Enable DMAMUX on DMA1 (DMA1_MUXSEL = DMA1_BASE + 0x100, bit 0 = 1)
        modify(DMA1_BASE + 0x100, 0, 1);
        // DMAMUX CH6 (0x4002_6118) = req ID 5 (ADC1)
        wr(DMA1_BASE + 0x118, 5);

        // ADC common clock divider (ADC_CCTRL = 0x4001_2304, bits [19:16] = 0, exact v4.11 value).
        modify(ADC1_BASE + 0x304, 0xF << 16, 0);

        // Configure ADC1: scan mode (CTRL1 bit 8 = 1), software trigger (EXTSEL = 0b111 << 17),
        // DMA enable (CTRL2 bit 8 = 1), OCVT trig enable (CTRL2 bit 20 = 1).
        wr(ADC1_BASE + 0x04, 1 << 8); // CTRL1: SQEN (scan mode)
        wr(ADC1_BASE + 0x08, (1 << 8) | (0x7 << 17) | (1 << 20)); // CTRL2: OCDMAEN + SW trigger

        // Sample time = 1 (7.5 ADC cycles) for all 16 channels (SPT1: ch10..17, SPT2: ch0..9)
        let mut spt1 = 0u32;
        let mut spt2 = 0u32;
        for &ch in &ADC1_RANK_CHANNELS {
            if ch < 10 {
                spt2 |= 1u32 << (ch * 3);
            } else {
                spt1 |= 1u32 << ((ch - 10) * 3);
            }
        }
        wr(ADC1_BASE + 0x0C, spt1);
        wr(ADC1_BASE + 0x10, spt2);

        // Regular sequence length = 16 (OSQ1 bits [23:20] = 15) + 16 channel ranks
        let mut osq1 = 15u32 << 20;
        let mut osq2 = 0u32;
        let mut osq3 = 0u32;
        for (rank, &ch) in ADC1_RANK_CHANNELS.iter().enumerate() {
            let c = (ch as u32) & 0x1F;
            if rank < 6 {
                osq3 |= c << (rank * 5);
            } else if rank < 12 {
                osq2 |= c << ((rank - 6) * 5);
            } else {
                osq1 |= c << ((rank - 12) * 5);
            }
        }
        wr(ADC1_BASE + 0x2C, osq1);
        wr(ADC1_BASE + 0x30, osq2);
        wr(ADC1_BASE + 0x34, osq3);

        // Enable ADC1 (CTRL2 bit 0 = 1), reset calibration (bit 3), run calibration (bit 2).
        modify(ADC1_BASE + 0x08, 0, 1);
        delay_us(20);
        modify(ADC1_BASE + 0x08, 0, 1 << 3);
        let mut guard = 200_000u32;
        while (rd(ADC1_BASE + 0x08) & (1 << 3)) != 0 && guard > 0 {
            guard -= 1;
        }
        modify(ADC1_BASE + 0x08, 0, 1 << 2);
        guard = 200_000;
        while (rd(ADC1_BASE + 0x08) & (1 << 2)) != 0 && guard > 0 {
            guard -= 1;
        }
    }
}

/// Capture all 7 mux banks × 16 ADC channels = 112 samples into `dma_frame` via ADC1 + DMA1_CH6 (`0x4002_606C`).
/// Takes ~65 µs total (~4 µs mux settle + ~5 µs 16-ch DMA burst per bank), leaving ~60 µs headroom in 125 µs (8 kHz)!
pub fn scan_all_7_banks(dma_frame: &mut [u16; 112]) {
    // AT32F405 DMA1 channel stride is 0x14: CH1=0x08, CH2=0x1C, CH3=0x30, CH4=0x44, CH5=0x58, CH6=0x6C.
    let ch6 = DMA1_BASE + 0x6C;
    for bank in 0..7usize {
        select_mux_bank(bank as u8);
        // Short 4 µs analog settling for the 74HC4051 mux before sampling.
        delay_us(4);
        unsafe {
            // Disable CH6, clear CH6 interrupt flags (DMA1_CLR bits 20..23 = 0xF << 20).
            wr(ch6 + 0x00, 0);
            wr(DMA1_BASE + 0x04, 0xF << 20);
            wr(ch6 + 0x04, 16); // 16 half-words
            wr(ch6 + 0x08, (ADC1_BASE + 0x4C) as u32); // ADC1->ODT
            wr(ch6 + 0x0C, dma_frame.as_mut_ptr().add(bank * 16) as u32);
            // CTRL: CHEN(0) | MINCM(7) | PWIDTH=16b(8) | MWIDTH=16b(10) | VERY_HIGH(12..13)
            wr(ch6 + 0x00, (1 << 0) | (1 << 7) | (1 << 8) | (1 << 10) | (3 << 12));

            // Clear ADC1 status & trigger software regular sequence conversion (OCSWT = bit 22).
            wr(ADC1_BASE + 0x00, 0);
            modify(ADC1_BASE + 0x08, 0, 1 << 22);

            // Wait for DMA1_CH6 Full Transfer Complete (DMA1_STS bit 21 = FDTF6).
            let mut guard = 20_000u32;
            while (rd(DMA1_BASE + 0x00) & (1 << 21)) == 0 && guard > 0 {
                guard -= 1;
            }
            wr(ch6 + 0x00, 0);
            wr(DMA1_BASE + 0x04, 0xF << 20);
        }
    }
}

/// Initialize SPI2 (`0x4000_3800`) + DMA1 Channel 1 (`DMAMUX` req 13) for 6.75 MHz WS2812B DMA.
pub fn init_spi2_ws2812() {
    unsafe {
        modify(DMA1_BASE + 0x100, 0, 1); // DMAMUX enable
        wr(DMA1_BASE + 0x104, 13);       // DMAMUX CH1 = SPI2_TX (0x0D)

        // SPI2_CTRL1 (0x00): MSTEN(2) | MDIV=/16 (3 << 3 => 108/16 = 6.75 MHz) | SWCSEN(9) | SWCSIL(8) | SLBEN(15) | SLBTD(14) | SPIEN(6)
        wr(SPI2_BASE + 0x00, (1 << 2) | (3 << 3) | (1 << 8) | (1 << 9) | (1 << 14) | (1 << 15));
        // SPI2_CTRL2 (0x04): DMATEN(1)
        wr(SPI2_BASE + 0x04, 1 << 1);
        // Enable SPI2
        modify(SPI2_BASE + 0x00, 0, 1 << 6);
    }
}

/// Start a non-blocking DMA1_CH1 transfer of the 2352-byte WS2812B buffer out `PA10` (SPI2 MOSI).
pub fn start_ws2812_dma(buf_ptr: *const u8, byte_len: usize) {
    let ch1 = DMA1_BASE + 0x08;
    unsafe {
        // Skip if previous DMA frame is still clocking out.
        if (rd(ch1 + 0x00) & 1) != 0 && (rd(DMA1_BASE + 0x00) & (1 << 1)) == 0 {
            return;
        }
        wr(ch1 + 0x00, 0);
        wr(DMA1_BASE + 0x04, 0xF); // clear CH1 flags
        wr(ch1 + 0x04, byte_len as u32);
        wr(ch1 + 0x08, (SPI2_BASE + 0x0C) as u32); // SPI2->DT
        wr(ch1 + 0x0C, buf_ptr as u32);
        // CTRL: CHEN(0) | DTD=mem->periph(4) | MINCM(7) | HIGH priority(13)
        wr(ch1 + 0x00, (1 << 0) | (1 << 4) | (1 << 7) | (2 << 12));
    }
}

/// Early boot hardware rescue: call at the very top of `main()` before PLL, USB, ADC, or SPI init.
///
/// Holding the rotary encoder push switch (`PC10`, active-low) while plugging in USB-C jumps
/// immediately into the AT32F405 mask ROM USB DFU bootloader (`0x1FFF_A400`, `2e3c:df11`).
/// Because this runs before any peripheral or clock bring-up, a broken USB/keymap build can
/// always be recovered without opening the keyboard case.
pub fn check_knob_dfu_rescue() {
    unsafe {
        // Enable GPIOC clock only (CRM_AHBEN bit 2).
        modify(CRM_BASE + 0x30, 0, 1 << 2);
    }
    gpio_config(GPIOC_BASE, 10, 0, 1, None); // PC10 input + internal pull-up

    // Let internal pull-up settle (~40..150 us on HICK before PLL).
    for _ in 0..2_000 {
        cortex_m::asm::nop();
    }

    // Require 32 consecutive active-low reads (~2..6 ms debounce) so noise cannot falsely trigger DFU.
    for _ in 0..32 {
        let idt = unsafe { rd(GPIOC_BASE + 0x10) };
        if ((idt >> 10) & 1) != 0 {
            return;
        }
        for _ in 0..2_000 {
            cortex_m::asm::nop();
        }
    }

    enter_rom_dfu();
}

/// Safely reboot into the AT32F405 mask ROM USB DFU bootloader (`0x1FFF_A400`, VID:PID `2e3c:df11`).
pub fn enter_rom_dfu() -> ! {
    cortex_m::interrupt::disable();
    unsafe {
        // 1. If OTGHS1 clock is active, soft-disconnect USB so the host sees clean DFU re-enumeration.
        // Skip touching OTGHS1 when called from early boot rescue before clocks/USB were enabled.
        if (rd(CRM_BASE + 0x30) & (1 << 29)) != 0 {
            modify(OTGHS1_BASE + 0x804, 0, 1 << 1); // DCTL.SFTDISCON = 1
            delay_us(50_000);
        }

        // 2. Disable SysTick & clear pending NVIC interrupts.
        wr(0xE000_E010, 0);
        for i in 0..8 {
            wr(0xE000_E180 + i * 4, 0xFFFF_FFFF); // ICER
            wr(0xE000_E280 + i * 4, 0xFFFF_FFFF); // ICPR
        }

        // 3. Reset clocks back to internal HICK (with auto-step mode) and gate app peripherals so ROM DFU starts clean.
        modify(CRM_BASE + 0xA4, 0, 0x30); // CRM_MISC2 auto step-mode ON
        modify(CRM_BASE + 0x00, 0, 1);    // HICKEN = 1
        while (rd(CRM_BASE + 0x00) & 2) == 0 {}
        modify(CRM_BASE + 0x08, 0x3, 0);  // SCLKSEL = HICK
        while ((rd(CRM_BASE + 0x08) >> 2) & 0x3) != 0 {}
        modify(CRM_BASE + 0x04, 1 << 29, 0); // PLLU_EN=0
        modify(CRM_BASE + 0x00, (1 << 16) | (1 << 24), 0); // HEXTEN=0, PLLEN=0
        modify(CRM_BASE + 0xA4, 0x30, 0); // auto step-mode OFF
        modify(CRM_BASE + 0x30, (1 << 0) | (1 << 1) | (1 << 2) | (1 << 22) | (1 << 29), 0);
        modify(CRM_BASE + 0x40, 1 << 14, 0);
        modify(CRM_BASE + 0x44, 1 << 8, 0);

        // 4. Point VTOR to AT32F405 ROM bootloader (`0x1FFF_A400`) and jump!
        wr(0xE000_ED08, ROM_BOOTLOADER_BASE);
        let sp = rd(ROM_BOOTLOADER_BASE as usize);
        let reset = rd((ROM_BOOTLOADER_BASE + 4) as usize);
        cortex_m::asm::dsb();
        cortex_m::asm::isb();
        core::arch::asm!(
            "msr msp, {sp}",
            "bx {reset}",
            sp = in(reg) sp,
            reset = in(reg) reset,
            options(noreturn)
        );
    }
}
