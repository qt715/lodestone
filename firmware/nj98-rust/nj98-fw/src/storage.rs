//! Safe internal flash NVM persistence & read-only stock factory calibration reader.
//!
//! Flash layout (256 KiB internal flash, 2 KiB pages):
//! - `0x0800_0000..0x0800_4FFF`: Vendor IAP bootloader (NEVER touched)
//! - `0x0800_5000..0x0800_51FF`: App header (`"AT32F405 8KMKB  "`)
//! - `0x0800_5200..0x0802_5FFF`: Rust firmware code & rodata (~131.5 KiB)
//! - `0x0802_6000..0x0802_7FFF`: Rust NVM settings slot (4 × 2 KiB = 8 KiB, CRC32-verified:
//!   global config, Tachyon Mode, 4-layer keymap + encoders + 1 KiB macros + layout_options,
//!   all 3 AnalogProfiles + 0.01 mm high-res overrides, RGB + per-key/mixed/indicator config, cal, curve)
//! - `0x0802_8000..0x0803_1FFF`: Stock RongYuan settings (NEVER touched)
//! - `0x0803_2000..0x0803_FFFF`: Stock NJ98-CP V4S factory Hall calibration (read-only fallback!)

use core::ptr::{read_volatile, write_volatile};

use nj98_core::board::{
    ENCODERS, KEY_COUNT, KEY_TO_CELL, LAYERS, LED_COUNT, MACRO_BYTES, MATRIX_CELLS, PROFILE_COUNT,
};
use nj98_core::hall::{AnalogProfile, KeyCalibration, KeyTravelHr, CURVE_POINTS, PROFILE_RAW_SIZE};
use nj98_core::protocol::KeyboardCore;
use nj98_core::rgb::{Hsv, MixedSlot, MIXED_REGIONS, MIXED_SLOTS_PER_REGION};

use crate::at32f405::{rd, wr, FLASH_BASE};

/// Read-only stock factory calibration base in NJ98-CP V4S flash (2 KiB pages: rest @ 0x0803_2000, bot @ 0x0803_2800).
const STOCK_CAL_REST_ADDR: usize = 0x0803_2000;
const STOCK_CAL_BOT_ADDR: usize = 0x0803_2800;

/// Dedicated 8 KiB (4 × 2 KiB pages) Rust NVM region at the end of the app slot.
/// Because `nj98-rust.bin` is ~96 KiB (`0x0800_5000..0x0801_D000`), `dfu-util` flashes (`flash-rust.sh`)
/// leave `0x0802_6000..0x0802_7FFF` intact so settings survive DFU firmware updates. Note that the
/// vendor IAP bootloader (`iap-flash.py`) erases all 70 app pages (`0x0800_5000..0x0802_7FFF`) on entry.
const RUST_NVM_ADDR: usize = 0x0802_6000;
const RUST_NVM_PAGE_SIZE: usize = 2048;
const RUST_NVM_PAGES: usize = 4;
const RUST_NVM_MAGIC: u32 = 0x4E4A_3938; // "NJ98"
const RUST_NVM_VERSION: u16 = 4;

#[repr(C)]
#[derive(Clone, Copy)]
struct MixedSlotNvm {
    effect: u8,
    hue: u8,
    sat: u8,
    speed: u8,
    duration_ms: u32,
}

#[repr(C)]
#[derive(Clone, Copy)]
struct ProfileHrNvm {
    global: [u16; 3],
    keys: [[u16; 3]; KEY_COUNT],
}

