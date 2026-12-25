//! Data-oriented 8 kHz Hall-Effect DSP, calibration, Rapid Trigger / Continuous RT, DKS,
//! SOCD (incl. Rappy Snappy), Toggle, and Analog Gamepad engine.
//!
//! Data-Oriented Design for Cortex-M4F (AT32F405 @ 216 MHz, single-precision FPU):
//! - Hot/Cold SoA split: 8 kHz DSP state lives in flat `KEY_COUNT`-length arrays (zero AoS padding,
//!   single shared `hist_slot` across all 98 keys instead of 98 per-key counters).
//! - Compile-on-config-change (`bake_active_profile`): resolves global inheritance, float mm
//!   thresholds, reciprocal calibration spans (`inv_span`), and sparse DKS/Toggle/Gamepad/SOCD
//!   lists once per config mutation — zero 2D matrix lookups and zero `VDIV` in the 8 kHz loop.
//! - Degree-4 Horner FMA magnetic-field linearization (`< 0.0005 mm` error vs rational curve,
//!   4 FMA ops instead of a 14-cycle `VDIV`).
//! - Packed 128-bit (`[u32; 4]`) pressed/armed/logical bitsets for 4-instruction dirty checks.
//! - Round-robin thermal drift tracking (2 keys/scan = ~163 Hz/key, 49× less hot-loop work).
//!
//! Wire formats match Lodestone's `src/lib/protocol/analog.ts` (`0xA9` command group) byte-for-byte.

use crate::board::{
    BANK_RANK_TO_KEY, COLS, DKS_SLOTS, DMA_FRAME_LEN, KEYS, KEY_COL, KEY_COUNT, KEY_ROW, KEY_TO_CELL,
    KEY_TO_DMA, MATRIX_CELLS, MATRIX_TO_KEY, PROFILE_COUNT, ROWS, SOCD_SLOTS,
};

pub const FULL_TRAVEL_TENTHS: u8 = 40; // 4.0 mm
pub const PROFILE_NAME_LEN: usize = 30;
pub const CURVE_POINTS: usize = 4;
pub const BITSET_WORDS: usize = 4; // 4 * 32 = 128 >= KEY_COUNT (98)

const MAX_BAKED_TOGGLE: usize = 16;
const MAX_BAKED_GAMEPAD: usize = 32;

/// Default resting & bottom-out ADC counts if neither Rust NVM nor stock flash calibration exists.
pub const DEFAULT_ZERO_ADC: u16 = 2740;
pub const DEFAULT_FULL_ADC: u16 = 1920;

/// Baked basic evaluation mode (already resolved against profile global + advanced overrides).
const BAKED_MODE_REGULAR: u8 = 0;
const BAKED_MODE_RAPID: u8 = 1;
const BAKED_MODE_RAPID_CONT: u8 = 2;
const BAKED_MODE_SUPPRESS: u8 = 3; // DKS / Toggle / Gamepad-without-typing

#[repr(u8)]
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum BasicMode {
    Global = 0,
    Regular = 1,
    Rapid = 2,
    RapidContinuous = 3,
}

impl BasicMode {
    pub fn from_u8(v: u8) -> Self {
        match v & 0x3 {
            1 => Self::Regular,
            2 => Self::Rapid,
            3 => Self::RapidContinuous,
            _ => Self::Global,
        }
    }
}

#[repr(u8)]
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum AdvancedMode {
    None = 0,
    Dks = 3,
    Gamepad = 4,
    Toggle = 5,
}

impl AdvancedMode {
    pub fn from_u8(v: u8) -> Self {
        match v & 0xF {
            3 => Self::Dks,
            4 => Self::Gamepad,
            5 => Self::Toggle,
            _ => Self::None,
        }
    }
}

#[repr(u8)]
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum SocdType {
    None = 0,
    DeeperTravel = 1,
    DeeperTravelSingle = 2,
    LastKeystroke = 3,
    Key1 = 4,
    Key2 = 5,
    Neutral = 6,
}

impl SocdType {
    pub fn from_u8(v: u8) -> Self {
        match v {
            1 => Self::DeeperTravel,
            2 => Self::DeeperTravelSingle,
            3 => Self::LastKeystroke,
            4 => Self::Key1,
            5 => Self::Key2,
            6 => Self::Neutral,
            _ => Self::None,
        }
    }
}

