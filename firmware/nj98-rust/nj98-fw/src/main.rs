//! Clean-room bare-metal AT32F405 Rust firmware entry point for Keydous NJ98-CP V4S.
//!
//! Architecture:
//! - Vendor IAP header `"AT32F405 8KMKB  "` placed at `0x0800_5000`; vector table at `0x0800_5200`.
//! - 216 MHz Cortex-M4F + hardware FPU + DWT cycle counter.
//! - Deterministic 8 kHz (125 µs) Hall-effect 7-bank × 16-ch ADC1+DMA scan -> DOD SoA DSP ->
//!   Continuous Rapid Trigger / DKS / Rappy Snappy -> O(active) bitset keymap -> USB HS 8 kHz reports.
//! - 125 Hz (8 ms) FPU Wooting RGB shader engine -> 6×`u32`/LED WS2812B encoder -> non-blocking SPI2+DMA.
//! - Full VIA v12 + Keychron/Lodestone `0xA7`/`0xA8`/`0xA9`/`0xAC` (safe ROM DFU jump)/`0xAD` (live RGB stream).

#![no_std]
#![no_main]

mod at32f405;
mod storage;
mod usb_hs;

use core::panic::PanicInfo;
use cortex_m_rt::entry;

use nj98_core::board::{DMA_FRAME_LEN, KEY_COUNT};
use nj98_core::keymap::KeyAction;
use nj98_core::protocol::{KeyboardCore, REPORT_SIZE};
use nj98_core::rgb::{WS2812_SPI_BYTES, WS2812_SPI_WORDS};

use crate::at32f405::{cycles, SYSCLK_HZ};
use crate::usb_hs::UsbHsDevice;

/// 512-byte application header required by the NJ98-CP V4S vendor IAP bootloader at `0x0800_5000`.
#[unsafe(link_section = ".app_header")]
#[used]
pub static APP_HEADER: [u8; 512] = {
    let mut hdr = [0xFFu8; 512];
    let magic = b"AT32F405 8KMKB  ";
    let mut i = 0;
    while i < magic.len() {
        hdr[i] = magic[i];
        i += 1;
    }
    hdr
};

/// 4-byte-aligned WS2812B SPI2 DMA transmit buffer (588 × `u32` = 2352 bytes).
#[repr(align(4))]
struct AlignedSpiBuf([u32; WS2812_SPI_WORDS]);

static mut SPI_DMA_BUF: AlignedSpiBuf = AlignedSpiBuf([0xC0C0_C0C0; WS2812_SPI_WORDS]);

// Exact 112-entry AT32F405 IRQ vector table (16 exceptions + 112 IRQs = 512 B = 0x200,
// matching the vendor IAP bootloader's 512-byte-aligned entry at `0x0800_5200`).
unsafe extern "C" {
    fn DefaultHandler();
}

#[unsafe(link_section = ".vector_table.interrupts")]
#[used]
pub static __INTERRUPTS: [unsafe extern "C" fn(); 112] = [DefaultHandler; 112];