#[repr(C)]
struct NvmHeader {
    magic: u32,
    version: u16,
    active_profile: u8,
    report_rate_divisor: u8,
    debounce_mode: u8,
    debounce_ms: u8,
    nkro_enabled: u8,
    default_layer: u8,
    rgb_enabled: u8,
    rgb_effect: u8,
    rgb_brightness: u8,
    rgb_speed: u8,
    rgb_h: u8,
    rgb_s: u8,
    rgb_v: u8,
    rgb_per_key_type: u8,
    rgb_indicators_disabled: u8,
    rgb_indicator_h: u8,
    rgb_indicator_s: u8,
    rgb_indicator_v: u8,
    gc_mode: u8,
    tachyon_mode: u8,
    _pad: [u8; 2],
    layout_options: u32,
    cal_zero: [u16; KEY_COUNT],
    cal_full: [u16; KEY_COUNT],
    curve_x: [u8; CURVE_POINTS],
    curve_y: [u8; CURVE_POINTS],
    per_key_h: [u8; LED_COUNT],
    per_key_s: [u8; LED_COUNT],
    per_key_v: [u8; LED_COUNT],
    rgb_regions: [u8; LED_COUNT],
    rgb_mixed: [[MixedSlotNvm; MIXED_SLOTS_PER_REGION]; MIXED_REGIONS],
    layers: [[u16; MATRIX_CELLS]; LAYERS],
    encoders: [[(u16, u16); ENCODERS]; LAYERS],
    macros: [u8; MACRO_BYTES],
    profiles_raw: [[u8; PROFILE_RAW_SIZE]; PROFILE_COUNT],
    profiles_hr: [ProfileHrNvm; PROFILE_COUNT],
    crc32: u32,
}

const _: () = assert!(core::mem::size_of::<NvmHeader>() <= RUST_NVM_PAGES * RUST_NVM_PAGE_SIZE);

/// Static staging buffer so `save_nvm()` never puts 4.5 KiB on the stack.
static mut NVM_STAGE: [u32; (core::mem::size_of::<NvmHeader>() + 3) / 4] =
    [0; (core::mem::size_of::<NvmHeader>() + 3) / 4];

/// Load stock factory calibration (read-only) and overlay Rust NVM settings if present and CRC-valid.
#[inline(never)]
pub fn load_on_boot(core: &mut KeyboardCore) {
    // 1. Read-only fallback from stock factory calibration at 0x0803_2000 / 0x0803_2800.
    let mut rest = [0u16; 128];
    let mut bot = [0u16; 128];
    unsafe {
        for i in 0..128 {
            rest[i] = read_volatile((STOCK_CAL_REST_ADDR + i * 2) as *const u16);
            bot[i] = read_volatile((STOCK_CAL_BOT_ADDR + i * 2) as *const u16);
        }
    }
    core.hall.load_stock_calibration(&rest, &bot);

    // 2. Validate Rust NVM header & CRC32 in flash at 0x0802_6800.
    let flash_hdr = unsafe { &*(RUST_NVM_ADDR as *const NvmHeader) };
    if unsafe { read_volatile(&flash_hdr.magic) } != RUST_NVM_MAGIC
        || unsafe { read_volatile(&flash_hdr.version) } != RUST_NVM_VERSION
    {
        return;
    }
    let payload_len = core::mem::size_of::<NvmHeader>() - 4;
    let raw = unsafe { core::slice::from_raw_parts(RUST_NVM_ADDR as *const u8, payload_len) };
    if crc32(raw) != unsafe { read_volatile(&flash_hdr.crc32) } {
        return;
    }

    core.hall.active_profile = flash_hdr.active_profile.min((PROFILE_COUNT - 1) as u8);
    core.report_rate_divisor = flash_hdr.report_rate_divisor.min(6);
    core.debounce_mode = flash_hdr.debounce_mode.min(6);
    core.debounce_ms = flash_hdr.debounce_ms;
    core.keymap.nkro_enabled = flash_hdr.nkro_enabled != 0;
    core.keymap.default_layer = flash_hdr.default_layer.min((LAYERS - 1) as u8);
    core.rgb.enabled = flash_hdr.rgb_enabled != 0;
    core.rgb.effect = flash_hdr.rgb_effect;
    core.rgb.brightness = flash_hdr.rgb_brightness;
    core.rgb.speed = flash_hdr.rgb_speed;
    core.rgb.color = Hsv { h: flash_hdr.rgb_h, s: flash_hdr.rgb_s, v: flash_hdr.rgb_v };
    core.rgb.per_key_type = flash_hdr.rgb_per_key_type.min(4);
    core.rgb.indicators_disabled = flash_hdr.rgb_indicators_disabled;
    core.rgb.indicator_color = Hsv {
        h: flash_hdr.rgb_indicator_h,
        s: flash_hdr.rgb_indicator_s,
        v: flash_hdr.rgb_indicator_v,
    };
    core.hall.gc_mode = flash_hdr.gc_mode;
    core.tachyon_mode = flash_hdr.tachyon_mode != 0;
    core.keymap.layout_options = flash_hdr.layout_options;

    for i in 0..KEY_COUNT {
        if flash_hdr.cal_zero[i] > flash_hdr.cal_full[i] + 150 {
            core.hall.cal[i] = KeyCalibration {
                zero_adc: flash_hdr.cal_zero[i],
                full_adc: flash_hdr.cal_full[i],
            };
        }
    }
    for i in 0..CURVE_POINTS {
        core.hall.curve[i].x = flash_hdr.curve_x[i];
        core.hall.curve[i].y = flash_hdr.curve_y[i];
    }
    for i in 0..LED_COUNT {
        core.rgb.per_key_colors[i] = Hsv {
            h: flash_hdr.per_key_h[i],
            s: flash_hdr.per_key_s[i],
            v: flash_hdr.per_key_v[i],
        };
        core.rgb.regions[i] = flash_hdr.rgb_regions[i].min((MIXED_REGIONS - 1) as u8);
    }
    for r in 0..MIXED_REGIONS {
        for s in 0..MIXED_SLOTS_PER_REGION {
            let slot = flash_hdr.rgb_mixed[r][s];
            core.rgb.mixed[r][s] = MixedSlot {
                effect: slot.effect,
                hue: slot.hue,
                sat: slot.sat,
                speed: slot.speed,
                duration_ms: slot.duration_ms,
            };
        }
    }
    core.keymap.layers = flash_hdr.layers;
    core.keymap.encoders = flash_hdr.encoders;
    core.keymap.macros = flash_hdr.macros;
    for p in 0..PROFILE_COUNT {
        if let Some(decoded) = AnalogProfile::decode_raw(&flash_hdr.profiles_raw[p]) {
            core.hall.profiles[p] = decoded;
        }
        let g = flash_hdr.profiles_hr[p].global;
        core.hall.profiles_hr[p].global = KeyTravelHr {
            act_001: g[0].min(395),
            rt_press_001: g[1].min(395),
            rt_release_001: g[2].min(395),
        };
        for k in 0..KEY_COUNT {
            let cell = KEY_TO_CELL[k] as usize;
            let v = flash_hdr.profiles_hr[p].keys[k];
            core.hall.profiles_hr[p].keys[cell] = KeyTravelHr {
                act_001: v[0].min(395),
                rt_press_001: v[1].min(395),
                rt_release_001: v[2].min(395),
            };
        }
    }
    core.hall.mark_dirty();
}

