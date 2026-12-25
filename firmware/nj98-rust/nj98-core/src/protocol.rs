//! Full QMK/VIA v12 + Lodestone/Keychron Analog (`0xA9`) + RGB (`0xA8`) + Misc (`0xA7`)
//! + Bootloader Jump (`0xAC`) + Live RAM Per-Key RGB Stream (`0xAD`) raw HID protocol handler.
//!
//! Every command and reply byte layout matches Lodestone's `src/lib/protocol/{via,keychron,analog,rgb,misc}.ts`.

use crate::board::{
    COLS, DKS_SLOTS, ENCODERS, KEY_COUNT, LAYERS, LED_COUNT, MACRO_BYTES, MACRO_COUNT, MATRIX_CELLS,
    MATRIX_TO_KEY, MATRIX_TO_LED, PROFILE_COUNT, ROWS, SOCD_SLOTS,
};
use crate::hall::{
    AdvancedMode, AnalogProfile, BasicMode, CurvePoint, HallEngine, KeyTravelHr, ProfileHr,
    CURVE_POINTS, PROFILE_NAME_LEN, PROFILE_RAW_SIZE,
};
use crate::keymap::KeymapEngine;
use crate::rgb::{Hsv, MixedSlot, Rgb, RgbEngine, MIXED_REGIONS, MIXED_SLOTS_PER_REGION};

pub const REPORT_SIZE: usize = 32;
pub const ID_UNHANDLED: u8 = 0xFF;
pub const VIA_PROTOCOL_VERSION: u16 = 0x000C;

/// Advertised Keychron/Lodestone features bitmask (matches `protocol/keychron.ts` `FEATURE`).
pub const SUPPORTED_FEATURES: u16 = (1 << 0) // DEFAULT_LAYER
    | (1 << 3) // ANALOG_MATRIX
    | (1 << 5) // DYNAMIC_DEBOUNCE
    | (1 << 6) // SNAP_CLICK (SOCD / Rappy Snappy)
    | (1 << 7) // KEYCHRON_RGB (per-key + mixed + indicators)
    | (1 << 9); // NKRO

/// Extension flags in byte 3 of `AMC.GET_VERSION`: Continuous RT | Bootloader Jump | High-Res 0.01 mm Travel.
pub const AMC_EXTENSIONS: u8 = 0x01 | 0x02 | 0x04;

/// Number of 10 µs cycle histogram buckets exposed over `0xAC "HIST"` (`<60 µs`, `60..70`, ..., `>=180 µs`).
pub const PERF_HIST_BUCKETS: usize = 14;

/// Live Cortex-M4F `DWT->CYCCNT` 8 kHz scan loop telemetry (exposed over `0xAC "PERF"` & `0xAC "HIST"`).
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct PerfCounters {
    pub last_adc_cyc: u32,
    pub max_adc_cyc: u32,
    pub last_dsp_cyc: u32,
    pub max_dsp_cyc: u32,
    pub max_rgb_slice_cyc: u32,
    pub max_scan_total_cyc: u32,
    pub overrun_count: u32,
    pub sof_locked: bool,
    pub hist: [u16; PERF_HIST_BUCKETS],
}

impl PerfCounters {
    #[inline]
    pub fn record_scan(&mut self, adc_cyc: u32, dsp_cyc: u32, rgb_cyc: u32, total_cyc: u32, budget_cyc: u32) {
        self.last_adc_cyc = adc_cyc;
        if adc_cyc > self.max_adc_cyc {
            self.max_adc_cyc = adc_cyc;
        }
        self.last_dsp_cyc = dsp_cyc;
        if dsp_cyc > self.max_dsp_cyc {
            self.max_dsp_cyc = dsp_cyc;
        }
        if rgb_cyc > self.max_rgb_slice_cyc {
            self.max_rgb_slice_cyc = rgb_cyc;
        }
        if total_cyc > self.max_scan_total_cyc {
            self.max_scan_total_cyc = total_cyc;
        }
        if total_cyc > budget_cyc {
            self.overrun_count = self.overrun_count.saturating_add(1);
        }
        // Division-free 10 µs (2160 cyc @ 216 MHz) bucket index: 0 = <60 µs, 1 = 60..70, ..., 13 = >=180 µs.
        let shifted = total_cyc.saturating_sub(10_800) as u64;
        let idx = ((shifted * 1_988_411) >> 32) as usize;
        let bucket = if idx >= PERF_HIST_BUCKETS { PERF_HIST_BUCKETS - 1 } else { idx };
        self.hist[bucket] = self.hist[bucket].saturating_add(1);
    }

    #[inline]
    pub fn reset_peaks(&mut self) {
        self.max_adc_cyc = 0;
        self.max_dsp_cyc = 0;
        self.max_rgb_slice_cyc = 0;
        self.max_scan_total_cyc = 0;
        self.overrun_count = 0;
        self.hist = [0; PERF_HIST_BUCKETS];
    }
}

/// Side effects requested by a raw HID packet (handled by hardware layer after sending the reply).
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct ProtocolEffects {
    pub save_nvm: bool,
    pub enter_bootloader: bool,
    pub refresh_rgb: bool,
}

/// Device-wide mutable state managed via the raw HID protocol.
pub struct KeyboardCore {
    pub hall: HallEngine,
    pub keymap: KeymapEngine,
    pub rgb: RgbEngine,
    pub perf: PerfCounters,
    /// Wooting-style Tachyon Mode: freezes RGB animation to static frame (0 RGB cycles/scan).
    pub tachyon_mode: bool,
    /// USB report rate divisor (`0` = 8 kHz, `1` = 4 kHz, `2` = 2 kHz, `3` = 1 kHz, ...).
    pub report_rate_divisor: u8,
    pub debounce_mode: u8,
    pub debounce_ms: u8,
}