#[entry]
fn main() -> ! {
    // 1. Relocate VTOR to app vector table (`0x0800_5200`) and check hardware DFU rescue FIRST:
    // holding the rotary knob button (PC10) on plug-in jumps straight to mask ROM DFU (`2e3c:df11`)
    // before PLL, USB, ADC, or SPI are touched.
    unsafe {
        at32f405::wr(0xE000_ED08, 0x0800_5200);
    }
    at32f405::check_knob_dfu_rescue();

    at32f405::enable_fpu_and_dwt();
    at32f405::init_clocks_216mhz();
    at32f405::init_board_gpios();
    at32f405::init_adc1_dma();
    at32f405::init_spi2_ws2812();

    // 2. Initialize keyboard core & load read-only stock calibration + Rust NVM settings.
    let mut core = KeyboardCore::new();
    storage::load_on_boot(&mut core);

    let mut usb = UsbHsDevice::new();
    usb.init();

    // 3. Deterministic 8 kHz scan loop (125 µs = 27,000 cycles @ 216 MHz) + 125 Hz RGB (every 64th scan).
    const SCAN_CYCLES: u32 = SYSCLK_HZ / 8_000; // 27,000 cycles = 125 µs
    const NVM_DEBOUNCE_MS: u32 = 250;
    let mut next_scan_cyc = cycles();
    let mut scan_counter = 0u32;
    let mut uptime_ms = 0u32;
    let mut nvm_dirty = false;
    let mut nvm_dirty_since_ms = 0u32;

    let mut dma_frame = [0u16; DMA_FRAME_LEN];
    let mut travel_norm = [0.0f32; KEY_COUNT];
    let mut hid_reply = [0u8; REPORT_SIZE];

    loop {
        // Pump USB HS continuously while waiting for the next 125 µs scan slot.
        usb.poll();
        if let Some(req) = usb.take_raw_hid_out() {
            let (should_reply, fx) = core.handle_raw_hid(&req, uptime_ms, &mut hid_reply);
            if should_reply {
                let _ = usb.send_raw_hid_in(&hid_reply);
            }
            if fx.save_nvm {
                nvm_dirty = true;
                nvm_dirty_since_ms = uptime_ms;
            }
            if fx.enter_bootloader {
                if nvm_dirty {
                    storage::save_nvm(&core);
                }
                // Give host 10 ms to read our ACK before dropping off USB into ROM DFU.
                let t0 = cycles();
                while cycles().wrapping_sub(t0) < SYSCLK_HZ / 100 {
                    usb.poll();
                }
                at32f405::enter_rom_dfu();
            }
        }

        // Flush dirty NVM once edits settle for 250 ms so multi-chunk keymap/macro uploads
        // erase and program flash once instead of thrashing mid-transfer.
        if nvm_dirty && uptime_ms.wrapping_sub(nvm_dirty_since_ms) >= NVM_DEBOUNCE_MS {
            storage::save_nvm(&core);
            nvm_dirty = false;
            next_scan_cyc = cycles();
        }

        let now = cycles();
        let elapsed = now.wrapping_sub(next_scan_cyc);
        if elapsed < SCAN_CYCLES {
            continue;
        }
        next_scan_cyc = if elapsed > SCAN_CYCLES * 2 {
            now
        } else {
            next_scan_cyc.wrapping_add(SCAN_CYCLES)
        };
        scan_counter = scan_counter.wrapping_add(1);
        if (scan_counter & 7) == 0 {
            uptime_ms = uptime_ms.wrapping_add(1); // 8 scans = 1.000 ms
        }

        // ---- 8 kHz Hall-Effect Scan + DOD DSP + Keymap + USB HS ----
        at32f405::scan_all_7_banks(&mut dma_frame);
        core.hall.process_dma_frame(&dma_frame);

        let (enc_ab, enc_btn) = at32f405::read_encoder_pins();
        core.keymap.poll_encoder(enc_ab, enc_btn, uptime_ms);

        let kbd = core.keymap.update_bits(
            &core.hall.logical_bits,
            &core.hall.dks_active_keycodes[..core.hall.dks_active_count],
            uptime_ms,
        );

        // Drain keymap side-effect actions (RGB shortcuts, profile switches, Fn+Esc QK_BOOT).
        let (acts, n_acts) = core.keymap.drain_actions();
        for a in acts[..n_acts].iter().flatten() {
            match *a {
                KeyAction::RgbToggle => {
                    core.rgb.enabled = !core.rgb.enabled;
                    nvm_dirty = true;
                    nvm_dirty_since_ms = uptime_ms;
                }
                KeyAction::RgbNextMode => {
                    core.rgb.next_effect();
                    nvm_dirty = true;
                    nvm_dirty_since_ms = uptime_ms;
                }
                KeyAction::RgbPrevMode => {
                    core.rgb.prev_effect();
                    nvm_dirty = true;
                    nvm_dirty_since_ms = uptime_ms;
                }
                KeyAction::RgbHueInc => {
                    core.rgb.color.h = core.rgb.color.h.wrapping_add(12);
                    nvm_dirty = true;
                    nvm_dirty_since_ms = uptime_ms;
                }
                KeyAction::RgbHueDec => {
                    core.rgb.color.h = core.rgb.color.h.wrapping_sub(12);
                    nvm_dirty = true;
                    nvm_dirty_since_ms = uptime_ms;
                }
                KeyAction::RgbSatInc => {
                    core.rgb.color.s = core.rgb.color.s.saturating_add(16);
                    nvm_dirty = true;
                    nvm_dirty_since_ms = uptime_ms;
                }
                KeyAction::RgbSatDec => {
                    core.rgb.color.s = core.rgb.color.s.saturating_sub(16);
                    nvm_dirty = true;
                    nvm_dirty_since_ms = uptime_ms;
                }
                KeyAction::RgbValInc => {
                    core.rgb.brightness = core.rgb.brightness.saturating_add(16);
                    nvm_dirty = true;
                    nvm_dirty_since_ms = uptime_ms;
                }
                KeyAction::RgbValDec => {
                    core.rgb.brightness = core.rgb.brightness.saturating_sub(16);
                    nvm_dirty = true;
                    nvm_dirty_since_ms = uptime_ms;
                }
                KeyAction::RgbSpdInc => {
                    core.rgb.speed = core.rgb.speed.saturating_add(16);
                    nvm_dirty = true;
                    nvm_dirty_since_ms = uptime_ms;
                }
                KeyAction::RgbSpdDec => {
                    core.rgb.speed = core.rgb.speed.saturating_sub(16);
                    nvm_dirty = true;
                    nvm_dirty_since_ms = uptime_ms;
                }
                KeyAction::SelectProfile(p) => {
                    core.hall.active_profile = p;
                    core.hall.mark_dirty();
                    nvm_dirty = true;
                    nvm_dirty_since_ms = uptime_ms;
                }
                KeyAction::EnterBootloader => {
                    if nvm_dirty {
                        storage::save_nvm(&core);
                    }
                    at32f405::enter_rom_dfu();
                }
            }
        }

        // Send USB reports gated by report_rate_divisor (0=8kHz, 1=4kHz, 2=2kHz, 3=1kHz, ...).
        let rate_mask = (1u32 << core.report_rate_divisor.min(6)) - 1;
        if (scan_counter & rate_mask) == 0 {
            usb.send_keyboard_if_changed(&kbd, core.keymap.nkro_enabled);
            if (core.hall.gc_mode & 0x01) != 0 {
                usb.send_gamepad_if_changed(&core.hall.gamepad);
            }
        }

        // ---- 125 Hz (8 ms = every 64th scan) FPU Wooting RGB Shader + Non-blocking SPI2 DMA ----
        if (scan_counter & 63) == 0 {
            core.rgb.host_leds = usb.host_leds;
            core.hall.fill_travel_norm(&mut travel_norm);
            core.rgb.step_bits(0.008, &travel_norm, &core.hall.logical_bits);
            unsafe {
                let buf = &mut *core::ptr::addr_of_mut!(SPI_DMA_BUF);
                core.rgb.encode_ws2812_spi_words(&mut buf.0);
                at32f405::start_ws2812_dma(buf.0.as_ptr() as *const u8, WS2812_SPI_BYTES);
            }
        }
    }
}

#[panic_handler]
fn panic(_info: &PanicInfo) -> ! {
    // On an unexpected panic, safely drop into ROM DFU so the board is always recoverable over USB!
    at32f405::enter_rom_dfu()
}