/// Persist full keymap, macros, all 3 Hall profiles (+ 0.01 mm overrides), Tachyon, RGB, cal, and curve to 0x0802_6000..0x0802_7FFF.
pub fn save_nvm(core: &KeyboardCore) {
    unsafe {
        let stage_ptr = core::ptr::addr_of_mut!(NVM_STAGE) as *mut NvmHeader;
        let hdr = &mut *stage_ptr;
        hdr.magic = RUST_NVM_MAGIC;
        hdr.version = RUST_NVM_VERSION;
        hdr.active_profile = core.hall.active_profile;
        hdr.report_rate_divisor = core.report_rate_divisor;
        hdr.debounce_mode = core.debounce_mode;
        hdr.debounce_ms = core.debounce_ms;
        hdr.nkro_enabled = core.keymap.nkro_enabled as u8;
        hdr.default_layer = core.keymap.default_layer;
        hdr.rgb_enabled = core.rgb.enabled as u8;
        hdr.rgb_effect = core.rgb.effect;
        hdr.rgb_brightness = core.rgb.brightness;
        hdr.rgb_speed = core.rgb.speed;
        hdr.rgb_h = core.rgb.color.h;
        hdr.rgb_s = core.rgb.color.s;
        hdr.rgb_v = core.rgb.color.v;
        hdr.rgb_per_key_type = core.rgb.per_key_type;
        hdr.rgb_indicators_disabled = core.rgb.indicators_disabled;
        hdr.rgb_indicator_h = core.rgb.indicator_color.h;
        hdr.rgb_indicator_s = core.rgb.indicator_color.s;
        hdr.rgb_indicator_v = core.rgb.indicator_color.v;
        hdr.gc_mode = core.hall.gc_mode;
        hdr.tachyon_mode = core.tachyon_mode as u8;
        hdr._pad = [0; 2];
        hdr.layout_options = core.keymap.layout_options;
        for i in 0..KEY_COUNT {
            hdr.cal_zero[i] = core.hall.cal[i].zero_adc;
            hdr.cal_full[i] = core.hall.cal[i].full_adc;
        }
        for i in 0..CURVE_POINTS {
            hdr.curve_x[i] = core.hall.curve[i].x;
            hdr.curve_y[i] = core.hall.curve[i].y;
        }
        for i in 0..LED_COUNT {
            hdr.per_key_h[i] = core.rgb.per_key_colors[i].h;
            hdr.per_key_s[i] = core.rgb.per_key_colors[i].s;
            hdr.per_key_v[i] = core.rgb.per_key_colors[i].v;
            hdr.rgb_regions[i] = core.rgb.regions[i];
        }
        for r in 0..MIXED_REGIONS {
            for s in 0..MIXED_SLOTS_PER_REGION {
                let slot = core.rgb.mixed[r][s];
                hdr.rgb_mixed[r][s] = MixedSlotNvm {
                    effect: slot.effect,
                    hue: slot.hue,
                    sat: slot.sat,
                    speed: slot.speed,
                    duration_ms: slot.duration_ms,
                };
            }
        }
        hdr.layers = core.keymap.layers;
        hdr.encoders = core.keymap.encoders;
        hdr.macros = core.keymap.macros;
        for p in 0..PROFILE_COUNT {
            core.hall.profiles[p].encode_raw(&mut hdr.profiles_raw[p]);
            let gh = core.hall.profiles_hr[p].global;
            hdr.profiles_hr[p].global = [gh.act_001, gh.rt_press_001, gh.rt_release_001];
            for k in 0..KEY_COUNT {
                let cell = KEY_TO_CELL[k] as usize;
                let kh = core.hall.profiles_hr[p].keys[cell];
                hdr.profiles_hr[p].keys[k] = [kh.act_001, kh.rt_press_001, kh.rt_release_001];
            }
        }

        let payload_len = core::mem::size_of::<NvmHeader>() - 4;
        let raw = core::slice::from_raw_parts(stage_ptr as *const u8, payload_len);
        hdr.crc32 = crc32(raw);

        let src_words = &*core::ptr::addr_of!(NVM_STAGE);

        // Unlock AT32F405 Flash Bank 1 (FLASH_UNLOCK = 0x04)
        wr(FLASH_BASE + 0x04, 0x4567_0123);
        wr(FLASH_BASE + 0x04, 0xCDEF_89AB);

        // Erase all 3 × 2 KiB pages (0x0802_6800, 0x0802_7000, 0x0802_7800)
        for page in 0..RUST_NVM_PAGES {
            wait_flash_ready();
            let addr = (RUST_NVM_ADDR + page * RUST_NVM_PAGE_SIZE) as u32;
            wr(FLASH_BASE + 0x10, 1 << 1); // CTRL.SECERS
            wr(FLASH_BASE + 0x14, addr);
            wr(FLASH_BASE + 0x10, (1 << 1) | (1 << 6)); // SECERS | ERSTR
            wait_flash_ready();
            wr(FLASH_BASE + 0x10, 0);
        }

        // Program 32-bit words (CTRL.FPRGM = bit 0)
        wr(FLASH_BASE + 0x10, 1 << 0);
        for (i, &w) in src_words.iter().enumerate() {
            write_volatile((RUST_NVM_ADDR + i * 4) as *mut u32, w);
            wait_flash_ready();
        }
        // Lock flash (CTRL.OPLK = bit 7)
        wr(FLASH_BASE + 0x10, 1 << 7);
    }
}

#[inline]
unsafe fn wait_flash_ready() {
    while unsafe { (rd(FLASH_BASE + 0x0C) & 1) != 0 } {}
}

fn crc32(data: &[u8]) -> u32 {
    let mut crc = 0xFFFF_FFFFu32;
    for &b in data {
        crc ^= b as u32;
        for _ in 0..8 {
            crc = if (crc & 1) != 0 { (crc >> 1) ^ 0xEDB8_8320 } else { crc >> 1 };
        }
    }
    !crc
}