impl KeyboardCore {
    pub fn new() -> Self {
        Self {
            hall: HallEngine::new(),
            keymap: KeymapEngine::new(),
            rgb: RgbEngine::new(),
            perf: PerfCounters::default(),
            tachyon_mode: false,
            report_rate_divisor: 0, // 8000 Hz default!
            debounce_mode: 6,       // None (Hall-effect analog hysteresis + median-3!)
            debounce_ms: 0,
        }
    }

    /// Process one 32-byte raw HID request and fill the 32-byte reply.
    ///
    /// Returns `(should_reply, effects)`. Live RGB stream frames (`0xAD`) can optionally suppress
    /// replies (`flags & 1 != 0`) for maximum 120+ FPS zero-roundtrip throughput.
    pub fn handle_raw_hid(
        &mut self,
        req: &[u8; REPORT_SIZE],
        uptime_ms: u32,
        reply: &mut [u8; REPORT_SIZE],
    ) -> (bool, ProtocolEffects) {
        reply.fill(0);
        let mut fx = ProtocolEffects::default();

        match req[0] {
            // ---- VIA v12 core ----
            0x01 => {
                // GET_PROTOCOL_VERSION
                reply[0] = 0x01;
                reply[1] = (VIA_PROTOCOL_VERSION >> 8) as u8;
                reply[2] = (VIA_PROTOCOL_VERSION & 0xFF) as u8;
            }
            0x02 => {
                // GET_KEYBOARD_VALUE
                reply[0] = 0x02;
                reply[1] = req[1];
                let val: u32 = match req[1] {
                    0x01 => uptime_ms,
                    0x02 => self.keymap.layout_options,
                    0x04 => 0x0001_0000, // v1.0.0
                    _ => {
                        reply[0] = ID_UNHANDLED;
                        return (true, fx);
                    }
                };
                reply[2..6].copy_from_slice(&val.to_be_bytes());
            }
            0x03 => {
                // SET_KEYBOARD_VALUE
                reply[0] = 0x03;
                reply[1] = req[1];
                if req[1] == 0x02 {
                    self.keymap.layout_options = u32::from_be_bytes([req[2], req[3], req[4], req[5]]);
                    fx.save_nvm = true;
                } else {
                    reply[0] = ID_UNHANDLED;
                }
            }
            0x04 => {
                // DYNAMIC_KEYMAP_GET_KEYCODE
                let (l, r, c) = (req[1] as usize, req[2] as usize, req[3] as usize);
                reply[0] = 0x04;
                reply[1..4].copy_from_slice(&req[1..4]);
                if l < LAYERS && r < ROWS && c < COLS {
                    let kc = self.keymap.layers[l][r * COLS + c];
                    reply[4] = (kc >> 8) as u8;
                    reply[5] = (kc & 0xFF) as u8;
                }
            }
            0x05 => {
                // DYNAMIC_KEYMAP_SET_KEYCODE
                let (l, r, c) = (req[1] as usize, req[2] as usize, req[3] as usize);
                reply[..6].copy_from_slice(&req[..6]);
                if l < LAYERS && r < ROWS && c < COLS {
                    self.keymap.layers[l][r * COLS + c] = u16::from_be_bytes([req[4], req[5]]);
                    fx.save_nvm = true;
                }
            }
            0x06 => {
                // DYNAMIC_KEYMAP_RESET
                reply[0] = 0x06;
                self.keymap.reset_keymap();
                fx.save_nvm = true;
            }
            0x07 => {
                // CUSTOM_SET_VALUE (VIA RGB Matrix channel 3)
                reply.copy_from_slice(req);
                if req[1] == 3 {
                    match req[2] {
                        1 => {
                            self.rgb.brightness = req[3];
                            self.rgb.enabled = req[3] > 0;
                            fx.refresh_rgb = true;
                        }
                        2 => {
                            self.rgb.effect = req[3];
                            self.rgb.enabled = req[3] > 0;
                            fx.refresh_rgb = true;
                        }
                        3 => {
                            self.rgb.speed = req[3];
                            fx.refresh_rgb = true;
                        }
                        4 => {
                            self.rgb.color.h = req[3];
                            self.rgb.color.s = req[4];
                            fx.refresh_rgb = true;
                        }
                        _ => reply[0] = ID_UNHANDLED,
                    }
                } else {
                    reply[0] = ID_UNHANDLED;
                }
            }
            0x08 => {
                // CUSTOM_GET_VALUE (VIA RGB Matrix channel 3)
                reply[0] = 0x08;
                reply[1] = req[1];
                reply[2] = req[2];
                if req[1] == 3 {
                    match req[2] {
                        1 => reply[3] = self.rgb.brightness,
                        2 => reply[3] = if self.rgb.enabled { self.rgb.effect } else { 0 },
                        3 => reply[3] = self.rgb.speed,
                        4 => {
                            reply[3] = self.rgb.color.h;
                            reply[4] = self.rgb.color.s;
                        }
                        _ => reply[0] = ID_UNHANDLED,
                    }
                } else {
                    reply[0] = ID_UNHANDLED;
                }
            }
            0x09 => {
                // CUSTOM_SAVE
                reply[0] = 0x09;
                reply[1] = req[1];
                fx.save_nvm = true;
            }
            0x0C => {
                // MACRO_GET_COUNT
                reply[0] = 0x0C;
                reply[1] = MACRO_COUNT as u8;
            }
            0x0D => {
                // MACRO_GET_BUFFER_SIZE
                reply[0] = 0x0D;
                reply[1] = (MACRO_BYTES >> 8) as u8;
                reply[2] = (MACRO_BYTES & 0xFF) as u8;
            }
            0x0E => {
                // MACRO_GET_BUFFER
                let off = u16::from_be_bytes([req[1], req[2]]) as usize;
                let sz = (req[3] as usize).min(REPORT_SIZE - 4);
                reply[..4].copy_from_slice(&req[..4]);
                for i in 0..sz {
                    if off + i < MACRO_BYTES {
                        reply[4 + i] = self.keymap.macros[off + i];
                    }
                }
            }
            0x0F => {
                // MACRO_SET_BUFFER
                let off = u16::from_be_bytes([req[1], req[2]]) as usize;
                let sz = (req[3] as usize).min(REPORT_SIZE - 4);
                reply[..4].copy_from_slice(&req[..4]);
                for i in 0..sz {
                    if off + i < MACRO_BYTES {
                        self.keymap.macros[off + i] = req[4 + i];
                    }
                }
                // Firmware debounces save_nvm after idle so partial macro uploads persist without thrashing flash.
                fx.save_nvm = true;
            }
            0x10 => {
                // MACRO_RESET
                reply[0] = 0x10;
                self.keymap.reset_macros();
                fx.save_nvm = true;
            }
            0x11 => {
                // GET_LAYER_COUNT
                reply[0] = 0x11;
                reply[1] = LAYERS as u8;
            }
            0x12 => {
                // GET_KEYMAP_BUFFER
                let off = u16::from_be_bytes([req[1], req[2]]) as usize;
                let sz = (req[3] as usize).min(REPORT_SIZE - 4);
                reply[..4].copy_from_slice(&req[..4]);
                let total = LAYERS * MATRIX_CELLS * 2;
                for i in 0..sz {
                    let pos = off + i;
                    if pos < total {
                        let cell_idx = pos / 2;
                        let kc = self.keymap.layers[cell_idx / MATRIX_CELLS][cell_idx % MATRIX_CELLS];
                        reply[4 + i] = if (pos & 1) == 0 { (kc >> 8) as u8 } else { (kc & 0xFF) as u8 };
                    }
                }
            }
            0x13 => {
                // SET_KEYMAP_BUFFER
                let off = u16::from_be_bytes([req[1], req[2]]) as usize;
                let sz = (req[3] as usize).min(REPORT_SIZE - 4);
                reply[..4].copy_from_slice(&req[..4]);
                let total = LAYERS * MATRIX_CELLS * 2;
                for i in 0..sz {
                    let pos = off + i;
                    if pos < total {
                        let cell_idx = pos / 2;
                        let cell = &mut self.keymap.layers[cell_idx / MATRIX_CELLS][cell_idx % MATRIX_CELLS];
                        if (pos & 1) == 0 {
                            *cell = (*cell & 0x00FF) | ((req[4 + i] as u16) << 8);
                        } else {
                            *cell = (*cell & 0xFF00) | (req[4 + i] as u16);
                        }
                    }
                }
                fx.save_nvm = true;
            }
            0x14 => {
                // GET_ENCODER
                let (l, idx, cw) = (req[1] as usize, req[2] as usize, req[3] != 0);
                reply[..4].copy_from_slice(&req[..4]);
                if l < LAYERS && idx < ENCODERS {
                    let (ccw_kc, cw_kc) = self.keymap.encoders[l][idx];
                    let kc = if cw { cw_kc } else { ccw_kc };
                    reply[4] = (kc >> 8) as u8;
                    reply[5] = (kc & 0xFF) as u8;
                }
            }
            0x15 => {
                // SET_ENCODER
                let (l, idx, cw) = (req[1] as usize, req[2] as usize, req[3] != 0);
                reply[..6].copy_from_slice(&req[..6]);
                if l < LAYERS && idx < ENCODERS {
                    let kc = u16::from_be_bytes([req[4], req[5]]);
                    if cw {
                        self.keymap.encoders[l][idx].1 = kc;
                    } else {
                        self.keymap.encoders[l][idx].0 = kc;
                    }
                    fx.save_nvm = true;
                }
            }

            // ---- Keychron / Lodestone Identity (0xA0..0xA3) ----
            0xA0 => {
                reply[0] = 0xA0;
                reply[1] = 2; // protocol version
            }
            0xA1 => {
                reply[0] = 0xA1;
                let s = b"v1.0.0-rust nj98-at32f405";
                reply[1..1 + s.len()].copy_from_slice(s);
            }
            0xA2 => {
                reply[0] = 0xA2;
                reply[1] = 0;
                reply[2] = (SUPPORTED_FEATURES & 0xFF) as u8;
                reply[3] = (SUPPORTED_FEATURES >> 8) as u8;
            }
            0xA3 => {
                reply[0] = 0xA3;
                reply[1] = self.keymap.default_layer;
                reply[2] = self.keymap.default_layer;
            }

            // ---- Misc Settings (0xA7) ----
            0xA7 => self.handle_misc(req, reply, &mut fx),

            // ---- Keychron / Per-Key / Mixed RGB (0xA8) ----
            0xA8 => self.handle_rgb(req, reply, &mut fx),

            // ---- Analog Matrix / Hall-Effect (0xA9) ----
            0xA9 => self.handle_analog(req, reply, &mut fx),

            // ---- Vendor Control / Diagnostics (0xAC: "BOOT", "PERF", "TACH") ----
            0xAC => {
                reply[0] = 0xAC;
                if &req[1..5] == b"BOOT" {
                    reply[1] = 0; // OK
                    fx.enter_bootloader = true;
                } else if &req[1..5] == b"PERF" {
                    reply[1] = 0;
                    reply[2] = self.tachyon_mode as u8;
                    reply[3] = self.rgb.effect;
                    reply[4..8].copy_from_slice(&self.perf.max_adc_cyc.to_le_bytes());
                    reply[8..12].copy_from_slice(&self.perf.max_dsp_cyc.to_le_bytes());
                    reply[12..16].copy_from_slice(&self.perf.max_rgb_slice_cyc.to_le_bytes());
                    reply[16..20].copy_from_slice(&self.perf.max_scan_total_cyc.to_le_bytes());
                    reply[20..24].copy_from_slice(&self.perf.overrun_count.to_le_bytes());
                    reply[24..28].copy_from_slice(&self.perf.last_adc_cyc.to_le_bytes());
                    reply[28..32].copy_from_slice(&self.perf.last_dsp_cyc.to_le_bytes());
                    if req[5] == 1 {
                        self.perf.reset_peaks();
                    }
                } else if &req[1..5] == b"HIST" {
                    reply[1] = 0;
                    reply[2] = self.perf.sof_locked as u8;
                    reply[3] = PERF_HIST_BUCKETS as u8;
                    for i in 0..PERF_HIST_BUCKETS {
                        let o = 4 + i * 2;
                        reply[o..o + 2].copy_from_slice(&self.perf.hist[i].to_le_bytes());
                    }
                    if req[5] == 1 {
                        self.perf.reset_peaks();
                    }
                } else if &req[1..5] == b"TACH" {
                    reply[1] = 0;
                    if req[5] <= 1 {
                        let on = req[5] != 0;
                        if self.tachyon_mode != on {
                            self.tachyon_mode = on;
                            fx.refresh_rgb = true;
                            fx.save_nvm = true;
                        }
                    }
                    reply[2] = self.tachyon_mode as u8;
                } else {
                    reply[1] = 1; // rejected
                }
            }

            // ---- Live RAM Per-Key RGB Stream (0xAD) ----
            // Packet: [0xAD, start_led, count (<=9), flags (bit0 = no_reply), r0,g0,b0, ...]
            0xAD => {
                let start = req[1] as usize;
                let count = (req[2] as usize).min(9);
                let no_reply = (req[3] & 1) != 0;
                for i in 0..count {
                    let led = start + i;
                    if led < LED_COUNT {
                        let o = 4 + i * 3;
                        self.rgb.live_frame[led] = Rgb { r: req[o], g: req[o + 1], b: req[o + 2] };
                    }
                }
                if no_reply {
                    return (false, fx);
                }
                reply[0] = 0xAD;
                reply[1] = 0;
            }

            _ => {
                reply[0] = ID_UNHANDLED;
            }
        }
        (true, fx)
    }

