//! Verified Keydous NJ98-CP V4S (AT32F405, dev_id 3793) hardware matrix, LED, and geometry map.
//!
//! All 98 switch positions, `(bank, adc_rank)` mux indices, WS2812B daisy-chain indices (`0..97`),
//! and normalized physical `(x, y)` coordinates were extracted directly from the NJ98-CP V4S v4.11
//! flash dump and KLE layout.

pub const ROWS: usize = 6;
pub const COLS: usize = 18;
pub const MATRIX_CELLS: usize = ROWS * COLS;
pub const KEY_COUNT: usize = 98;
pub const LED_COUNT: usize = 98;
pub const LAYERS: usize = 4;
pub const ENCODERS: usize = 1;
pub const MACRO_COUNT: usize = 16;
pub const MACRO_BYTES: usize = 1024;
pub const PROFILE_COUNT: usize = 3;
pub const DKS_SLOTS: usize = 20;
pub const SOCD_SLOTS: usize = 20;

/// QMK special keycodes used in the default keymap.
pub mod kc {
    pub const NO: u16 = 0x0000;
    pub const TRNS: u16 = 0x0001;
    pub const MUTE: u16 = 0x00A8;
    pub const VOLU: u16 = 0x00A9;
    pub const VOLD: u16 = 0x00AA;
    pub const MNXT: u16 = 0x00AB;
    pub const MPRV: u16 = 0x00AC;
    pub const MSTP: u16 = 0x00AD;
    pub const MPLY: u16 = 0x00AE;
    pub const CALC: u16 = 0x00BD;
    pub const BRIU: u16 = 0x00BE;
    pub const BRID: u16 = 0x00BF;
    pub const MO1: u16 = 0x5221;
    pub const RGB_TOG: u16 = 0x7800;
    pub const RGB_MOD: u16 = 0x7801;
    pub const RGB_RMOD: u16 = 0x7802;
    pub const RGB_HUI: u16 = 0x7803;
    pub const RGB_HUD: u16 = 0x7804;
    pub const RGB_SAI: u16 = 0x7805;
    pub const RGB_SAD: u16 = 0x7806;
    pub const RGB_VAI: u16 = 0x7807;
    pub const RGB_VAD: u16 = 0x7808;
    pub const RGB_SPI: u16 = 0x7809;
    pub const RGB_SPD: u16 = 0x780A;
    pub const QK_BOOT: u16 = 0x7C00;
    pub const PROF1: u16 = 0x7E00;
    pub const PROF2: u16 = 0x7E01;
    pub const PROF3: u16 = 0x7E02;
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct KeyDesc {
    pub row: u8,
    pub col: u8,
    /// 7-bank 74HC4051 analog mux bank (`0..6`).
    pub bank: u8,
    /// ADC1 regular sequence rank (`0..15`).
    pub adc_rank: u8,
    /// WS2812B daisy-chain LED index (`0..97`).
    pub led: u8,
    /// Physical X coordinate normalized to `0..255`.
    pub x: u8,
    /// Physical Y coordinate normalized to `0..255`.
    pub y: u8,
    /// Default QMK keycode on layer 0.
    pub default_kc: u16,
}

impl KeyDesc {
    /// RongYuan stock flash calibration slot (`col * 6 + row`), used for read-only fallback.
    pub const fn stock_slot(&self) -> usize {
        self.col as usize * ROWS + self.row as usize
    }
}

/// Complete 98-key physical descriptor table for the Keydous NJ98-CP V4S.
pub const KEYS: [KeyDesc; KEY_COUNT] = [
    KeyDesc { row: 0, col: 0, bank: 0, adc_rank: 0, led: 0, x: 0, y: 0, default_kc: 0x0029 },
    KeyDesc { row: 0, col: 1, bank: 0, adc_rank: 1, led: 1, x: 22, y: 0, default_kc: 0x003A },
    KeyDesc { row: 0, col: 2, bank: 0, adc_rank: 2, led: 2, x: 35, y: 0, default_kc: 0x003B },
    KeyDesc { row: 0, col: 3, bank: 0, adc_rank: 3, led: 3, x: 48, y: 0, default_kc: 0x003C },
    KeyDesc { row: 0, col: 4, bank: 0, adc_rank: 4, led: 4, x: 61, y: 0, default_kc: 0x003D },
    KeyDesc { row: 0, col: 5, bank: 0, adc_rank: 5, led: 5, x: 83, y: 0, default_kc: 0x003E },
    KeyDesc { row: 0, col: 6, bank: 0, adc_rank: 6, led: 6, x: 96, y: 0, default_kc: 0x003F },
    KeyDesc { row: 0, col: 7, bank: 0, adc_rank: 7, led: 7, x: 109, y: 0, default_kc: 0x0040 },
    KeyDesc { row: 0, col: 8, bank: 0, adc_rank: 8, led: 8, x: 122, y: 0, default_kc: 0x0041 },
    KeyDesc { row: 0, col: 9, bank: 0, adc_rank: 9, led: 9, x: 144, y: 0, default_kc: 0x0042 },
    KeyDesc { row: 0, col: 10, bank: 0, adc_rank: 10, led: 10, x: 157, y: 0, default_kc: 0x0043 },
    KeyDesc { row: 0, col: 11, bank: 0, adc_rank: 11, led: 11, x: 170, y: 0, default_kc: 0x0044 },
    KeyDesc { row: 0, col: 12, bank: 0, adc_rank: 12, led: 12, x: 183, y: 0, default_kc: 0x0045 },
    KeyDesc { row: 0, col: 13, bank: 0, adc_rank: 13, led: 13, x: 199, y: 0, default_kc: 0x004A },
    KeyDesc { row: 0, col: 14, bank: 0, adc_rank: 14, led: 14, x: 216, y: 0, default_kc: kc::CALC },
    KeyDesc { row: 0, col: 15, bank: 0, adc_rank: 15, led: 17, x: 229, y: 58, default_kc: 0x0054 },
    KeyDesc { row: 0, col: 16, bank: 6, adc_rank: 7, led: 16, x: 242, y: 58, default_kc: 0x0055 },
    KeyDesc { row: 0, col: 17, bank: 6, adc_rank: 13, led: 84, x: 242, y: 197, default_kc: 0x005B },
    KeyDesc { row: 1, col: 0, bank: 1, adc_rank: 0, led: 33, x: 0, y: 58, default_kc: 0x0035 },
    KeyDesc { row: 1, col: 1, bank: 1, adc_rank: 1, led: 32, x: 13, y: 58, default_kc: 0x001E },
    KeyDesc { row: 1, col: 2, bank: 1, adc_rank: 2, led: 31, x: 26, y: 58, default_kc: 0x001F },
    KeyDesc { row: 1, col: 3, bank: 1, adc_rank: 3, led: 30, x: 39, y: 58, default_kc: 0x0020 },
    KeyDesc { row: 1, col: 4, bank: 1, adc_rank: 4, led: 29, x: 52, y: 58, default_kc: 0x0021 },
    KeyDesc { row: 1, col: 5, bank: 1, adc_rank: 5, led: 28, x: 65, y: 58, default_kc: 0x0022 },
    KeyDesc { row: 1, col: 6, bank: 1, adc_rank: 6, led: 27, x: 78, y: 58, default_kc: 0x0023 },
    KeyDesc { row: 1, col: 7, bank: 1, adc_rank: 7, led: 26, x: 92, y: 58, default_kc: 0x0024 },
    KeyDesc { row: 1, col: 8, bank: 1, adc_rank: 8, led: 25, x: 105, y: 58, default_kc: 0x0025 },
    KeyDesc { row: 1, col: 9, bank: 1, adc_rank: 9, led: 24, x: 118, y: 58, default_kc: 0x0026 },
    KeyDesc { row: 1, col: 10, bank: 1, adc_rank: 10, led: 23, x: 131, y: 58, default_kc: 0x0027 },
    KeyDesc { row: 1, col: 11, bank: 1, adc_rank: 11, led: 22, x: 144, y: 58, default_kc: 0x002D },
    KeyDesc { row: 1, col: 12, bank: 1, adc_rank: 12, led: 21, x: 157, y: 58, default_kc: 0x002E },
    KeyDesc { row: 1, col: 13, bank: 1, adc_rank: 13, led: 20, x: 177, y: 58, default_kc: 0x002A },
    KeyDesc { row: 1, col: 14, bank: 1, adc_rank: 14, led: 19, x: 199, y: 58, default_kc: 0x004B },
    KeyDesc { row: 1, col: 15, bank: 1, adc_rank: 15, led: 18, x: 216, y: 58, default_kc: 0x0053 },
    KeyDesc { row: 1, col: 16, bank: 6, adc_rank: 8, led: 15, x: 255, y: 58, default_kc: 0x0056 },
    KeyDesc { row: 1, col: 17, bank: 6, adc_rank: 14, led: 86, x: 242, y: 243, default_kc: 0x0063 },
    KeyDesc { row: 2, col: 0, bank: 2, adc_rank: 0, led: 34, x: 3, y: 104, default_kc: 0x002B },
    KeyDesc { row: 2, col: 1, bank: 2, adc_rank: 1, led: 35, x: 20, y: 104, default_kc: 0x0014 },
    KeyDesc { row: 2, col: 2, bank: 2, adc_rank: 2, led: 36, x: 33, y: 104, default_kc: 0x001A },
    KeyDesc { row: 2, col: 3, bank: 2, adc_rank: 3, led: 37, x: 46, y: 104, default_kc: 0x0008 },
    KeyDesc { row: 2, col: 4, bank: 2, adc_rank: 4, led: 38, x: 59, y: 104, default_kc: 0x0015 },
    KeyDesc { row: 2, col: 5, bank: 2, adc_rank: 5, led: 39, x: 72, y: 104, default_kc: 0x0017 },
    KeyDesc { row: 2, col: 6, bank: 2, adc_rank: 6, led: 40, x: 85, y: 104, default_kc: 0x001C },
    KeyDesc { row: 2, col: 7, bank: 2, adc_rank: 7, led: 41, x: 98, y: 104, default_kc: 0x0018 },
    KeyDesc { row: 2, col: 8, bank: 2, adc_rank: 8, led: 42, x: 111, y: 104, default_kc: 0x000C },
    KeyDesc { row: 2, col: 9, bank: 2, adc_rank: 9, led: 43, x: 124, y: 104, default_kc: 0x0012 },
    KeyDesc { row: 2, col: 10, bank: 2, adc_rank: 10, led: 44, x: 137, y: 104, default_kc: 0x0013 },
    KeyDesc { row: 2, col: 11, bank: 2, adc_rank: 11, led: 45, x: 150, y: 104, default_kc: 0x002F },
    KeyDesc { row: 2, col: 12, bank: 2, adc_rank: 12, led: 46, x: 163, y: 104, default_kc: 0x0030 },
    KeyDesc { row: 2, col: 13, bank: 2, adc_rank: 13, led: 47, x: 180, y: 104, default_kc: 0x0031 },
    KeyDesc { row: 2, col: 14, bank: 2, adc_rank: 14, led: 48, x: 199, y: 104, default_kc: 0x004C },
    KeyDesc { row: 2, col: 15, bank: 2, adc_rank: 15, led: 49, x: 216, y: 104, default_kc: 0x005F },
    KeyDesc { row: 2, col: 16, bank: 6, adc_rank: 9, led: 50, x: 229, y: 104, default_kc: 0x0060 },
    KeyDesc { row: 2, col: 17, bank: 6, adc_rank: 15, led: 85, x: 255, y: 220, default_kc: 0x0058 },
    KeyDesc { row: 3, col: 0, bank: 3, adc_rank: 0, led: 68, x: 5, y: 151, default_kc: 0x0039 },
    KeyDesc { row: 3, col: 1, bank: 3, adc_rank: 1, led: 67, x: 23, y: 151, default_kc: 0x0004 },
    KeyDesc { row: 3, col: 2, bank: 3, adc_rank: 2, led: 66, x: 36, y: 151, default_kc: 0x0016 },
    KeyDesc { row: 3, col: 3, bank: 3, adc_rank: 3, led: 65, x: 49, y: 151, default_kc: 0x0007 },
    KeyDesc { row: 3, col: 4, bank: 3, adc_rank: 4, led: 64, x: 62, y: 151, default_kc: 0x0009 },
    KeyDesc { row: 3, col: 5, bank: 3, adc_rank: 5, led: 63, x: 75, y: 151, default_kc: 0x000A },
    KeyDesc { row: 3, col: 6, bank: 3, adc_rank: 6, led: 62, x: 88, y: 151, default_kc: 0x000B },
    KeyDesc { row: 3, col: 7, bank: 3, adc_rank: 7, led: 61, x: 101, y: 151, default_kc: 0x000D },
    KeyDesc { row: 3, col: 8, bank: 3, adc_rank: 8, led: 60, x: 114, y: 151, default_kc: 0x000E },
    KeyDesc { row: 3, col: 9, bank: 3, adc_rank: 9, led: 59, x: 128, y: 151, default_kc: 0x000F },
    KeyDesc { row: 3, col: 10, bank: 3, adc_rank: 10, led: 58, x: 141, y: 151, default_kc: 0x0033 },
    KeyDesc { row: 3, col: 11, bank: 3, adc_rank: 11, led: 57, x: 154, y: 151, default_kc: 0x0034 },
    KeyDesc { row: 3, col: 13, bank: 3, adc_rank: 13, led: 56, x: 175, y: 151, default_kc: 0x0028 },
    KeyDesc { row: 3, col: 14, bank: 3, adc_rank: 14, led: 55, x: 216, y: 151, default_kc: 0x005C },
    KeyDesc { row: 3, col: 15, bank: 3, adc_rank: 15, led: 54, x: 229, y: 151, default_kc: 0x005D },
    KeyDesc { row: 3, col: 16, bank: 6, adc_rank: 10, led: 51, x: 242, y: 104, default_kc: 0x0061 },
    KeyDesc { row: 4, col: 0, bank: 4, adc_rank: 0, led: 69, x: 8, y: 197, default_kc: 0x00E1 },
    KeyDesc { row: 4, col: 2, bank: 4, adc_rank: 2, led: 70, x: 29, y: 197, default_kc: 0x001D },
    KeyDesc { row: 4, col: 3, bank: 4, adc_rank: 3, led: 71, x: 42, y: 197, default_kc: 0x001B },
    KeyDesc { row: 4, col: 4, bank: 4, adc_rank: 4, led: 72, x: 56, y: 197, default_kc: 0x0006 },
    KeyDesc { row: 4, col: 5, bank: 4, adc_rank: 5, led: 73, x: 69, y: 197, default_kc: 0x0019 },
    KeyDesc { row: 4, col: 6, bank: 4, adc_rank: 6, led: 74, x: 82, y: 197, default_kc: 0x0005 },
    KeyDesc { row: 4, col: 7, bank: 4, adc_rank: 7, led: 75, x: 95, y: 197, default_kc: 0x0011 },
    KeyDesc { row: 4, col: 8, bank: 4, adc_rank: 8, led: 76, x: 108, y: 197, default_kc: 0x0010 },
    KeyDesc { row: 4, col: 9, bank: 4, adc_rank: 9, led: 77, x: 121, y: 197, default_kc: 0x0036 },
    KeyDesc { row: 4, col: 10, bank: 4, adc_rank: 10, led: 78, x: 134, y: 197, default_kc: 0x0037 },
    KeyDesc { row: 4, col: 11, bank: 4, adc_rank: 11, led: 79, x: 147, y: 197, default_kc: 0x0038 },
    KeyDesc { row: 4, col: 12, bank: 4, adc_rank: 12, led: 80, x: 165, y: 197, default_kc: 0x00E5 },
    KeyDesc { row: 4, col: 13, bank: 4, adc_rank: 13, led: 81, x: 186, y: 209, default_kc: 0x0052 },
    KeyDesc { row: 4, col: 14, bank: 4, adc_rank: 14, led: 82, x: 216, y: 197, default_kc: 0x0059 },
    KeyDesc { row: 4, col: 15, bank: 4, adc_rank: 15, led: 83, x: 229, y: 197, default_kc: 0x005A },
    KeyDesc { row: 4, col: 16, bank: 6, adc_rank: 11, led: 53, x: 242, y: 151, default_kc: 0x005E },
    KeyDesc { row: 5, col: 0, bank: 5, adc_rank: 0, led: 97, x: 2, y: 243, default_kc: 0x00E0 },
    KeyDesc { row: 5, col: 1, bank: 5, adc_rank: 1, led: 96, x: 18, y: 243, default_kc: 0x00E3 },
    KeyDesc { row: 5, col: 2, bank: 5, adc_rank: 2, led: 95, x: 34, y: 243, default_kc: 0x00E2 },
    KeyDesc { row: 5, col: 6, bank: 5, adc_rank: 6, led: 94, x: 83, y: 243, default_kc: 0x002C },
    KeyDesc { row: 5, col: 9, bank: 5, adc_rank: 9, led: 93, x: 131, y: 243, default_kc: 0x00E6 },
    KeyDesc { row: 5, col: 10, bank: 5, adc_rank: 10, led: 92, x: 144, y: 243, default_kc: kc::MO1 },
    KeyDesc { row: 5, col: 11, bank: 5, adc_rank: 11, led: 91, x: 157, y: 243, default_kc: 0x00E4 },
    KeyDesc { row: 5, col: 12, bank: 5, adc_rank: 12, led: 90, x: 173, y: 255, default_kc: 0x0050 },
    KeyDesc { row: 5, col: 13, bank: 5, adc_rank: 13, led: 89, x: 186, y: 255, default_kc: 0x0051 },
    KeyDesc { row: 5, col: 14, bank: 5, adc_rank: 14, led: 88, x: 199, y: 255, default_kc: 0x004F },
    KeyDesc { row: 5, col: 15, bank: 5, adc_rank: 15, led: 87, x: 222, y: 243, default_kc: 0x0062 },
    KeyDesc { row: 5, col: 16, bank: 6, adc_rank: 12, led: 52, x: 255, y: 128, default_kc: 0x0057 },
];

pub const MATRIX_TO_KEY: [[u8; COLS]; ROWS] = {
    let mut table = [[0xFFu8; COLS]; ROWS];
    let mut i = 0;
    while i < KEY_COUNT {
        let k = KEYS[i];
        table[k.row as usize][k.col as usize] = i as u8;
        i += 1;
    }
    table
};

pub const MATRIX_TO_LED: [[u8; COLS]; ROWS] = {
    let mut table = [[0xFFu8; COLS]; ROWS];
    let mut i = 0;
    while i < KEY_COUNT {
        let k = KEYS[i];
        table[k.row as usize][k.col as usize] = k.led;
        i += 1;
    }
    table
};

pub const LED_TO_KEY: [u8; LED_COUNT] = {
    let mut table = [0xFFu8; LED_COUNT];
    let mut i = 0;
    while i < KEY_COUNT {
        table[KEYS[i].led as usize] = i as u8;
        i += 1;
    }
    table
};

pub const BANK_RANK_TO_KEY: [[u8; 16]; 7] = {
    let mut table = [[0xFFu8; 16]; 7];
    let mut i = 0;
    while i < KEY_COUNT {
        let k = KEYS[i];
        table[k.bank as usize][k.adc_rank as usize] = i as u8;
        i += 1;
    }
    table
};

/// Total 16-bit half-words in one full 7-bank × 16-rank ADC1 DMA scan frame.
pub const DMA_FRAME_LEN: usize = 7 * 16;

/// Flat DMA buffer offset (`bank * 16 + adc_rank`) for each key `0..KEY_COUNT`.
pub const KEY_TO_DMA: [u8; KEY_COUNT] = {
    let mut table = [0u8; KEY_COUNT];
    let mut i = 0;
    while i < KEY_COUNT {
        let k = KEYS[i];
        table[i] = k.bank * 16 + k.adc_rank;
        i += 1;
    }
    table
};

/// Flat matrix cell index (`row * COLS + col`) for each key `0..KEY_COUNT`.
pub const KEY_TO_CELL: [u8; KEY_COUNT] = {
    let mut table = [0u8; KEY_COUNT];
    let mut i = 0;
    while i < KEY_COUNT {
        let k = KEYS[i];
        table[i] = k.row * (COLS as u8) + k.col;
        i += 1;
    }
    table
};

/// Physical row (`0..ROWS`) indexed directly by key index (SoA).
pub const KEY_ROW: [u8; KEY_COUNT] = {
    let mut table = [0u8; KEY_COUNT];
    let mut i = 0;
    while i < KEY_COUNT {
        table[i] = KEYS[i].row;
        i += 1;
    }
    table
};

/// Physical column (`0..COLS`) indexed directly by key index (SoA).
pub const KEY_COL: [u8; KEY_COUNT] = {
    let mut table = [0u8; KEY_COUNT];
    let mut i = 0;
    while i < KEY_COUNT {
        table[i] = KEYS[i].col;
        i += 1;
    }
    table
};

/// Precomputed normalized LED X coordinate (`0.0..1.0`) in WS2812B daisy-chain order (SoA).
pub const LED_X: [f32; LED_COUNT] = {
    let mut table = [0.0f32; LED_COUNT];
    let mut led = 0;
    while led < LED_COUNT {
        let ki = LED_TO_KEY[led] as usize;
        if ki < KEY_COUNT {
            table[led] = KEYS[ki].x as f32 / 255.0;
        }
        led += 1;
    }
    table
};

/// Precomputed normalized LED Y coordinate (`0.0..1.0`) in WS2812B daisy-chain order (SoA).
pub const LED_Y: [f32; LED_COUNT] = {
    let mut table = [0.0f32; LED_COUNT];
    let mut led = 0;
    while led < LED_COUNT {
        let ki = LED_TO_KEY[led] as usize;
        if ki < KEY_COUNT {
            table[led] = KEYS[ki].y as f32 / 255.0;
        }
        led += 1;
    }
    table
};

/// Precomputed physical column (`0..17`) in WS2812B daisy-chain order (SoA).
pub const LED_COL: [u8; LED_COUNT] = {
    let mut table = [0u8; LED_COUNT];
    let mut led = 0;
    while led < LED_COUNT {
        let ki = LED_TO_KEY[led] as usize;
        if ki < KEY_COUNT {
            let c = KEYS[ki].col;
            table[led] = if c < 18 { c } else { 17 };
        }
        led += 1;
    }
    table
};

const fn const_sqrt_f32(x: f32) -> f32 {
    if x <= 0.0 {
        return 0.0;
    }
    let mut g = 0.5 * (x + 1.0);
    let mut i = 0;
    while i < 10 {
        g = 0.5 * (g + x / g);
        i += 1;
    }
    g
}

const fn const_atan_unit(z: f32) -> f32 {
    // Range-reduce [0, 1] around tan(pi/8) -> |w| <= 0.4142 for full f32 accuracy.
    let (w, offset) = if z > 0.414_213_56 {
        ((z - 1.0) / (z + 1.0), core::f32::consts::FRAC_PI_4)
    } else {
        (z, 0.0)
    };
    let w2 = w * w;
    let poly = w
        * (1.0
            + w2 * (-1.0 / 3.0
                + w2 * (1.0 / 5.0
                    + w2 * (-1.0 / 7.0
                        + w2 * (1.0 / 9.0 + w2 * (-1.0 / 11.0 + w2 * (1.0 / 13.0)))))));
    offset + poly
}

const fn const_atan2_turns(y: f32, x: f32) -> f32 {
    let pi = core::f32::consts::PI;
    let tau = core::f32::consts::TAU;
    let ax = if x < 0.0 { -x } else { x };
    let ay = if y < 0.0 { -y } else { y };
    let mut rad = if ax == 0.0 && ay == 0.0 {
        0.0
    } else if ax >= ay {
        const_atan_unit(ay / ax)
    } else {
        core::f32::consts::FRAC_PI_2 - const_atan_unit(ax / ay)
    };
    if x < 0.0 {
        rad = pi - rad;
    }
    if y < 0.0 {
        rad = -rad;
    }
    let t = rad / tau;
    if t < 0.0 { t + 1.0 } else { t }
}

/// Precomputed aspect-corrected polar radius from keyboard center per LED (eliminates runtime `sqrtf`).
pub const LED_RAD: [f32; LED_COUNT] = {
    let mut table = [0.0f32; LED_COUNT];
    let mut led = 0;
    while led < LED_COUNT {
        let dx = LED_X[led] - 0.5;
        let dy = (LED_Y[led] - 0.5) * 0.42;
        table[led] = const_sqrt_f32(dx * dx + dy * dy);
        led += 1;
    }
    table
};

/// Precomputed aspect-corrected polar angle in turns `[0.0, 1.0)` per LED (eliminates runtime `atan2f`).
pub const LED_ANG_TURNS: [f32; LED_COUNT] = {
    let mut table = [0.0f32; LED_COUNT];
    let mut led = 0;
    while led < LED_COUNT {
        let dx = LED_X[led] - 0.5;
        let dy = (LED_Y[led] - 0.5) * 0.42;
        table[led] = const_atan2_turns(dy, dx);
        led += 1;
    }
    table
};

/// Build the default 4-layer QMK keymap (`[layer][row * COLS + col]`).
pub fn default_keymap() -> [[u16; MATRIX_CELLS]; LAYERS] {
    let mut map = [[kc::TRNS; MATRIX_CELLS]; LAYERS];
    // Layer 0: base QWERTY + numpad + Fn
    for cell in map[0].iter_mut() {
        *cell = kc::NO;
    }
    for k in &KEYS {
        map[0][k.row as usize * COLS + k.col as usize] = k.default_kc;
    }
    // Layer 1: Fn layer (media, lighting, profiles, safe bootloader jump)
    let fn_overrides: &[(usize, usize, u16)] = &[
        (0, 0, kc::QK_BOOT),
        (0, 1, kc::BRID),
        (0, 2, kc::BRIU),
        (0, 7, kc::MPRV),
        (0, 8, kc::MPLY),
        (0, 9, kc::MNXT),
        (0, 10, kc::MUTE),
        (0, 11, kc::VOLD),
        (0, 12, kc::VOLU),
        (0, 13, 0x004D), // End
        (1, 1, kc::PROF1),
        (1, 2, kc::PROF2),
        (1, 3, kc::PROF3),
        (1, 13, kc::RGB_TOG),
        (1, 14, 0x004E), // PgDn
        (2, 11, kc::RGB_HUD),
        (2, 12, kc::RGB_HUI),
        (2, 14, 0x0049), // Insert
        (3, 10, kc::RGB_SAD),
        (3, 11, kc::RGB_SAI),
        (3, 13, kc::RGB_MOD),
        (4, 12, kc::RGB_RMOD),
        (4, 13, kc::RGB_VAI),
        (5, 12, kc::RGB_SPD),
        (5, 13, kc::RGB_VAD),
        (5, 14, kc::RGB_SPI),
    ];
    for &(r, c, code) in fn_overrides {
        map[1][r * COLS + c] = code;
    }
    map
}

/// Default per-layer rotary encoder bindings: `[layer][encoder] = (ccw, cw)`.
pub fn default_encoders() -> [[(u16, u16); ENCODERS]; LAYERS] {
    [
        [(kc::VOLD, kc::VOLU)],
        [(kc::RGB_VAD, kc::RGB_VAI)],
        [(kc::RGB_RMOD, kc::RGB_MOD)],
        [(kc::MPRV, kc::MNXT)],
    ]
}

/// Indicator LED indices for Caps Lock, Num Lock, and Scroll Lock.
pub const CAPS_LED: u8 = 68; // (3, 0)
pub const NUM_LED: u8 = 18; // (1, 15)