#[repr(u8)]
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum CalibrationState {
    Off = 0,
    ZeroTravelPowerOn = 1,
    ZeroTravelManual = 2,
    FullTravelManual = 3,
    SaveAndExit = 4,
    Clear = 5,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct KeyConfig {
    pub mode: BasicMode,
    /// In 0.1 mm (`0` = inherit profile global).
    pub actuation: u8,
    /// Rapid trigger press sensitivity in 0.1 mm (`0` = inherit global).
    pub rt_press: u8,
    /// Rapid trigger release sensitivity in 0.1 mm (`0` = inherit global).
    pub rt_release: u8,
    pub advanced: AdvancedMode,
    /// DKS slot (`0..19`) or gamepad target (`0..11` half-axes, `13..44` buttons).
    pub advanced_data: u8,
}

impl KeyConfig {
    pub const fn global_default() -> Self {
        Self {
            mode: BasicMode::RapidContinuous,
            actuation: 12, // 1.2 mm
            rt_press: 2,   // 0.2 mm
            rt_release: 2, // 0.2 mm
            advanced: AdvancedMode::None,
            advanced_data: 0,
        }
    }

    pub const fn inherit() -> Self {
        Self {
            mode: BasicMode::Global,
            actuation: 0,
            rt_press: 0,
            rt_release: 0,
            advanced: AdvancedMode::None,
            advanced_data: 0,
        }
    }

    pub fn encode(&self, out: &mut [u8]) {
        let bits: u32 = (self.mode as u32 & 0x3)
            | ((self.actuation as u32 & 0x3F) << 2)
            | ((self.rt_press as u32 & 0x3F) << 8)
            | ((self.rt_release as u32 & 0x3F) << 14)
            | ((self.advanced as u32 & 0xF) << 20);
        out[0] = (bits & 0xFF) as u8;
        out[1] = ((bits >> 8) & 0xFF) as u8;
        out[2] = ((bits >> 16) & 0xFF) as u8;
        out[3] = self.advanced_data;
    }

    pub fn decode(b: &[u8]) -> Self {
        let bits = (b[0] as u32) | ((b[1] as u32) << 8) | ((b[2] as u32) << 16);
        Self {
            mode: BasicMode::from_u8((bits & 0x3) as u8),
            actuation: ((bits >> 2) & 0x3F) as u8,
            rt_press: ((bits >> 8) & 0x3F) as u8,
            rt_release: ((bits >> 14) & 0x3F) as u8,
            advanced: AdvancedMode::from_u8(((bits >> 20) & 0xF) as u8),
            advanced_data: b[3],
        }
    }
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct DksAction {
    pub shallow_act: u8,
    pub shallow_deact: u8,
    pub deep_act: u8,
    pub deep_deact: u8,
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct DksConfig {
    pub shallow_act: u8,
    pub shallow_deact: u8,
    pub deep_act: u8,
    pub deep_deact: u8,
    pub keycodes: [u16; 4],
    pub actions: [DksAction; 4],
}

impl DksConfig {
    pub const SIZE: usize = 19;

    pub fn encode(&self, out: &mut [u8]) {
        let t: u32 = (self.shallow_act as u32 & 0x3F)
            | ((self.shallow_deact as u32 & 0x3F) << 6)
            | ((self.deep_act as u32 & 0x3F) << 12)
            | ((self.deep_deact as u32 & 0x3F) << 18);
        out[0] = (t & 0xFF) as u8;
        out[1] = ((t >> 8) & 0xFF) as u8;
        out[2] = ((t >> 16) & 0xFF) as u8;
        for i in 0..4 {
            out[3 + i * 2] = (self.keycodes[i] & 0xFF) as u8;
            out[4 + i * 2] = (self.keycodes[i] >> 8) as u8;
        }
        for i in 0..4 {
            let a = self.actions[i];
            let p: u16 = (a.shallow_act as u16 & 0x7)
                | ((a.shallow_deact as u16 & 0x7) << 3)
                | ((a.deep_act as u16 & 0x7) << 6)
                | ((a.deep_deact as u16 & 0x7) << 9);
            out[11 + i * 2] = (p & 0xFF) as u8;
            out[12 + i * 2] = (p >> 8) as u8;
        }
    }

    pub fn decode_tail(&mut self, tail: &[u8]) {
        for i in 0..4 {
            self.keycodes[i] = u16::from_le_bytes([tail[i * 2], tail[i * 2 + 1]]);
        }
        for i in 0..4 {
            let p = u16::from_le_bytes([tail[8 + i * 2], tail[9 + i * 2]]);
            self.actions[i] = DksAction {
                shallow_act: (p & 0x7) as u8,
                shallow_deact: ((p >> 3) & 0x7) as u8,
                deep_act: ((p >> 6) & 0x7) as u8,
                deep_deact: ((p >> 9) & 0x7) as u8,
            };
        }
    }

    pub fn decode(b: &[u8]) -> Self {
        let t = (b[0] as u32) | ((b[1] as u32) << 8) | ((b[2] as u32) << 16);
        let mut cfg = Self {
            shallow_act: (t & 0x3F) as u8,
            shallow_deact: ((t >> 6) & 0x3F) as u8,
            deep_act: ((t >> 12) & 0x3F) as u8,
            deep_deact: ((t >> 18) & 0x3F) as u8,
            keycodes: [0; 4],
            actions: [DksAction::default(); 4],
        };
        cfg.decode_tail(&b[3..19]);
        cfg
    }
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct SocdConfig {
    pub key1_row: u8,
    pub key1_col: u8,
    pub key2_row: u8,
    pub key2_col: u8,
    pub kind: u8,
}

impl SocdConfig {
    pub const SIZE: usize = 3;

    pub fn encode(&self, out: &mut [u8]) {
        let bits: u32 = ((self.key1_row as u32) & 0xF)
            | (((self.key1_col as u32) & 0x1F) << 4)
            | (((self.key2_row as u32) & 0xF) << 9)
            | (((self.key2_col as u32) & 0x1F) << 13)
            | (((self.kind as u32) & 0x3F) << 18);
        out[0] = (bits & 0xFF) as u8;
        out[1] = ((bits >> 8) & 0xFF) as u8;
        out[2] = ((bits >> 16) & 0xFF) as u8;
    }

    pub fn decode(b: &[u8]) -> Self {
        let bits = (b[0] as u32) | ((b[1] as u32) << 8) | ((b[2] as u32) << 16);
        Self {
            key1_row: (bits & 0xF) as u8,
            key1_col: ((bits >> 4) & 0x1F) as u8,
            key2_row: ((bits >> 9) & 0xF) as u8,
            key2_col: ((bits >> 13) & 0x1F) as u8,
            kind: ((bits >> 18) & 0x3F) as u8,
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct CurvePoint {
    pub x: u8, // 0..40 (0.1 mm)
    pub y: u8, // 0..127
}

pub const DEFAULT_CURVE: [CurvePoint; CURVE_POINTS] = [
    CurvePoint { x: 2, y: 0 },
    CurvePoint { x: 15, y: 45 },
    CurvePoint { x: 28, y: 95 },
    CurvePoint { x: 38, y: 127 },
];

pub const PROFILE_RAW_SIZE: usize =
    4 * (MATRIX_CELLS + 1) + DKS_SLOTS * DksConfig::SIZE + SOCD_SLOTS * SocdConfig::SIZE + PROFILE_NAME_LEN + 2;

/// Optional 0.01 mm (hundredths of a mm) high-resolution travel override (`0` = inherit / use 0.1 mm coarse).
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct KeyTravelHr {
    pub act_001: u16,
    pub rt_press_001: u16,
    pub rt_release_001: u16,
}

/// High-resolution `0.01 mm` overlay stored alongside `AnalogProfile` so the `908 B` Keychron wire
/// format stays 100% backwards-compatible while enabling Wooting-class `0.01 mm` actuation & RT.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct ProfileHr {
    pub global: KeyTravelHr,
    pub keys: [KeyTravelHr; MATRIX_CELLS],
}

impl Default for ProfileHr {
    fn default() -> Self {
        Self {
            global: KeyTravelHr::default(),
            keys: [KeyTravelHr::default(); MATRIX_CELLS],
        }
    }
}

#[derive(Clone, Copy)]
pub struct AnalogProfile {
    pub global: KeyConfig,
    pub keys: [KeyConfig; MATRIX_CELLS],
    pub dks: [DksConfig; DKS_SLOTS],
    pub socd: [SocdConfig; SOCD_SLOTS],
    pub name: [u8; PROFILE_NAME_LEN],
}

impl AnalogProfile {
    pub fn default_named(name: &[u8]) -> Self {
        let mut p = Self {
            global: KeyConfig::global_default(),
            keys: [KeyConfig::inherit(); MATRIX_CELLS],
            dks: [DksConfig::default(); DKS_SLOTS],
            socd: [SocdConfig::default(); SOCD_SLOTS],
            name: [0u8; PROFILE_NAME_LEN],
        };
        let n = name.len().min(PROFILE_NAME_LEN);
        p.name[..n].copy_from_slice(&name[..n]);
        p
    }

    pub fn resolve(&self, row: usize, col: usize) -> (BasicMode, u8, u8, u8) {
        let k = self.keys[row * COLS + col];
        let g = self.global;
        let mode = if k.mode == BasicMode::Global { g.mode } else { k.mode };
        let act = if k.actuation != 0 { k.actuation } else { g.actuation }.clamp(1, 39);
        let rt_p = if k.rt_press != 0 { k.rt_press } else { g.rt_press }.clamp(1, 39);
        let rt_r = if k.rt_release != 0 {
            k.rt_release
        } else if g.rt_release != 0 {
            g.rt_release
        } else {
            g.rt_press
        }
        .clamp(1, 39);
        (mode, act, rt_p, rt_r)
    }

    pub fn encode_raw(&self, out: &mut [u8; PROFILE_RAW_SIZE]) {
        let mut o = 0;
        self.global.encode(&mut out[o..o + 4]);
        o += 4;
        for k in &self.keys {
            k.encode(&mut out[o..o + 4]);
            o += 4;
        }
        for d in &self.dks {
            d.encode(&mut out[o..o + DksConfig::SIZE]);
            o += DksConfig::SIZE;
        }
        for s in &self.socd {
            s.encode(&mut out[o..o + SocdConfig::SIZE]);
            o += SocdConfig::SIZE;
        }
        out[o..o + PROFILE_NAME_LEN].copy_from_slice(&self.name);
        o += PROFILE_NAME_LEN;
        let crc = crc16_ccitt(&out[..o]);
        out[o] = (crc & 0xFF) as u8;
        out[o + 1] = (crc >> 8) as u8;
    }

    pub fn decode_raw(raw: &[u8; PROFILE_RAW_SIZE]) -> Option<Self> {
        let crc_off = PROFILE_RAW_SIZE - 2;
        let expected = u16::from_le_bytes([raw[crc_off], raw[crc_off + 1]]);
        if crc16_ccitt(&raw[..crc_off]) != expected {
            return None;
        }
        let mut o = 0;
        let global = KeyConfig::decode(&raw[o..o + 4]);
        o += 4;
        let mut keys = [KeyConfig::inherit(); MATRIX_CELLS];
        for k in keys.iter_mut() {
            *k = KeyConfig::decode(&raw[o..o + 4]);
            o += 4;
        }
        let mut dks = [DksConfig::default(); DKS_SLOTS];
        for d in dks.iter_mut() {
            *d = DksConfig::decode(&raw[o..o + DksConfig::SIZE]);
            o += DksConfig::SIZE;
        }
        let mut socd = [SocdConfig::default(); SOCD_SLOTS];
        for s in socd.iter_mut() {
            *s = SocdConfig::decode(&raw[o..o + SocdConfig::SIZE]);
            o += SocdConfig::SIZE;
        }
        let mut name = [0u8; PROFILE_NAME_LEN];
        name.copy_from_slice(&raw[o..o + PROFILE_NAME_LEN]);
        Some(Self { global, keys, dks, socd, name })
    }
}

pub fn crc16_ccitt(data: &[u8]) -> u16 {
    let mut crc = 0xFFFFu16;
    for &b in data {
        crc ^= (b as u16) << 8;
        for _ in 0..8 {
            crc = if (crc & 0x8000) != 0 { (crc << 1) ^ 0x1021 } else { crc << 1 };
        }
    }
    crc
}

#[derive(Clone, Copy)]
pub struct KeyCalibration {
    pub zero_adc: u16,
    pub full_adc: u16,
}

impl KeyCalibration {
    pub const fn default_cal() -> Self {
        Self { zero_adc: DEFAULT_ZERO_ADC, full_adc: DEFAULT_FULL_ADC }
    }

    pub fn scale(&self) -> f32 {
        let span = self.zero_adc.saturating_sub(self.full_adc).max(100) as f32;
        4.0 / span
    }
}

#[derive(Clone, Copy, Default)]
struct BakedDksKey {
    key_idx: u8,
    shallow_act: f32,
    shallow_deact: f32,
    deep_act: f32,
    deep_deact: f32,
    keycodes: [u16; 4],
    actions: [DksAction; 4],
}

#[derive(Clone, Copy, Default)]
struct BakedToggleKey {
    key_idx: u8,
    act_mm: f32,
    rel_mm: f32,
}

#[derive(Clone, Copy, Default)]
struct BakedGamepadKey {
    key_idx: u8,
    target: u8,
    act_mm: f32,
}

#[derive(Clone, Copy, Default)]
struct BakedSocd {
    k1: u8,
    k2: u8,
    kind: u8,
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct GamepadReport {
    /// `[x, y, z, rx, ry, rz]` signed `-127..127`.
    pub axes: [i8; 6],
    /// 32 gamepad buttons.
    pub buttons: u32,
}

/// Complete data-oriented Hall-effect engine holding cold profiles/cal and hot SoA DSP state.
pub struct HallEngine {
    // ---- Cold config / wire storage ----
    pub active_profile: u8,
    pub profiles: [AnalogProfile; PROFILE_COUNT],
    pub profiles_hr: [ProfileHr; PROFILE_COUNT],
    pub cal: [KeyCalibration; KEY_COUNT],
    pub curve: [CurvePoint; CURVE_POINTS],
    /// Bits: bit 0 = XInput/gamepad enabled, bit 1 = allow typing alongside gamepad keys.
    pub gc_mode: u8,
    pub cal_state: CalibrationState,
    pub cal_done_rows: [u32; ROWS],
    pub calibrated_flag: u8,

    // ---- Hot Tier-0 SoA arrays (sequential stride-1 at 8 kHz) ----
    hist0: [u16; KEY_COUNT],
    hist1: [u16; KEY_COUNT],
    hist2: [u16; KEY_COUNT],
    raw_adc: [u16; KEY_COUNT],
    filt_adc: [f32; KEY_COUNT],
    zero_track: [f32; KEY_COUNT],
    /// Precomputed `1.0 / (zero_track - full_adc).max(120.0)` — eliminates 98 `VDIV`s per scan.
    inv_span: [f32; KEY_COUNT],
    travel_mm: [f32; KEY_COUNT],
    rt_anchor: [f32; KEY_COUNT],
    hist_slot: u8,
    pipelined_slot: u8,
    init_done: bool,

    // ---- Packed bitsets (16 B each instead of 98 B) ----
    pressed_bits: [u32; BITSET_WORDS],
    rt_armed_bits: [u32; BITSET_WORDS],
    /// Final post-SOCD pressed bitset (consumed directly by `KeymapEngine` and `RgbEngine`).
    pub logical_bits: [u32; BITSET_WORDS],
    /// Mirrored bool array kept in sync only on bit transitions (0 writes when idle).
    pub logical_pressed: [bool; KEY_COUNT],

    // ---- Hot Tier-1 pre-baked active profile (rebuilt only on config change) ----
    profile_dirty: bool,
    baked_mode: [u8; KEY_COUNT],
    baked_act_mm: [f32; KEY_COUNT],
    baked_rel_mm: [f32; KEY_COUNT],
    baked_rt_press_mm: [f32; KEY_COUNT],
    baked_rt_release_mm: [f32; KEY_COUNT],

    // ---- Tier-2 sparse active feature lists (0 iterations when feature unused!) ----
    baked_dks: [BakedDksKey; DKS_SLOTS],
    baked_dks_len: u8,
    dks_prev_travel: [f32; DKS_SLOTS],
    dks_held: [u8; DKS_SLOTS],

    baked_toggle: [BakedToggleKey; MAX_BAKED_TOGGLE],
    baked_toggle_len: u8,
    toggle_latched_mask: u16,
    toggle_phys_mask: u16,

    baked_gamepad: [BakedGamepadKey; MAX_BAKED_GAMEPAD],
    baked_gamepad_len: u8,
    baked_curve_x: [f32; CURVE_POINTS],
    baked_curve_y: [f32; CURVE_POINTS],
    baked_curve_slope: [f32; CURVE_POINTS - 1],

    baked_socd: [BakedSocd; SOCD_SLOTS],
    baked_socd_len: u8,

    // ---- Tier-3 cold / slow-tick state ----
    rest_stable_ticks: [u16; KEY_COUNT],
    drift_cursor: usize,
    press_tick: [u32; KEY_COUNT],
    cal_zero_acc: [u32; KEY_COUNT],
    cal_zero_cnt: u16,
    scan_tick: u32,

    /// Extra DKS keycodes currently held (up to 16 simultaneous).
    pub dks_active_keycodes: [u16; 16],
    pub dks_active_count: usize,
    pub gamepad: GamepadReport,
}

impl HallEngine {
    /// Initialize a zeroed `HallEngine` directly in-place (for bare-metal `.bss` without large stack copies).
    #[inline(never)]
    pub unsafe fn init_in_place(dst: *mut Self) {
        let default_inv = 1.0 / ((DEFAULT_ZERO_ADC - DEFAULT_FULL_ADC) as f32);
        unsafe {
            core::ptr::write_bytes(dst, 0, 1);
            let eng = &mut *dst;
            let names: [&[u8]; PROFILE_COUNT] = [b"Gaming RT", b"Typing", b"Analog Pad"];
            for p in 0..PROFILE_COUNT {
                eng.profiles[p].global = KeyConfig::global_default();
                for k in eng.profiles[p].keys.iter_mut() {
                    *k = KeyConfig::inherit();
                }
                let n = names[p].len().min(PROFILE_NAME_LEN);
                eng.profiles[p].name[..n].copy_from_slice(&names[p][..n]);
            }
            for c in eng.cal.iter_mut() {
                *c = KeyCalibration::default_cal();
            }
            eng.curve = DEFAULT_CURVE;
            eng.gc_mode = 0x02;
            eng.calibrated_flag = 1;
            for i in 0..KEY_COUNT {
                eng.hist0[i] = DEFAULT_ZERO_ADC;
                eng.hist1[i] = DEFAULT_ZERO_ADC;
                eng.hist2[i] = DEFAULT_ZERO_ADC;
                eng.raw_adc[i] = DEFAULT_ZERO_ADC;
                eng.filt_adc[i] = DEFAULT_ZERO_ADC as f32;
                eng.zero_track[i] = DEFAULT_ZERO_ADC as f32;
                eng.inv_span[i] = default_inv;
            }
            eng.profile_dirty = true;
            eng.bake_active_profile();
        }
    }

    #[inline(never)]
    pub fn new() -> Self {
        let default_inv = 1.0 / ((DEFAULT_ZERO_ADC - DEFAULT_FULL_ADC) as f32);
        let mut eng = Self {
            active_profile: 0,
            profiles: [
                AnalogProfile::default_named(b"Gaming RT"),
                AnalogProfile::default_named(b"Typing"),
                AnalogProfile::default_named(b"Analog Pad"),
            ],
            profiles_hr: [ProfileHr::default(); PROFILE_COUNT],
            cal: [KeyCalibration::default_cal(); KEY_COUNT],
            curve: DEFAULT_CURVE,
            gc_mode: 0x02, // typing allowed by default
            cal_state: CalibrationState::Off,
            cal_done_rows: [0; ROWS],
            calibrated_flag: 1,

            hist0: [DEFAULT_ZERO_ADC; KEY_COUNT],
            hist1: [DEFAULT_ZERO_ADC; KEY_COUNT],
            hist2: [DEFAULT_ZERO_ADC; KEY_COUNT],
            raw_adc: [DEFAULT_ZERO_ADC; KEY_COUNT],
            filt_adc: [DEFAULT_ZERO_ADC as f32; KEY_COUNT],
            zero_track: [DEFAULT_ZERO_ADC as f32; KEY_COUNT],
            inv_span: [default_inv; KEY_COUNT],
            travel_mm: [0.0; KEY_COUNT],
            rt_anchor: [0.0; KEY_COUNT],
            hist_slot: 0,
            pipelined_slot: 0,
            init_done: false,

            pressed_bits: [0; BITSET_WORDS],
            rt_armed_bits: [0; BITSET_WORDS],
            logical_bits: [0; BITSET_WORDS],
            logical_pressed: [false; KEY_COUNT],

            profile_dirty: true,
            baked_mode: [BAKED_MODE_RAPID_CONT; KEY_COUNT],
            baked_act_mm: [1.2; KEY_COUNT],
            baked_rel_mm: [1.08; KEY_COUNT],
            baked_rt_press_mm: [0.2; KEY_COUNT],
            baked_rt_release_mm: [0.2; KEY_COUNT],

            baked_dks: [BakedDksKey::default(); DKS_SLOTS],
            baked_dks_len: 0,
            dks_prev_travel: [0.0; DKS_SLOTS],
            dks_held: [0; DKS_SLOTS],

            baked_toggle: [BakedToggleKey::default(); MAX_BAKED_TOGGLE],
            baked_toggle_len: 0,
            toggle_latched_mask: 0,
            toggle_phys_mask: 0,

            baked_gamepad: [BakedGamepadKey::default(); MAX_BAKED_GAMEPAD],
            baked_gamepad_len: 0,
            baked_curve_x: [2.0, 15.0, 28.0, 38.0],
            baked_curve_y: [0.0, 45.0, 95.0, 127.0],
            baked_curve_slope: [0.0; CURVE_POINTS - 1],

            baked_socd: [BakedSocd::default(); SOCD_SLOTS],
            baked_socd_len: 0,

            rest_stable_ticks: [0; KEY_COUNT],
            drift_cursor: 0,
            press_tick: [0; KEY_COUNT],
            cal_zero_acc: [0; KEY_COUNT],
            cal_zero_cnt: 0,
            scan_tick: 0,

            dks_active_keycodes: [0; 16],
            dks_active_count: 0,
            gamepad: GamepadReport::default(),
        };
        eng.bake_active_profile();
        eng
    }

    /// Flag active profile/curve/calibration tables for re-baking before next scan.
    #[inline]
    pub fn mark_dirty(&mut self) {
        self.profile_dirty = true;
    }

    /// Resolve effective `(mode, act_001, rt_press_001, rt_release_001)` in `0.01 mm` units (`1..=395`).
    pub fn resolve_hr(&self, prof_idx: usize, row: usize, col: usize) -> (BasicMode, u16, u16, u16) {
        let p = prof_idx.min(PROFILE_COUNT - 1);
        let profile = &self.profiles[p];
        let hr = &self.profiles_hr[p];
        let cell = row * COLS + col;
        let k = profile.keys[cell];
        let g = profile.global;
        let kh = hr.keys[cell];
        let gh = hr.global;

        let mode = if k.mode == BasicMode::Global { g.mode } else { k.mode };
        let act = if kh.act_001 != 0 {
            kh.act_001
        } else if k.actuation != 0 {
            k.actuation as u16 * 10
        } else if gh.act_001 != 0 {
            gh.act_001
        } else {
            g.actuation as u16 * 10
        }
        .clamp(1, 395);

        let rt_p = if kh.rt_press_001 != 0 {
            kh.rt_press_001
        } else if k.rt_press != 0 {
            k.rt_press as u16 * 10
        } else if gh.rt_press_001 != 0 {
            gh.rt_press_001
        } else {
            g.rt_press as u16 * 10
        }
        .clamp(1, 395);

        let rt_r = if kh.rt_release_001 != 0 {
            kh.rt_release_001
        } else if k.rt_release != 0 {
            k.rt_release as u16 * 10
        } else if gh.rt_release_001 != 0 {
            gh.rt_release_001
        } else if g.rt_release != 0 {
            g.rt_release as u16 * 10
        } else {
            rt_p
        }
        .clamp(1, 395);

        (mode, act, rt_p, rt_r)
    }

    /// Resolve effective global `(mode, act_001, rt_press_001, rt_release_001)` in `0.01 mm` units.
    pub fn resolve_global_hr(&self, prof_idx: usize) -> (BasicMode, u16, u16, u16) {
        let p = prof_idx.min(PROFILE_COUNT - 1);
        let g = self.profiles[p].global;
        let gh = self.profiles_hr[p].global;
        let act = if gh.act_001 != 0 { gh.act_001 } else { g.actuation as u16 * 10 }.clamp(1, 395);
        let rt_p = if gh.rt_press_001 != 0 { gh.rt_press_001 } else { g.rt_press as u16 * 10 }.clamp(1, 395);
        let rt_r = if gh.rt_release_001 != 0 {
            gh.rt_release_001
        } else if g.rt_release != 0 {
            g.rt_release as u16 * 10
        } else {
            rt_p
        }
        .clamp(1, 395);
        (g.mode, act, rt_p, rt_r)
    }

    /// Re-compile cold profile + curve + calibration into flat hot SoA arrays.
    /// Called only on configuration/profile changes — never during steady-state 8 kHz scanning.
    pub fn bake_active_profile(&mut self) {
        self.profile_dirty = false;
        let prof_idx = (self.active_profile as usize).min(PROFILE_COUNT - 1);
        let allow_gp_typing = (self.gc_mode & 0x02) != 0;

        let mut dks_len = 0usize;
        let mut tog_len = 0usize;
        let mut gp_len = 0usize;

        for i in 0..KEY_COUNT {
            let r = KEY_ROW[i] as usize;
            let c = KEY_COL[i] as usize;
            let cell_cfg = self.profiles[prof_idx].keys[KEY_TO_CELL[i] as usize];
            let (mode, act_001, rt_p_001, rt_r_001) = self.resolve_hr(prof_idx, r, c);
            let act_mm = act_001 as f32 * 0.01;

            self.baked_act_mm[i] = act_mm;
            self.baked_rel_mm[i] = if act_mm > 0.16 {
                act_mm - 0.12
            } else {
                (act_mm * 0.5).max(0.01)
            };
            self.baked_rt_press_mm[i] = rt_p_001 as f32 * 0.01;
            self.baked_rt_release_mm[i] = rt_r_001 as f32 * 0.01;
            let profile = &self.profiles[prof_idx];

            let basic_code = match mode {
                BasicMode::Regular | BasicMode::Global => BAKED_MODE_REGULAR,
                BasicMode::Rapid => BAKED_MODE_RAPID,
                BasicMode::RapidContinuous => BAKED_MODE_RAPID_CONT,
            };

            self.baked_mode[i] = match cell_cfg.advanced {
                AdvancedMode::None => basic_code,
                AdvancedMode::Dks => {
                    let slot = cell_cfg.advanced_data as usize;
                    if slot < DKS_SLOTS && dks_len < DKS_SLOTS {
                        let d = profile.dks[slot];
                        self.baked_dks[dks_len] = BakedDksKey {
                            key_idx: i as u8,
                            shallow_act: d.shallow_act as f32 * 0.1,
                            shallow_deact: d.shallow_deact as f32 * 0.1,
                            deep_act: d.deep_act as f32 * 0.1,
                            deep_deact: d.deep_deact as f32 * 0.1,
                            keycodes: d.keycodes,
                            actions: d.actions,
                        };
                        dks_len += 1;
                    }
                    BAKED_MODE_SUPPRESS
                }
                AdvancedMode::Toggle => {
                    if tog_len < MAX_BAKED_TOGGLE {
                        self.baked_toggle[tog_len] = BakedToggleKey {
                            key_idx: i as u8,
                            act_mm,
                            rel_mm: (act_mm - 0.15).max(0.05),
                        };
                        tog_len += 1;
                    }
                    BAKED_MODE_SUPPRESS
                }
                AdvancedMode::Gamepad => {
                    if gp_len < MAX_BAKED_GAMEPAD {
                        self.baked_gamepad[gp_len] = BakedGamepadKey {
                            key_idx: i as u8,
                            target: cell_cfg.advanced_data,
                            act_mm,
                        };
                        gp_len += 1;
                    }
                    if allow_gp_typing { basic_code } else { BAKED_MODE_SUPPRESS }
                }
            };

            let span = (self.zero_track[i] - self.cal[i].full_adc as f32).max(120.0);
            self.inv_span[i] = 1.0 / span;
        }

        self.baked_dks_len = dks_len as u8;
        self.baked_toggle_len = tog_len as u8;
        self.baked_gamepad_len = gp_len as u8;

        // Pre-resolve active SOCD pairs into dense key indices.
        let mut socd_len = 0usize;
        let profile = &self.profiles[prof_idx];
        for s in &profile.socd {
            let kind = SocdType::from_u8(s.kind);
            if kind == SocdType::None {
                continue;
            }
            let (r1, c1, r2, c2) = (s.key1_row as usize, s.key1_col as usize, s.key2_row as usize, s.key2_col as usize);
            if r1 >= ROWS || c1 >= COLS || r2 >= ROWS || c2 >= COLS {
                continue;
            }
            let k1 = MATRIX_TO_KEY[r1][c1] as usize;
            let k2 = MATRIX_TO_KEY[r2][c2] as usize;
            if k1 < KEY_COUNT && k2 < KEY_COUNT && k1 != k2 && socd_len < SOCD_SLOTS {
                self.baked_socd[socd_len] = BakedSocd { k1: k1 as u8, k2: k2 as u8, kind: kind as u8 };
                socd_len += 1;
            }
        }
        self.baked_socd_len = socd_len as u8;

        // Precompute piecewise-linear curve slopes (eliminates division in gamepad evaluation).
        for i in 0..CURVE_POINTS {
            self.baked_curve_x[i] = self.curve[i].x as f32;
            self.baked_curve_y[i] = self.curve[i].y as f32;
        }
        for i in 0..(CURVE_POINTS - 1) {
            let dx = self.baked_curve_x[i + 1] - self.baked_curve_x[i];
            self.baked_curve_slope[i] = if dx > 0.0 {
                (self.baked_curve_y[i + 1] - self.baked_curve_y[i]) / dx
            } else {
                0.0
            };
        }
    }

    /// Load stock NJ98-CP V4S factory calibration directly from flash arrays (`rest_adc[128]`, `bot_adc[128]`).
    pub fn load_stock_calibration(&mut self, rest_slots: &[u16; 128], bot_slots: &[u16; 128]) {
        let mut valid = 0usize;
        for (i, k) in KEYS.iter().enumerate() {
            let slot = k.stock_slot();
            let z = rest_slots[slot];
            let f = bot_slots[slot];
            if (1500..=3900).contains(&z) && (500..=3500).contains(&f) && z > f + 200 {
                self.cal[i] = KeyCalibration { zero_adc: z, full_adc: f };
                self.zero_track[i] = z as f32;
                self.filt_adc[i] = z as f32;
                self.inv_span[i] = 1.0 / ((z - f) as f32).max(120.0);
                valid += 1;
            }
        }
        if valid >= KEY_COUNT / 2 {
            self.calibrated_flag = 1;
        }
        self.profile_dirty = true;
    }

    #[inline(always)]
    pub fn is_pressed(&self, key_idx: usize) -> bool {
        (self.logical_bits[key_idx >> 5] & (1u32 << (key_idx & 31))) != 0
    }

    #[inline(always)]
    pub fn travel_mm(&self, key_idx: usize) -> f32 {
        self.travel_mm[key_idx]
    }

    /// Normalized travel `0.0..1.0` for lighting shaders.
    #[inline(always)]
    pub fn travel_norm(&self, key_idx: usize) -> f32 {
        (self.travel_mm[key_idx] * 0.25).clamp(0.0, 1.0)
    }

    /// Fill a contiguous normalized travel buffer for the RGB engine (1 multiply/key, auto-vectorizable).
    #[inline]
    pub fn fill_travel_norm(&self, out: &mut [f32; KEY_COUNT]) {
        for i in 0..KEY_COUNT {
            out[i] = self.travel_mm[i] * 0.25;
        }
    }

    #[inline(always)]
    pub fn raw_adc(&self, key_idx: usize) -> u16 {
        self.raw_adc[key_idx]
    }

    pub fn start_manual_calibration(&mut self) {
        self.cal_state = CalibrationState::ZeroTravelManual;
        self.cal_done_rows = [0; ROWS];
        self.cal_zero_acc = [0; KEY_COUNT];
        self.cal_zero_cnt = 0;
    }

    pub fn finish_manual_calibration(&mut self) {
        self.cal_state = CalibrationState::Off;
        self.calibrated_flag = 1;
        for i in 0..KEY_COUNT {
            self.zero_track[i] = self.cal[i].zero_adc as f32;
            let span = (self.zero_track[i] - self.cal[i].full_adc as f32).max(120.0);
            self.inv_span[i] = 1.0 / span;
        }
        self.profile_dirty = true;
    }

    /// Gather one raw 7-bank × 16-rank AT32F405 ADC1 DMA frame into key order and run one 8 kHz scan.
    #[inline]
    pub fn process_dma_frame(&mut self, dma_banks: &[u16; DMA_FRAME_LEN]) {
        let mut ordered = [0u16; KEY_COUNT];
        for i in 0..KEY_COUNT {
            ordered[i] = dma_banks[KEY_TO_DMA[i] as usize];
        }
        self.process_scan(&ordered);
    }

    /// Begin a hardware-pipelined 7-bank scan (returns `false` when in calibration or first boot scan,
    /// in which case caller falls back to full `scan_all_7_banks` + `process_dma_frame`).
    #[inline]
    pub fn begin_pipelined_scan(&mut self) -> bool {
        if self.cal_state != CalibrationState::Off || !self.init_done {
            return false;
        }
        self.scan_tick = self.scan_tick.wrapping_add(1);
        if self.profile_dirty {
            self.bake_active_profile();
        }
        let slot = self.hist_slot;
        self.hist_slot = if slot == 2 { 0 } else { slot + 1 };
        self.pipelined_slot = slot;
        true
    }

    /// Process ranks `rank_start..rank_end` of completed ADC bank `bank` (`0..7`) directly from DMA buffer.
    /// Designed to execute in parallel with the next bank's 74HC4051 mux settle and ADC1 DMA burst!
    #[inline]
    pub fn process_bank_ranks(&mut self, bank: usize, dma_bank: &[u16; 16], rank_start: usize, rank_end: usize) {
        let slot = self.pipelined_slot;
        let tick = self.scan_tick;
        let map = &BANK_RANK_TO_KEY[bank];
        let mut next_pressed = self.pressed_bits;
        let mut next_armed = self.rt_armed_bits;
        for rank in rank_start..rank_end {
            let ki = map[rank] as usize;
            if ki < KEY_COUNT {
                self.process_one_key(ki, dma_bank[rank], slot, tick, &mut next_pressed, &mut next_armed);
            }
        }
        self.pressed_bits = next_pressed;
        self.rt_armed_bits = next_armed;
    }

    /// Complete a hardware-pipelined 7-bank scan (2-key thermal drift, sparse Toggle/DKS/Gamepad/SOCD).
    #[inline]
    pub fn finish_pipelined_scan(&mut self) {
        let tick = self.scan_tick;
        let prev_logical_bits = self.logical_bits;
        let next_pressed = self.pressed_bits;
        let next_armed = self.rt_armed_bits;
        self.finish_scan_tail(tick, prev_logical_bits, next_pressed, next_armed);
    }

    #[inline(always)]
    fn process_one_key(
        &mut self,
        i: usize,
        s: u16,
        slot: u8,
        tick: u32,
        next_pressed: &mut [u32; BITSET_WORDS],
        next_armed: &mut [u32; BITSET_WORDS],
    ) {
        self.raw_adc[i] = s;
        let (h0, h1, h2) = match slot {
            0 => {
                self.hist0[i] = s;
                (s, self.hist1[i], self.hist2[i])
            }
            1 => {
                self.hist1[i] = s;
                (self.hist0[i], s, self.hist2[i])
            }
            _ => {
                self.hist2[i] = s;
                (self.hist0[i], self.hist1[i], s)
            }
        };
        let med = median3(h0, h1, h2) as f32;
        let filt = self.filt_adc[i];
        let err = med - filt;
        let ad = abs_f32(err);
        let alpha = if ad > 14.0 {
            0.65
        } else if ad > 4.0 {
            0.40
        } else {
            0.22
        };
        let new_filt = filt + alpha * err;
        self.filt_adc[i] = new_filt;

        // Zero-VDIV degree-4 Horner FMA linearization (max error 0.00046 mm vs exact rational).
        let raw_drop = self.zero_track[i] - new_filt;
        let cur = if raw_drop <= 6.0 {
            0.0
        } else {
            let u = (raw_drop * self.inv_span[i]).clamp(0.0, 1.0);
            let mm = u * (6.185_797_6 + u * (-3.271_375_1 + u * (1.415_033_2 - 0.329_455_8 * u)));
            mm.clamp(0.0, 4.0)
        };
        self.travel_mm[i] = cur;

        let word = i >> 5;
        let mask = 1u32 << (i & 31);
        let was_pressed = (next_pressed[word] & mask) != 0;
        let mode = self.baked_mode[i];
        let mut now_pressed = was_pressed;

        if mode == BAKED_MODE_RAPID_CONT || mode == BAKED_MODE_RAPID {
            let act_mm = self.baked_act_mm[i];
            let armed = (next_armed[word] & mask) != 0;
            if !armed {
                if cur >= act_mm {
                    next_armed[word] |= mask;
                    now_pressed = true;
                    self.rt_anchor[i] = cur;
                } else {
                    now_pressed = false;
                }
            } else {
                let disarm_pt = if mode == BAKED_MODE_RAPID_CONT {
                    0.05
                } else {
                    (act_mm - 0.05).max(0.05)
                };
                if cur <= disarm_pt {
                    next_armed[word] &= !mask;
                    now_pressed = false;
                    self.rt_anchor[i] = 0.0;
                } else if was_pressed {
                    let anc = self.rt_anchor[i];
                    if cur > anc {
                        self.rt_anchor[i] = cur;
                    } else if anc - cur >= self.baked_rt_release_mm[i] {
                        now_pressed = false;
                        self.rt_anchor[i] = cur;
                    }
                } else {
                    let anc = self.rt_anchor[i];
                    if cur < anc {
                        self.rt_anchor[i] = cur;
                    } else if cur - anc >= self.baked_rt_press_mm[i] {
                        now_pressed = true;
                        self.rt_anchor[i] = cur;
                    }
                }
            }
        } else if mode == BAKED_MODE_REGULAR {
            next_armed[word] &= !mask;
            if was_pressed {
                if cur < self.baked_rel_mm[i] {
                    now_pressed = false;
                }
            } else if cur >= self.baked_act_mm[i] {
                now_pressed = true;
            }
        } else {
            // BAKED_MODE_SUPPRESS (handled by sparse Toggle / DKS / Gamepad passes below)
            now_pressed = false;
        }

        if now_pressed {
            next_pressed[word] |= mask;
            if !was_pressed {
                self.press_tick[i] = tick;
            }
        } else {
            next_pressed[word] &= !mask;
        }
    }

    /// Process one full-board Hall-effect ADC scan (called at 8 kHz).
    pub fn process_scan(&mut self, raw_samples: &[u16; KEY_COUNT]) {
        self.scan_tick = self.scan_tick.wrapping_add(1);

        if self.cal_state != CalibrationState::Off {
            self.process_calibration_scan(raw_samples);
            return;
        }

        if self.profile_dirty {
            self.bake_active_profile();
        }

        // 1. Seed history buffers on very first scan after boot.
        if !self.init_done {
            self.init_done = true;
            for i in 0..KEY_COUNT {
                let s = raw_samples[i];
                self.hist0[i] = s;
                self.hist1[i] = s;
                self.hist2[i] = s;
                self.raw_adc[i] = s;
                self.filt_adc[i] = s as f32;
                self.zero_track[i] = self.cal[i].zero_adc as f32;
                self.inv_span[i] = 1.0 / (self.zero_track[i] - self.cal[i].full_adc as f32).max(120.0);
            }
        }

        let slot = self.hist_slot;
        self.hist_slot = if slot == 2 { 0 } else { slot + 1 };

        // 2+3. Single-pass zero-memcpy ingest + DSP over all 98 keys.
        let tick = self.scan_tick;
        let prev_logical_bits = self.logical_bits;
        let mut next_pressed = self.pressed_bits;
        let mut next_armed = self.rt_armed_bits;

        for i in 0..KEY_COUNT {
            self.process_one_key(i, raw_samples[i], slot, tick, &mut next_pressed, &mut next_armed);
        }

        self.finish_scan_tail(tick, prev_logical_bits, next_pressed, next_armed);
    }

    #[inline(always)]
    fn finish_scan_tail(
        &mut self,
        tick: u32,
        prev_logical_bits: [u32; BITSET_WORDS],
        mut next_pressed: [u32; BITSET_WORDS],
        next_armed: [u32; BITSET_WORDS],
    ) {
        // 4. Round-robin thermal rest-drift tracking: 2 keys/scan (~163 Hz/key, 49× less 8 kHz work).
        for _ in 0..2 {
            let i = self.drift_cursor;
            self.drift_cursor = if i + 1 >= KEY_COUNT { 0 } else { i + 1 };
            let word = i >> 5;
            let mask = 1u32 << (i & 31);
            let filt = self.filt_adc[i];
            let zt = self.zero_track[i];
            let cal_z = self.cal[i].zero_adc as f32;
            if abs_f32(zt - filt) < 16.0
                && (next_pressed[word] & mask) == 0
                && abs_f32(filt - cal_z) < 90.0
            {
                if self.rest_stable_ticks[i] < 41 {
                    // ~250 ms at 163 Hz/key
                    self.rest_stable_ticks[i] += 1;
                } else {
                    let new_zt = zt + 0.08 * (filt - zt);
                    self.zero_track[i] = new_zt;
                    self.inv_span[i] = 1.0 / (new_zt - self.cal[i].full_adc as f32).max(120.0);
                }
            } else {
                self.rest_stable_ticks[i] = 0;
            }
        }

        // 5. Sparse Toggle keys (0 iterations when unused).
        let tog_len = self.baked_toggle_len as usize;
        for ti in 0..tog_len {
            let t = self.baked_toggle[ti];
            let ki = t.key_idx as usize;
            let bit = 1u16 << ti;
            let was_phys = (self.toggle_phys_mask & bit) != 0;
            let down = self.travel_mm[ki] >= if was_phys { t.rel_mm } else { t.act_mm };
            if down && !was_phys {
                self.toggle_latched_mask ^= bit;
            }
            if down {
                self.toggle_phys_mask |= bit;
            } else {
                self.toggle_phys_mask &= !bit;
            }
            let word = ki >> 5;
            let mask = 1u32 << (ki & 31);
            if (self.toggle_latched_mask & bit) != 0 {
                if (next_pressed[word] & mask) == 0 {
                    self.press_tick[ki] = tick;
                }
                next_pressed[word] |= mask;
            } else {
                next_pressed[word] &= !mask;
            }
        }

        // 6. Sparse DKS keys (0 iterations when unused).
        self.dks_active_count = 0;
        let dks_len = self.baked_dks_len as usize;
        for di in 0..dks_len {
            let d = self.baked_dks[di];
            let ki = d.key_idx as usize;
            let cur = self.travel_mm[ki];
            let prv = self.dks_prev_travel[di];
            self.dks_prev_travel[di] = cur;
            let mut held = self.dks_held[di];
            for j in 0..4 {
                let kc = d.keycodes[j];
                if kc == 0 {
                    continue;
                }
                let a = d.actions[j];
                let bit = 1u8 << j;
                if prv < d.shallow_act && cur >= d.shallow_act {
                    apply_dks_op(&mut held, bit, a.shallow_act);
                }
                if prv < d.deep_act && cur >= d.deep_act {
                    apply_dks_op(&mut held, bit, a.deep_act);
                }
                if prv >= d.deep_deact && cur < d.deep_deact {
                    apply_dks_op(&mut held, bit, a.deep_deact);
                }
                if prv >= d.shallow_deact && cur < d.shallow_deact {
                    apply_dks_op(&mut held, bit, a.shallow_deact);
                }
                if cur <= 0.05 {
                    held &= !bit;
                }
                if (held & bit) != 0 && self.dks_active_count < self.dks_active_keycodes.len() {
                    self.dks_active_keycodes[self.dks_active_count] = kc;
                    self.dks_active_count += 1;
                }
            }
            self.dks_held[di] = held;
        }

        // 7. Sparse Analog Gamepad keys (0 iterations when unused).
        let gp_len = self.baked_gamepad_len as usize;
        if gp_len > 0 {
            let mut gp_axes_f = [0.0f32; 6];
            let mut gp_buttons = 0u32;
            for gi in 0..gp_len {
                let g = self.baked_gamepad[gi];
                let travel = self.travel_mm[g.key_idx as usize];
                if g.target < 12 {
                    let mag = self.eval_baked_curve(travel);
                    let axis = (g.target >> 1) as usize;
                    let sign = if (g.target & 1) == 0 { -1.0 } else { 1.0 };
                    gp_axes_f[axis] += sign * mag;
                } else if g.target >= 13 && g.target < 45 && travel >= g.act_mm {
                    gp_buttons |= 1u32 << (g.target - 13);
                }
            }
            for a in 0..6 {
                self.gamepad.axes[a] = gp_axes_f[a].clamp(-127.0, 127.0) as i8;
            }
            self.gamepad.buttons = gp_buttons;
        } else {
            self.gamepad = GamepadReport::default();
        }

        self.pressed_bits = next_pressed;
        self.rt_armed_bits = next_armed;

        // 8. Sparse pre-baked SOCD pairs (incl. DeeperTravel = Wooting Rappy Snappy!).
        let mut logical = next_pressed;
        let socd_len = self.baked_socd_len as usize;
        for si in 0..socd_len {
            let s = self.baked_socd[si];
            let k1 = s.k1 as usize;
            let k2 = s.k2 as usize;
            let w1 = k1 >> 5;
            let m1 = 1u32 << (k1 & 31);
            let w2 = k2 >> 5;
            let m2 = 1u32 << (k2 & 31);
            if (logical[w1] & m1) == 0 || (logical[w2] & m2) == 0 {
                continue;
            }
            match SocdType::from_u8(s.kind) {
                SocdType::DeeperTravel | SocdType::DeeperTravelSingle => {
                    let t1 = self.travel_mm[k1];
                    let t2 = self.travel_mm[k2];
                    if t1 > t2 + 0.03 {
                        logical[w2] &= !m2;
                    } else if t2 > t1 + 0.03 {
                        logical[w1] &= !m1;
                    } else if self.press_tick[k1] >= self.press_tick[k2] {
                        logical[w2] &= !m2;
                    } else {
                        logical[w1] &= !m1;
                    }
                }
                SocdType::LastKeystroke => {
                    if self.press_tick[k1] >= self.press_tick[k2] {
                        logical[w2] &= !m2;
                    } else {
                        logical[w1] &= !m1;
                    }
                }
                SocdType::Key1 => logical[w2] &= !m2,
                SocdType::Key2 => logical[w1] &= !m1,
                SocdType::Neutral => {
                    logical[w1] &= !m1;
                    logical[w2] &= !m2;
                }
                SocdType::None => {}
            }
        }

        self.logical_bits = logical;

        // Sync `logical_pressed` bool array ONLY on changed bits (0 writes when steady!).
        for w in 0..BITSET_WORDS {
            let mut diff = prev_logical_bits[w] ^ logical[w];
            while diff != 0 {
                let bit = diff.trailing_zeros() as usize;
                diff &= diff - 1;
                let ki = (w << 5) + bit;
                if ki < KEY_COUNT {
                    self.logical_pressed[ki] = (logical[w] & (1u32 << bit)) != 0;
                }
            }
        }
    }

    #[cold]
    fn process_calibration_scan(&mut self, raw_samples: &[u16; KEY_COUNT]) {
        if self.cal_state == CalibrationState::ZeroTravelManual {
            for i in 0..KEY_COUNT {
                self.raw_adc[i] = raw_samples[i];
                self.cal_zero_acc[i] = self.cal_zero_acc[i].wrapping_add(raw_samples[i] as u32);
            }
            self.cal_zero_cnt += 1;
            if self.cal_zero_cnt >= 128 {
                for i in 0..KEY_COUNT {
                    let avg = (self.cal_zero_acc[i] / self.cal_zero_cnt as u32) as u16;
                    self.cal[i].zero_adc = avg;
                    self.cal[i].full_adc = avg.saturating_sub(250);
                    self.zero_track[i] = avg as f32;
                    self.filt_adc[i] = avg as f32;
                    self.inv_span[i] = 1.0 / 250.0;
                }
                self.init_done = true;
                self.cal_state = CalibrationState::FullTravelManual;
                self.cal_done_rows = [0; ROWS];
            }
        } else if self.cal_state == CalibrationState::FullTravelManual {
            for i in 0..KEY_COUNT {
                let s = raw_samples[i];
                self.raw_adc[i] = s;
                if s < self.cal[i].full_adc && self.cal[i].zero_adc.saturating_sub(s) <= 2200 {
                    self.cal[i].full_adc = s;
                    self.inv_span[i] = 1.0 / (self.zero_track[i] - s as f32).max(120.0);
                }
                if self.cal[i].zero_adc.saturating_sub(self.cal[i].full_adc) >= 450 {
                    self.cal_done_rows[KEY_ROW[i] as usize] |= 1u32 << KEY_COL[i];
                }
            }
        }
        self.logical_bits = [0; BITSET_WORDS];
        self.logical_pressed = [false; KEY_COUNT];
        self.dks_active_count = 0;
    }

    #[inline(always)]
    fn eval_baked_curve(&self, travel_mm: f32) -> f32 {
        let x = travel_mm * 10.0;
        if x <= self.baked_curve_x[0] {
            return self.baked_curve_y[0];
        }
        for i in 0..(CURVE_POINTS - 1) {
            if x <= self.baked_curve_x[i + 1] {
                return self.baked_curve_y[i] + (x - self.baked_curve_x[i]) * self.baked_curve_slope[i];
            }
        }
        self.baked_curve_y[CURVE_POINTS - 1]
    }
}

#[inline(always)]
fn apply_dks_op(held: &mut u8, bit: u8, op: u8) {
    match op & 0x3 {
        1 => *held &= !bit,
        2 | 3 => *held |= bit,
        _ => {}
    }
}

#[inline(always)]
fn median3(a: u16, b: u16, c: u16) -> u16 {
    let max_ab = if a > b { a } else { b };
    let min_ab = if a < b { a } else { b };
    if c > max_ab {
        max_ab
    } else if c < min_ab {
        min_ab
    } else {
        c
    }
}

#[inline(always)]
fn abs_f32(x: f32) -> f32 {
    if x < 0.0 { -x } else { x }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn settle_key(eng: &mut HallEngine, key: usize, adc: u16, n: usize) {
        let mut samples = [DEFAULT_ZERO_ADC; KEY_COUNT];
        samples[key] = adc;
        for _ in 0..n {
            eng.process_scan(&samples);
        }
    }

    #[test]
    fn continuous_rapid_trigger_actuates_releases_and_retriggers_above_actuation() {
        let mut eng = HallEngine::new();
        settle_key(&mut eng, 0, DEFAULT_ZERO_ADC, 10);
        assert!(!eng.is_pressed(0));

        // Press to ~2.0 mm (ADC ~2350)
        settle_key(&mut eng, 0, 2350, 15);
        assert!(eng.is_pressed(0));
        assert!(eng.logical_pressed[0]);
        assert!(eng.travel_mm(0) > 1.5);

        // Lift above the 1.2 mm actuation point (to ~0.84 mm, ADC 2620) -> releases immediately!
        settle_key(&mut eng, 0, 2620, 15);
        assert!(!eng.is_pressed(0));

        // Re-press by >0.2 mm while STILL above 1.2 mm actuation (~1.09 mm, ADC 2580) -> Continuous RT re-triggers!
        let lifted_mm = eng.travel_mm(0);
        assert!(lifted_mm > 0.2 && lifted_mm < 1.0, "expected lifted_mm in (0.2, 1.0), got {lifted_mm}");
        settle_key(&mut eng, 0, 2580, 15);
        assert!(eng.travel_mm(0) < 1.2, "re-trigger happened above 1.2 mm actuation point");
        assert!(eng.is_pressed(0));

        // Release all the way to rest -> disarms cleanly without sticking!
        settle_key(&mut eng, 0, DEFAULT_ZERO_ADC, 15);
        assert!(!eng.is_pressed(0));
        assert_eq!(eng.travel_mm(0), 0.0);
    }

    #[test]
    fn rappy_snappy_deeper_travel_wins() {
        let mut eng = HallEngine::new();
        eng.profiles[0].socd[0] = SocdConfig {
            key1_row: 3,
            key1_col: 1,
            key2_row: 3,
            key2_col: 3,
            kind: SocdType::DeeperTravel as u8,
        };
        eng.mark_dirty();
        let ka = MATRIX_TO_KEY[3][1] as usize;
        let kd = MATRIX_TO_KEY[3][3] as usize;

        let mut samples = [DEFAULT_ZERO_ADC; KEY_COUNT];
        samples[ka] = 2400;
        samples[kd] = 2100;
        for _ in 0..20 {
            eng.process_scan(&samples);
        }
        assert!(!eng.is_pressed(ka));
        assert!(eng.is_pressed(kd));

        samples[ka] = 1950;
        samples[kd] = 2300;
        for _ in 0..20 {
            eng.process_scan(&samples);
        }
        assert!(eng.is_pressed(ka));
        assert!(!eng.is_pressed(kd));
    }

    #[test]
    fn dks_four_stage_and_gamepad_curve_work() {
        let mut eng = HallEngine::new();
        let kw = MATRIX_TO_KEY[2][2] as usize; // W
        let ks = MATRIX_TO_KEY[3][2] as usize; // S
        eng.profiles[0].dks[0] = DksConfig {
            shallow_act: 10,
            shallow_deact: 10,
            deep_act: 30,
            deep_deact: 30,
            keycodes: [0x001A, 0x00E1, 0, 0], // W on shallow, LShift on deep
            actions: [
                DksAction { shallow_act: 2, shallow_deact: 1, deep_act: 0, deep_deact: 0 },
                DksAction { shallow_act: 0, shallow_deact: 1, deep_act: 2, deep_deact: 1 },
                DksAction::default(),
                DksAction::default(),
            ],
        };
        eng.profiles[0].keys[2 * COLS + 2] = KeyConfig {
            advanced: AdvancedMode::Dks,
            advanced_data: 0,
            ..KeyConfig::inherit()
        };
        // S -> Gamepad Y+ (target 3)
        eng.profiles[0].keys[3 * COLS + 2] = KeyConfig {
            advanced: AdvancedMode::Gamepad,
            advanced_data: 3,
            ..KeyConfig::inherit()
        };
        eng.mark_dirty();

        let mut samples = [DEFAULT_ZERO_ADC; KEY_COUNT];
        for _ in 0..10 {
            eng.process_scan(&samples);
        }
        // Shallow press on W (~1.8 mm) -> only W (0x1A)
        samples[kw] = 2400;
        samples[ks] = 2100; // deep press on S -> positive Y axis
        for _ in 0..20 {
            eng.process_scan(&samples);
        }
        assert_eq!(&eng.dks_active_keycodes[..eng.dks_active_count], &[0x001A]);
        assert!(eng.gamepad.axes[1] > 80, "expected strong Y+ axis, got {}", eng.gamepad.axes[1]);

        // Deep press on W (~3.8 mm) -> both W and LShift
        samples[kw] = 1940;
        for _ in 0..20 {
            eng.process_scan(&samples);
        }
        assert_eq!(&eng.dks_active_keycodes[..eng.dks_active_count], &[0x001A, 0x00E1]);
    }

    #[test]
    fn dma_frame_ingestion_matches_key_order() {
        let mut eng = HallEngine::new();
        let mut dma = [DEFAULT_ZERO_ADC; DMA_FRAME_LEN];
        dma[KEY_TO_DMA[7] as usize] = 2000;
        for _ in 0..15 {
            eng.process_dma_frame(&dma);
        }
        assert!(eng.is_pressed(7));
        assert!(!eng.is_pressed(0));
    }

    #[test]
    fn spike_filter_rejects_single_glitch() {
        let mut eng = HallEngine::new();
        settle_key(&mut eng, 5, DEFAULT_ZERO_ADC, 10);
        let mut samples = [DEFAULT_ZERO_ADC; KEY_COUNT];
        samples[5] = 1900;
        eng.process_scan(&samples);
        assert!(!eng.is_pressed(5), "single-sample ADC spike must not actuate");
    }

    #[test]
    fn profile_raw_codec_size_matches_lodestone() {
        let mut p = AnalogProfile::default_named(b"Test");
        p.global.actuation = 4;
        p.global.rt_press = 4;
        p.global.rt_release = 4;
        let mut buf = [0u8; PROFILE_RAW_SIZE];
        p.encode_raw(&mut buf);
        assert_eq!(PROFILE_RAW_SIZE, 908);
        let decoded = AnalogProfile::decode_raw(&buf).expect("valid CRC16 profile must decode");
        assert_eq!(decoded.global, p.global);
        assert_eq!(decoded.name, p.name);
        let mut buf2 = [0u8; PROFILE_RAW_SIZE];
        decoded.encode_raw(&mut buf2);
        assert_eq!(buf, buf2);
    }

    #[test]
    fn pipelined_bank_scan_matches_full_dma_frame() {
        let mut a = HallEngine::new();
        let mut b = HallEngine::new();
        let rest = [DEFAULT_ZERO_ADC; DMA_FRAME_LEN];
        a.process_dma_frame(&rest);
        b.process_dma_frame(&rest);

        let mut dma = [DEFAULT_ZERO_ADC; DMA_FRAME_LEN];
        dma[KEY_TO_DMA[7] as usize] = 2000;
        dma[KEY_TO_DMA[54] as usize] = 2250;
        dma[KEY_TO_DMA[97] as usize] = 1950;
        for _ in 0..10 {
            a.process_dma_frame(&dma);
            assert!(b.begin_pipelined_scan());
            for bank in 0..7usize {
                let slice: &[u16; 16] = (&dma[bank * 16..(bank + 1) * 16]).try_into().unwrap();
                b.process_bank_ranks(bank, slice, 0, 8);
                b.process_bank_ranks(bank, slice, 8, 16);
            }
            b.finish_pipelined_scan();
            assert_eq!(a.logical_bits, b.logical_bits);
            for k in 0..KEY_COUNT {
                assert_eq!(a.travel_mm(k).to_bits(), b.travel_mm(k).to_bits());
            }
        }
    }
}