    fn handle_misc(&mut self, req: &[u8; REPORT_SIZE], reply: &mut [u8; REPORT_SIZE], fx: &mut ProtocolEffects) {
        reply[0] = 0xA7;
        reply[1] = req[1];
        reply[2] = 0; // status OK
        match req[1] {
            0x01 => {
                // VERSION + supported features bitmap (DFU_INFO | DEBOUNCE | REPORT_RATE | NKRO)
                reply[3] = 1;
                reply[4] = 0;
                reply[5] = (1 << 0) | (1 << 2) | (1 << 5) | (1 << 7);
            }
            0x02 => {
                // DFU_INFO: TLV type 1 = chip name, type 2 = bootloader type (1 = DFU)
                let chip = b"AT32F405";
                reply[3] = 1;
                reply[4] = chip.len() as u8;
                reply[5..5 + chip.len()].copy_from_slice(chip);
                let o = 5 + chip.len();
                reply[o] = 2;
                reply[o + 1] = 1;
                reply[o + 2] = 1;
            }
            0x05 => {
                // DEBOUNCE_GET
                reply[3] = 1;
                reply[4] = self.debounce_mode;
                reply[5] = self.debounce_ms;
            }
            0x06 => {
                // DEBOUNCE_SET
                self.debounce_mode = req[2].min(6);
                self.debounce_ms = req[3];
                fx.save_nvm = true;
            }
            0x0D => {
                // REPORT_RATE_GET: divisor (0=8kHz..6=125Hz), supported mask (all 7 rates = 0x7F)
                reply[3] = self.report_rate_divisor;
                reply[4] = 0x7F;
            }
            0x0E => {
                // REPORT_RATE_SET
                if req[2] <= 6 {
                    self.report_rate_divisor = req[2];
                    fx.save_nvm = true;
                } else {
                    reply[2] = 1;
                }
            }
            0x12 => {
                // NKRO_GET: bit 0 = enabled, bit 1 = configurable
                reply[3] = (self.keymap.nkro_enabled as u8) | 0x02;
            }
            0x13 => {
                // NKRO_SET
                self.keymap.nkro_enabled = req[2] != 0;
                fx.save_nvm = true;
            }
            _ => reply[0] = ID_UNHANDLED,
        }
    }

