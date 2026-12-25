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

use core::mem::MaybeUninit;
use core::panic::PanicInfo;
use core::ptr::addr_of_mut;
use cortex_m_rt::entry;

use nj98_core::board::{DMA_FRAME_LEN, KEY_COUNT, LED_COUNT};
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

/// Static keyboard core in `.bss` so `main()` never allocates tens of KiB on the stack.
static mut CORE: MaybeUninit<KeyboardCore> = MaybeUninit::uninit();

/// Ultra-early hardware DFU rescue: runs 5 instructions after Reset, BEFORE `.data`/`.bss` init
/// or `main()`'s stack frame, so holding the rotary knob button (PC10) on plug-in ALWAYS enters
/// AT32F405 mask ROM DFU (`2e3c:df11`) regardless of firmware RAM/stack state.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn __pre_init() {
    unsafe {
        at32f405::wr(0xE000_ED08, 0x0800_5200);
    }
    at32f405::check_knob_dfu_rescue();
}

#[inline(never)]
fn init_core_in_place() -> &'static mut KeyboardCore {
    unsafe {
        let ptr = addr_of_mut!(CORE).cast::<KeyboardCore>();
        nj98_core::hall::HallEngine::init_in_place(addr_of_mut!((*ptr).hall));
        nj98_core::keymap::KeymapEngine::init_in_place(addr_of_mut!((*ptr).keymap));
        nj98_core::rgb::RgbEngine::init_in_place(addr_of_mut!((*ptr).rgb));
        addr_of_mut!((*ptr).perf).write(nj98_core::protocol::PerfCounters::default());
        addr_of_mut!((*ptr).tachyon_mode).write(false);
        addr_of_mut!((*ptr).report_rate_divisor).write(0);
        addr_of_mut!((*ptr).debounce_mode).write(6);
        addr_of_mut!((*ptr).debounce_ms).write(0);
        &mut *ptr
    }
}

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
    // 1. Early `#[pre_init]` already relocated VTOR (`0x0800_5200`) and checked PC10 knob-hold DFU.
    at32f405::enable_fpu_and_dwt();
    at32f405::init_clocks_216mhz();
    at32f405::init_board_gpios();
    at32f405::init_adc1_dma();
    at32f405::init_spi2_ws2812();

    // 2. Initialize static keyboard core in-place & load read-only stock calibration + Rust NVM settings.
    let core = init_core_in_place();
    storage::load_on_boot(core);

    let mut usb = UsbHsDevice::new();
    usb.init();

    // 3. SOF phase-locked 8 kHz scan loop (125 µs = 27,000 cycles @ 216 MHz) + 125 Hz sliced RGB.
    const SCAN_CYCLES: u32 = SYSCLK_HZ / 8_000; // 27,000 cycles = 125 µs
    const HID_HEADROOM_CYCLES: u32 = 4_320;     // 20 µs guard so raw HID never delays an upcoming scan
    const SOF_TIMEOUT_CYCLES: u32 = SCAN_CYCLES * 4;
    const NVM_DEBOUNCE_MS: u32 = 250;
    let mut next_scan_cyc = cycles();
    let mut last_sof_cyc = next_scan_cyc;
    let mut sof_locked = false;
    let mut sof_fire_now = false;
    let mut hid_defer_scans: u8 = 0;
    let mut scan_counter = 0u32;
    let mut uptime_ms = 0u32;
    let mut nvm_dirty = false;
    let mut nvm_dirty_since_ms = 0u32;
    let mut rgb_frame_active = false;
    // Time-sliced one-shot static refresh state for Tachyon Mode (0..=11 active, 12 = idle).
    let mut tachyon_phase: u8 = 0;
    let mut last_host_leds: u8 = 0xFF;

    let mut dma_frame = [0u16; DMA_FRAME_LEN];
    let mut travel_norm = [0.0f32; KEY_COUNT];
    let mut hid_reply = [0u8; REPORT_SIZE];

    loop {
        // Pump USB HS continuously while waiting for the next 125 µs SOF / scan slot.
        usb.poll();
        if let Some(sof) = usb.take_sof_cyc() {
            last_sof_cyc = sof;
            if usb.configured {
                sof_locked = true;
                sof_fire_now = true;
            }
        }

        // Gate non-urgent raw HID processing to windows with >= 20 µs remaining before the next scan
        // (with a 2-scan anti-starvation cap) so config reads never delay a keypress scan.
        let now_pre = cycles();
        let elapsed_pre = now_pre.wrapping_sub(next_scan_cyc);
        let has_hid_headroom =
            (!sof_fire_now && elapsed_pre + HID_HEADROOM_CYCLES < SCAN_CYCLES) || hid_defer_scans >= 2;
        if has_hid_headroom {
            if let Some(req) = usb.take_raw_hid_out() {
                hid_defer_scans = 0;
                let (should_reply, fx) = core.handle_raw_hid(&req, uptime_ms, &mut hid_reply);
                if should_reply {
                    let _ = usb.send_raw_hid_in(&hid_reply);
                }
                if fx.refresh_rgb && core.tachyon_mode {
                    tachyon_phase = 0;
                }
                if fx.save_nvm {
                    nvm_dirty = true;
                    nvm_dirty_since_ms = uptime_ms;
                }
                if fx.enter_bootloader {
                    if nvm_dirty {
                        storage::save_nvm(core);
                    }
                    // Give host 10 ms to read our ACK before dropping off USB into ROM DFU.
                    let t0 = cycles();
                    while cycles().wrapping_sub(t0) < SYSCLK_HZ / 100 {
                        usb.poll();
                    }
                    at32f405::enter_rom_dfu();
                }
            }
        }

        // Flush dirty NVM once edits settle for 250 ms so multi-chunk keymap/macro uploads
        // erase and program flash once instead of thrashing mid-transfer.
        if nvm_dirty && uptime_ms.wrapping_sub(nvm_dirty_since_ms) >= NVM_DEBOUNCE_MS {
            storage::save_nvm(core);
            nvm_dirty = false;
            next_scan_cyc = cycles();
            sof_fire_now = false;
        }

        let now = cycles();
        if sof_locked {
            if now.wrapping_sub(last_sof_cyc) > SOF_TIMEOUT_CYCLES {
                sof_locked = false;
                next_scan_cyc = now;
            } else if sof_fire_now {
                sof_fire_now = false;
                next_scan_cyc = last_sof_cyc;
            } else {
                continue;
            }
        } else {
            let elapsed = now.wrapping_sub(next_scan_cyc);
            if elapsed < SCAN_CYCLES {
                continue;
            }
            next_scan_cyc = if elapsed > SCAN_CYCLES * 2 {
                now
            } else {
                next_scan_cyc.wrapping_add(SCAN_CYCLES)
            };
        }
        core.perf.sof_locked = sof_locked;
        hid_defer_scans = hid_defer_scans.saturating_add(1);
        scan_counter = scan_counter.wrapping_add(1);
        if (scan_counter & 7) == 0 {
            uptime_ms = uptime_ms.wrapping_add(1); // 8 scans = 1.000 ms
        }

        // ---- Hardware-Pipelined 8 kHz Scan: Overlap 74HC4051 Mux Settle + ADC1 DMA with Hall DSP & RGB! ----
        const MUX_SETTLE_CYCLES: u32 = 4 * (SYSCLK_HZ / 1_000_000); // 4.0 µs analog mux settle
        let scan_t0 = cycles();

        // Determine RGB micro-slice (31 phases across 64 scans = 4 LEDs/scan) or 0-cycle Tachyon Mode.
        if core.tachyon_mode && usb.host_leds != last_host_leds {
            last_host_leds = usb.host_leds;
            tachyon_phase = 0;
        }
        const RGB_LAST_PHASE: u8 = 30;
        let rgb_phase: Option<u8> = if core.tachyon_mode {
            if tachyon_phase <= RGB_LAST_PHASE {
                let p = tachyon_phase;
                tachyon_phase += 1;
                Some(p)
            } else {
                None
            }
        } else {
            let p = (scan_counter & 63) as u8;
            if p <= RGB_LAST_PHASE { Some(p) } else { None }
        };

        let mut rgb_cyc = 0u32;
        let scan_t1: u32;
        if core.hall.begin_pipelined_scan() {
            // Start Bank 0 mux settle immediately, and overlap the RGB micro-slice with the 4 µs settle!
            at32f405::select_mux_bank(0);
            let mut mux_t0 = cycles();

            if let Some(phase) = rgb_phase {
                let rt0 = cycles();
                let dt = if core.tachyon_mode { 0.0 } else { 0.008 };
                match phase {
                    0 => {
                        core.rgb.host_leds = usb.host_leds;
                        core.hall.fill_travel_norm(&mut travel_norm);
                        rgb_frame_active = core.rgb.begin_frame_timers(dt, &core.hall.logical_bits);
                    }
                    1 => if rgb_frame_active { core.rgb.gather_energy_range(dt, &travel_norm, 0, 49); },
                    2 => if rgb_frame_active { core.rgb.gather_energy_range(dt, &travel_norm, 49, LED_COUNT); },
                    3..=27 => {
                        if rgb_frame_active {
                            let idx = (phase - 3) as usize;
                            let start = idx * 4;
                            let end = (start + 4).min(LED_COUNT);
                            core.rgb.render_range(start, end);
                        }
                    }
                    28 => if rgb_frame_active { core.rgb.finish_frame(); },
                    29 => unsafe {
                        let buf = &mut *core::ptr::addr_of_mut!(SPI_DMA_BUF);
                        core.rgb.encode_ws2812_spi_words_range(&mut buf.0, 0, 49);
                    },
                    30 => unsafe {
                        let buf = &mut *core::ptr::addr_of_mut!(SPI_DMA_BUF);
                        core.rgb.encode_ws2812_spi_words_range(&mut buf.0, 49, LED_COUNT);
                        at32f405::start_ws2812_dma(buf.0.as_ptr() as *const u8, WS2812_SPI_BYTES);
                    },
                    _ => {}
                }
                rgb_cyc = cycles().wrapping_sub(rt0);
            }

            while cycles().wrapping_sub(mux_t0) < MUX_SETTLE_CYCLES {}
            at32f405::trigger_adc_bank(dma_frame.as_mut_ptr());

            // Banks 0..6 pipelined: overlap Bank b+1 mux settle (4 µs) with Bank b ranks 0..8 DSP,
            // and overlap Bank b+1 ADC DMA (~3.5 µs) with Bank b ranks 8..16 DSP!
            for bank in 0..6usize {
                at32f405::wait_adc_bank();
                at32f405::select_mux_bank((bank + 1) as u8);
                mux_t0 = cycles();

                let (done_banks, next_banks) = dma_frame.split_at_mut((bank + 1) * 16);
                let bank_slice: &[u16; 16] = (&done_banks[bank * 16..(bank + 1) * 16]).try_into().unwrap();
                core.hall.process_bank_ranks(bank, bank_slice, 0, 8);

                while cycles().wrapping_sub(mux_t0) < MUX_SETTLE_CYCLES {}
                at32f405::trigger_adc_bank(next_banks.as_mut_ptr());

                core.hall.process_bank_ranks(bank, bank_slice, 8, 16);
            }

            // Final Bank 6 (only 8 keys) + sparse tail (drift, Toggle, DKS, Gamepad, SOCD).
            at32f405::wait_adc_bank();
            scan_t1 = cycles();
            let bank6: &[u16; 16] = (&dma_frame[6 * 16..7 * 16]).try_into().unwrap();
            core.hall.process_bank_ranks(6, bank6, 0, 16);
            core.hall.finish_pipelined_scan();
        } else {
            at32f405::scan_all_7_banks(&mut dma_frame);
            scan_t1 = cycles();
            core.hall.process_dma_frame(&dma_frame);
        }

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
                    tachyon_phase = 0;
                    nvm_dirty = true;
                    nvm_dirty_since_ms = uptime_ms;
                }
                KeyAction::RgbNextMode => {
                    core.rgb.next_effect();
                    tachyon_phase = 0;
                    nvm_dirty = true;
                    nvm_dirty_since_ms = uptime_ms;
                }
                KeyAction::RgbPrevMode => {
                    core.rgb.prev_effect();
                    tachyon_phase = 0;
                    nvm_dirty = true;
                    nvm_dirty_since_ms = uptime_ms;
                }
                KeyAction::RgbHueInc => {
                    core.rgb.color.h = core.rgb.color.h.wrapping_add(12);
                    tachyon_phase = 0;
                    nvm_dirty = true;
                    nvm_dirty_since_ms = uptime_ms;
                }
                KeyAction::RgbHueDec => {
                    core.rgb.color.h = core.rgb.color.h.wrapping_sub(12);
                    tachyon_phase = 0;
                    nvm_dirty = true;
                    nvm_dirty_since_ms = uptime_ms;
                }
                KeyAction::RgbSatInc => {
                    core.rgb.color.s = core.rgb.color.s.saturating_add(16);
                    tachyon_phase = 0;
                    nvm_dirty = true;
                    nvm_dirty_since_ms = uptime_ms;
                }
                KeyAction::RgbSatDec => {
                    core.rgb.color.s = core.rgb.color.s.saturating_sub(16);
                    tachyon_phase = 0;
                    nvm_dirty = true;
                    nvm_dirty_since_ms = uptime_ms;
                }
                KeyAction::RgbValInc => {
                    core.rgb.brightness = core.rgb.brightness.saturating_add(16);
                    tachyon_phase = 0;
                    nvm_dirty = true;
                    nvm_dirty_since_ms = uptime_ms;
                }
                KeyAction::RgbValDec => {
                    core.rgb.brightness = core.rgb.brightness.saturating_sub(16);
                    tachyon_phase = 0;
                    nvm_dirty = true;
                    nvm_dirty_since_ms = uptime_ms;
                }
                KeyAction::RgbSpdInc => {
                    core.rgb.speed = core.rgb.speed.saturating_add(16);
                    tachyon_phase = 0;
                    nvm_dirty = true;
                    nvm_dirty_since_ms = uptime_ms;
                }
                KeyAction::RgbSpdDec => {
                    core.rgb.speed = core.rgb.speed.saturating_sub(16);
                    tachyon_phase = 0;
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
                        storage::save_nvm(core);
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

        let scan_t3 = cycles();
        core.perf.record_scan(
            scan_t1.wrapping_sub(scan_t0),
            scan_t3.wrapping_sub(scan_t1),
            rgb_cyc,
            scan_t3.wrapping_sub(scan_t0),
            SCAN_CYCLES,
        );
    }
}

#[panic_handler]
fn panic(_info: &PanicInfo) -> ! {
    // On an unexpected panic, safely drop into ROM DFU so the board is always recoverable over USB!
    at32f405::enter_rom_dfu()
}