    fn handle_rgb(&mut self, req: &[u8; REPORT_SIZE], reply: &mut [u8; REPORT_SIZE], fx: &mut ProtocolEffects) {
        reply[0] = 0xA8;
        reply[1] = req[1];
        reply[2] = 0; // OK
        match req[1] {
            1 => {
                // VERSION
                reply[3] = 1;
                reply[4] = 0;
            }
            2 => {
                // SAVE
                fx.save_nvm = true;
            }
            3 => {
                // INDICATORS_GET (Num + Caps supported = 0x03)
                reply[3] = 0x03;
                reply[4] = self.rgb.indicators_disabled;
                reply[5] = self.rgb.indicator_color.h;
                reply[6] = self.rgb.indicator_color.s;
                reply[7] = self.rgb.indicator_color.v;
            }
            4 => {
                // INDICATORS_SET
                self.rgb.indicators_disabled = req[2];
                self.rgb.indicator_color = Hsv { h: req[3], s: req[4], v: req[5] };
                fx.refresh_rgb = true;
            }
            5 => {
                // LED_COUNT
                reply[3] = LED_COUNT as u8;
            }
            6 => {
                // LED_INDEX for row
                let row = req[2] as usize;
                if row >= ROWS {
                    reply[2] = 1;
                    return;
                }
                for col in 0..COLS.min(REPORT_SIZE - 3) {
                    reply[3 + col] = MATRIX_TO_LED[row][col];
                }
            }
            7 => {
                // TYPE_GET
                reply[3] = self.rgb.per_key_type;
            }
            8 => {
                // TYPE_SET
                self.rgb.per_key_type = req[2].min(4);
                fx.refresh_rgb = true;
            }
            9 => {
                // COLORS_GET (start, count <= 9)
                let start = req[2] as usize;
                let count = (req[3] as usize).min(9);
                for i in 0..count {
                    if start + i < LED_COUNT {
                        let c = self.rgb.per_key_colors[start + i];
                        reply[3 + i * 3] = c.h;
                        reply[4 + i * 3] = c.s;
                        reply[5 + i * 3] = c.v;
                    }
                }
            }
            10 => {
                // COLORS_SET (start, count <= 9)
                let start = req[2] as usize;
                let count = (req[3] as usize).min(9);
                for i in 0..count {
                    if start + i < LED_COUNT {
                        let o = 4 + i * 3;
                        self.rgb.per_key_colors[start + i] = Hsv { h: req[o], s: req[o + 1], v: req[o + 2] };
                    }
                }
                fx.refresh_rgb = true;
            }
            11 => {
                // MIXED_INFO
                reply[3] = MIXED_REGIONS as u8;
                reply[4] = MIXED_SLOTS_PER_REGION as u8;
            }
            12 => {
                // REGIONS_GET
                let start = req[2] as usize;
                let count = (req[3] as usize).min(29);
                for i in 0..count {
                    if start + i < LED_COUNT {
                        reply[3 + i] = self.rgb.regions[start + i];
                    }
                }
            }
            13 => {
                // REGIONS_SET
                let start = req[2] as usize;
                let count = (req[3] as usize).min(28);
                for i in 0..count {
                    if start + i < LED_COUNT {
                        self.rgb.regions[start + i] = req[4 + i].min((MIXED_REGIONS - 1) as u8);
                    }
                }
            }
            14 => {
                // EFFECTS_GET (region, start, size <= 3)
                let reg = req[2] as usize;
                let start = req[3] as usize;
                let size = (req[4] as usize).min(3);
                if reg >= MIXED_REGIONS {
                    reply[2] = 1;
                    return;
                }
                for i in 0..size {
                    if start + i < MIXED_SLOTS_PER_REGION {
                        let s = self.rgb.mixed[reg][start + i];
                        let o = 3 + i * 8;
                        reply[o] = s.effect;
                        reply[o + 1] = s.hue;
                        reply[o + 2] = s.sat;
                        reply[o + 3] = s.speed;
                        reply[o + 4..o + 8].copy_from_slice(&s.duration_ms.to_le_bytes());
                    }
                }
            }
            15 => {
                // EFFECTS_SET (region, index, count=1, effect, hue, sat, speed, dur_le32)
                let reg = req[2] as usize;
                let idx = req[3] as usize;
                if reg >= MIXED_REGIONS || idx >= MIXED_SLOTS_PER_REGION {
                    reply[2] = 1;
                    return;
                }
                self.rgb.mixed[reg][idx] = MixedSlot {
                    effect: req[5],
                    hue: req[6],
                    sat: req[7],
                    speed: req[8],
                    duration_ms: u32::from_le_bytes([req[9], req[10], req[11], req[12]]),
                };
            }
            _ => reply[0] = ID_UNHANDLED,
        }
    }

    fn handle_analog(&mut self, req: &[u8; REPORT_SIZE], reply: &mut [u8; REPORT_SIZE], fx: &mut ProtocolEffects) {
        reply[0] = 0xA9;
        reply[1] = req[1];
        match req[1] {
            0x01 => {
                // GET_VERSION: byte 2 = version (2), byte 3 = extensions (CRT | BOOTLOADER_JUMP)
                reply[2] = 2;
                reply[3] = AMC_EXTENSIONS;
            }
            0x10 => {
                // GET_PROFILES_INFO
                reply[2] = self.hall.active_profile;
                reply[3] = PROFILE_COUNT as u8;
                reply[4] = (PROFILE_RAW_SIZE & 0xFF) as u8;
                reply[5] = (PROFILE_RAW_SIZE >> 8) as u8;
                reply[6] = DKS_SLOTS as u8;
                reply[7] = SOCD_SLOTS as u8;
            }
            0x11 => {
                // SELECT_PROFILE
                if (req[2] as usize) < PROFILE_COUNT {
                    self.hall.active_profile = req[2];
                    self.hall.mark_dirty();
                    reply[2] = 0;
                    fx.save_nvm = true;
                } else {
                    reply[2] = 1;
                }
            }
            0x12 => {
                // GET_PROFILE_RAW: req[2]=profile, req[3..5]=offset LE, req[5]=size (<=26)
                // Reply mirrors req[2..6] and places payload at reply[6..6 + n] (matches Keychron/Lodestone).
                let p = req[2] as usize;
                let off = u16::from_le_bytes([req[3], req[4]]) as usize;
                let size = (req[5] as usize).min(REPORT_SIZE - 6);
                if p >= PROFILE_COUNT || off >= PROFILE_RAW_SIZE {
                    reply[2] = 1;
                    return;
                }
                let mut raw = [0u8; PROFILE_RAW_SIZE];
                self.hall.profiles[p].encode_raw(&mut raw);
                reply[2..6].copy_from_slice(&req[2..6]);
                let end = (off + size).min(PROFILE_RAW_SIZE);
                let n = end - off;
                reply[6..6 + n].copy_from_slice(&raw[off..end]);
            }
            0x13 => {
                // SET_PROFILE_NAME: req[2]=profile, req[3]=len, req[4..]=utf8
                let p = req[2] as usize;
                let len = (req[3] as usize).min(PROFILE_NAME_LEN).min(REPORT_SIZE - 4);
                if p < PROFILE_COUNT {
                    self.hall.profiles[p].name.fill(0);
                    self.hall.profiles[p].name[..len].copy_from_slice(&req[4..4 + len]);
                    reply[2] = 0;
                } else {
                    reply[2] = 1;
                }
            }
            0x14 => {
                // SET_TRAVEL: [p, mode, act, rt_p, rt_r, is_global, row_bitmasks(rows*3)]
                let p = req[2] as usize;
                if p >= PROFILE_COUNT {
                    reply[2] = 1;
                    return;
                }
                let mode = BasicMode::from_u8(req[3]);
                let act = req[4].min(39);
                let rt_p = req[5].min(63);
                let rt_r = req[6].min(63);
                let is_global = req[7] != 0;
                let prof = &mut self.hall.profiles[p];
                let hr = &mut self.hall.profiles_hr[p];
                if is_global {
                    prof.global.mode = mode;
                    prof.global.actuation = act;
                    prof.global.rt_press = rt_p;
                    prof.global.rt_release = rt_r;
                    // Clear stale 0.01 mm override when legacy 0.1 mm SET_TRAVEL updates global.
                    hr.global = KeyTravelHr::default();
                } else {
                    for r in 0..ROWS {
                        let o = 8 + r * 3;
                        if o + 2 >= REPORT_SIZE {
                            break;
                        }
                        let mask = (req[o] as u32) | ((req[o + 1] as u32) << 8) | ((req[o + 2] as u32) << 16);
                        for c in 0..COLS {
                            if (mask & (1u32 << c)) != 0 {
                                let cell = r * COLS + c;
                                let k = &mut prof.keys[cell];
                                k.mode = mode;
                                k.actuation = act;
                                k.rt_press = rt_p;
                                k.rt_release = rt_r;
                                hr.keys[cell] = KeyTravelHr::default();
                            }
                        }
                    }
                }
                self.hall.mark_dirty();
                reply[2] = 0;
            }
            0x15 => {
                // SET_ADVANCE_MODE: [p, cmd(0=clear,1=dks,2=gamepad,3=toggle), row, col, data...]
                let (p, cmd, r, c) = (req[2] as usize, req[3], req[4] as usize, req[5] as usize);
                if p >= PROFILE_COUNT || r >= ROWS || c >= COLS {
                    reply[2] = 1;
                    return;
                }
                let prof = &mut self.hall.profiles[p];
                let cell = &mut prof.keys[r * COLS + c];
                match cmd {
                    0 => {
                        cell.advanced = AdvancedMode::None;
                        cell.advanced_data = 0;
                    }
                    1 => {
                        let slot = req[6] as usize;
                        if slot >= DKS_SLOTS {
                            reply[2] = 1;
                            return;
                        }
                        cell.advanced = AdvancedMode::Dks;
                        cell.advanced_data = slot as u8;
                        let dks = &mut prof.dks[slot];
                        dks.shallow_act = req[7];
                        dks.shallow_deact = req[8];
                        dks.deep_act = req[9];
                        dks.deep_deact = req[10];
                        dks.decode_tail(&req[11..27]);
                    }
                    2 => {
                        cell.advanced = AdvancedMode::Gamepad;
                        cell.advanced_data = req[6];
                    }
                    3 => {
                        cell.advanced = AdvancedMode::Toggle;
                        cell.advanced_data = 0;
                    }
                    _ => {
                        reply[2] = 1;
                        return;
                    }
                }
                self.hall.mark_dirty();
                reply[2] = 0;
            }
            0x16 => {
                // SET_SOCD: [p, r1, c1, r2, c2, slot, type]
                let (p, slot) = (req[2] as usize, req[7] as usize);
                if p >= PROFILE_COUNT || slot >= SOCD_SLOTS {
                    reply[2] = 1;
                    return;
                }
                let s = &mut self.hall.profiles[p].socd[slot];
                s.key1_row = req[3];
                s.key1_col = req[4];
                s.key2_row = req[5];
                s.key2_col = req[6];
                s.kind = req[8];
                self.hall.mark_dirty();
                reply[2] = 0;
            }
            0x1E => {
                // RESET_PROFILE
                let p = req[2] as usize;
                if p < PROFILE_COUNT {
                    let names: [&[u8]; PROFILE_COUNT] = [b"Gaming RT", b"Typing", b"Analog Pad"];
                    self.hall.profiles[p] = AnalogProfile::default_named(names[p]);
                    self.hall.profiles_hr[p] = ProfileHr::default();
                    self.hall.mark_dirty();
                    reply[2] = 0;
                    fx.save_nvm = true;
                } else {
                    reply[2] = 1;
                }
            }
            0x1F => {
                // SAVE_PROFILE
                reply[2] = 0;
                fx.save_nvm = true;
            }
            0x20 => {
                // GET_CURVE
                for i in 0..CURVE_POINTS {
                    reply[2 + i * 2] = self.hall.curve[i].x;
                    reply[3 + i * 2] = self.hall.curve[i].y;
                }
            }
            0x21 => {
                // SET_CURVE
                for i in 0..CURVE_POINTS {
                    self.hall.curve[i] = CurvePoint { x: req[2 + i * 2].min(40), y: req[3 + i * 2].min(127) };
                }
                self.hall.mark_dirty();
                reply[2] = 0;
                fx.save_nvm = true;
            }
            0x22 => {
                // GET_GAME_CONTROLLER_MODE
                reply[2] = 0;
                reply[3] = self.hall.gc_mode;
            }
            0x23 => {
                // SET_GAME_CONTROLLER_MODE
                self.hall.gc_mode = req[2];
                self.hall.mark_dirty();
                reply[2] = 0;
                fx.save_nvm = true;
            }
            0x30 => {
                // GET_REALTIME_TRAVEL: req[2]=row, req[3]=col
                let (r, c) = (req[2] as usize, req[3] as usize);
                if r >= ROWS || c >= COLS {
                    reply[2] = 1;
                    return;
                }
                let ki = MATRIX_TO_KEY[r][c] as usize;
                if ki >= KEY_COUNT {
                    reply[2] = 1;
                    return;
                }
                let t_mm = self.hall.travel_mm(ki);
                let tenths = (t_mm * 10.0 + 0.5) as u8;
                let raw6 = (t_mm * 60.0 + 0.5).clamp(0.0, 240.0) as u8;
                let adc = self.hall.raw_adc(ki);
                let cal = self.hall.cal[ki];
                reply[2] = 0;
                reply[3] = r as u8;
                reply[4] = c as u8;
                reply[5] = tenths;
                reply[6] = raw6;
                reply[7..9].copy_from_slice(&adc.to_le_bytes());
                reply[9..11].copy_from_slice(&cal.zero_adc.to_le_bytes());
                reply[11..13].copy_from_slice(&cal.full_adc.to_le_bytes());
                reply[13] = if self.hall.is_pressed(ki) { 0x11 } else { 0x00 };
            }
            0x40 => {
                // CALIBRATE
                match req[2] {
                    2 => {
                        self.hall.start_manual_calibration();
                        reply[2] = 0;
                    }
                    4 => {
                        self.hall.finish_manual_calibration();
                        reply[2] = 0;
                        fx.save_nvm = true;
                    }
                    _ => reply[2] = 1,
                }
            }
            0x41 => {
                // GET_CALIBRATE_STATE
                reply[2] = self.hall.calibrated_flag;
                reply[3] = self.hall.cal_state as u8;
                for r in 0..ROWS {
                    let m = self.hall.cal_done_rows[r];
                    reply[4 + r * 3] = (m & 0xFF) as u8;
                    reply[5 + r * 3] = ((m >> 8) & 0xFF) as u8;
                    reply[6 + r * 3] = ((m >> 16) & 0xFF) as u8;
                }
            }
            0x42 => {
                // GET_CALIBRATED_VALUE
                let (r, c) = (req[2] as usize, req[3] as usize);
                if r >= ROWS || c >= COLS {
                    reply[4] = 1;
                    return;
                }
                let ki = MATRIX_TO_KEY[r][c] as usize;
                if ki >= KEY_COUNT {
                    reply[4] = 1;
                    return;
                }
                let cal = self.hall.cal[ki];
                reply[2] = r as u8;
                reply[3] = c as u8;
                reply[4] = 0;
                reply[5..7].copy_from_slice(&cal.zero_adc.to_le_bytes());
                reply[7..9].copy_from_slice(&cal.full_adc.to_le_bytes());
                reply[9..13].copy_from_slice(&cal.scale().to_le_bytes());
            }
            0x50 => {
                // SET_TRAVEL_HR (0.01 mm precision):
                // [p, mode, act_lo, act_hi, rtp_lo, rtp_hi, rtr_lo, rtr_hi, is_global, row_masks(ROWS*3)]
                let p = req[2] as usize;
                if p >= PROFILE_COUNT {
                    reply[2] = 1;
                    return;
                }
                let mode = BasicMode::from_u8(req[3]);
                let act_hr = u16::from_le_bytes([req[4], req[5]]).min(395);
                let rtp_hr = u16::from_le_bytes([req[6], req[7]]).min(395);
                let rtr_hr = u16::from_le_bytes([req[8], req[9]]).min(395);
                let is_global = req[10] != 0;
                let to_tenth = |v: u16| -> u8 { if v == 0 { 0 } else { ((v + 5) / 10).clamp(1, 39) as u8 } };

                let prof = &mut self.hall.profiles[p];
                let hr = &mut self.hall.profiles_hr[p];
                if is_global {
                    if mode == BasicMode::Global || act_hr == 0 || rtp_hr == 0 {
                        reply[2] = 1;
                        return;
                    }
                    let rtr_eff = if rtr_hr == 0 { rtp_hr } else { rtr_hr };
                    prof.global.mode = mode;
                    prof.global.actuation = to_tenth(act_hr);
                    prof.global.rt_press = to_tenth(rtp_hr);
                    prof.global.rt_release = to_tenth(rtr_eff);
                    hr.global = KeyTravelHr {
                        act_001: act_hr,
                        rt_press_001: rtp_hr,
                        rt_release_001: rtr_eff,
                    };
                } else {
                    for r in 0..ROWS {
                        let o = 11 + r * 3;
                        if o + 2 >= REPORT_SIZE {
                            break;
                        }
                        let mask = (req[o] as u32) | ((req[o + 1] as u32) << 8) | ((req[o + 2] as u32) << 16);
                        for c in 0..COLS {
                            if (mask & (1u32 << c)) != 0 {
                                let cell = r * COLS + c;
                                let k = &mut prof.keys[cell];
                                k.mode = mode;
                                k.actuation = to_tenth(act_hr);
                                k.rt_press = to_tenth(rtp_hr);
                                k.rt_release = to_tenth(rtr_hr);
                                hr.keys[cell] = KeyTravelHr {
                                    act_001: act_hr,
                                    rt_press_001: rtp_hr,
                                    rt_release_001: rtr_hr,
                                };
                            }
                        }
                    }
                }
                self.hall.mark_dirty();
                reply[2] = 0;
            }
            0x51 => {
                // GET_TRAVEL_HR: [p, is_global, row, col] -> [status, mode, act_le16, rtp_le16, rtr_le16]
                let p = req[2] as usize;
                let is_global = req[3] != 0;
                let (r, c) = (req[4] as usize, req[5] as usize);
                if p >= PROFILE_COUNT || (!is_global && (r >= ROWS || c >= COLS)) {
                    reply[2] = 1;
                    return;
                }
                let (mode, act, rtp, rtr) = if is_global {
                    self.hall.resolve_global_hr(p)
                } else {
                    self.hall.resolve_hr(p, r, c)
                };
                reply[2] = 0;
                reply[3] = mode as u8;
                reply[4..6].copy_from_slice(&act.to_le_bytes());
                reply[6..8].copy_from_slice(&rtp.to_le_bytes());
                reply[8..10].copy_from_slice(&rtr.to_le_bytes());
            }
            _ => reply[0] = ID_UNHANDLED,
        }
    }
}

/// Helper to make a 32-byte zero-padded request in tests.
#[cfg(test)]
fn make_req(bytes: &[u8]) -> [u8; REPORT_SIZE] {
    let mut r = [0u8; REPORT_SIZE];
    r[..bytes.len()].copy_from_slice(bytes);
    r
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::board::KEYS;

    #[test]
    fn via_identity_analog_rgb_and_bootloader_roundtrip() {
        let mut core = KeyboardCore::new();
        let mut rep = [0u8; REPORT_SIZE];

        // VIA version == 12
        let (ok, _) = core.handle_raw_hid(&make_req(&[0x01]), 0, &mut rep);
        assert!(ok);
        assert_eq!(u16::from_be_bytes([rep[1], rep[2]]), 12);

        // Keychron/Lodestone identity + features
        core.handle_raw_hid(&make_req(&[0xA2]), 0, &mut rep);
        let feats = u16::from_le_bytes([rep[2], rep[3]]);
        assert_ne!(feats & (1 << 3), 0); // ANALOG_MATRIX
        assert_ne!(feats & (1 << 7), 0); // KEYCHRON_RGB

        // Analog version exposes Continuous RT + Bootloader Jump
        core.handle_raw_hid(&make_req(&[0xA9, 0x01]), 0, &mut rep);
        assert_eq!(rep[3], AMC_EXTENSIONS);

        // Live USB RGB stream writes RAM frame with zero flash save!
        let (should_reply, fx) = core.handle_raw_hid(
            &make_req(&[0xAD, 0, 2, 1, 255, 10, 20, 30, 40, 250]),
            100,
            &mut rep,
        );
        assert!(!should_reply);
        assert!(!fx.save_nvm);
        assert_eq!(core.rgb.live_frame[0], Rgb { r: 255, g: 10, b: 20 });
        assert_eq!(core.rgb.live_frame[1], Rgb { r: 30, g: 40, b: 250 });

        // Safe bootloader jump requires "BOOT" magic
        let (_, fx_bad) = core.handle_raw_hid(&make_req(&[0xAC, b'N', b'O', b'P', b'E']), 0, &mut rep);
        assert!(!fx_bad.enter_bootloader);
        let (_, fx_ok) = core.handle_raw_hid(&make_req(&[0xAC, b'B', b'O', b'O', b'T']), 0, &mut rep);
        assert!(fx_ok.enter_bootloader);

        // Per-key LED index lookup matches board table
        core.handle_raw_hid(&make_req(&[0xA8, 6, 0, 0xFF, 0xFF, 0x03]), 0, &mut rep);
        assert_eq!(rep[2], 0);
        assert_eq!(rep[3], KEYS[0].led);

        // Misc 0xA7 REPORT_RATE_SET (0x0E) + NKRO_SET (0x13) round-trip
        let (_, fx_rate) = core.handle_raw_hid(&make_req(&[0xA7, 0x0E, 1]), 0, &mut rep);
        assert_eq!(rep[0], 0xA7);
        assert_eq!(rep[1], 0x0E);
        assert_eq!(rep[2], 0);
        assert!(fx_rate.save_nvm);
        core.handle_raw_hid(&make_req(&[0xA7, 0x0D]), 0, &mut rep);
        assert_eq!(rep[3], 1);

        let (_, fx_nkro) = core.handle_raw_hid(&make_req(&[0xA7, 0x13, 0]), 0, &mut rep);
        assert_eq!(rep[2], 0);
        assert!(fx_nkro.save_nvm);
        core.handle_raw_hid(&make_req(&[0xA7, 0x12]), 0, &mut rep);
        assert_eq!(rep[3] & 1, 0);

        // Unhandled 0xA7 subcommand (0x04 = LANGUAGE_SET) must return ID_UNHANDLED
        core.handle_raw_hid(&make_req(&[0xA7, 0x04, 0]), 0, &mut rep);
        assert_eq!(rep[0], ID_UNHANDLED);

        // High-res 0.01 mm travel (0xA9 0x50/0x51) + GET_PROFILE_RAW byte 6 payload offset
        let (_, _) = core.handle_raw_hid(
            &make_req(&[0xA9, 0x50, 0, 3, 35, 0, 15, 0, 25, 0, 1]),
            0,
            &mut rep,
        );
        assert_eq!(rep[2], 0);
        core.handle_raw_hid(&make_req(&[0xA9, 0x51, 0, 1, 0, 0]), 0, &mut rep);
        assert_eq!(rep[2], 0);
        assert_eq!(rep[3], 3);
        assert_eq!(u16::from_le_bytes([rep[4], rep[5]]), 35);
        assert_eq!(u16::from_le_bytes([rep[6], rep[7]]), 15);
        assert_eq!(u16::from_le_bytes([rep[8], rep[9]]), 25);

        let mut raw_full = [0u8; PROFILE_RAW_SIZE];
        let mut off = 0usize;
        while off < PROFILE_RAW_SIZE {
            let n = (PROFILE_RAW_SIZE - off).min(26);
            core.handle_raw_hid(
                &make_req(&[0xA9, 0x12, 0, (off & 0xFF) as u8, (off >> 8) as u8, n as u8]),
                0,
                &mut rep,
            );
            raw_full[off..off + n].copy_from_slice(&rep[6..6 + n]);
            off += n;
        }
        let decoded = AnalogProfile::decode_raw(&raw_full).expect("GET_PROFILE_RAW CRC16 must decode cleanly");
        assert_eq!(decoded.global.actuation, 4); // 0.35 mm rounded to 0.4 mm in legacy wire view

        // Tachyon Mode toggle (0xAC "TACH") + Perf telemetry (0xAC "PERF")
        let (_, fx_t) = core.handle_raw_hid(&make_req(&[0xAC, b'T', b'A', b'C', b'H', 1]), 0, &mut rep);
        assert_eq!(rep[1], 0);
        assert_eq!(rep[2], 1);
        assert!(fx_t.save_nvm && fx_t.refresh_rgb);
        core.perf.record_scan(12000, 3000, 2000, 17000, 27000);
        core.handle_raw_hid(&make_req(&[0xAC, b'P', b'E', b'R', b'F', 1]), 0, &mut rep);
        assert_eq!(rep[1], 0);
        assert_eq!(rep[2], 1);
        assert_eq!(u32::from_le_bytes([rep[16], rep[17], rep[18], rep[19]]), 17000);
        assert_eq!(u32::from_le_bytes([rep[20], rep[21], rep[22], rep[23]]), 0);
        assert_eq!(core.perf.max_scan_total_cyc, 0); // reset_peaks requested via req[5] == 1
    }
}
