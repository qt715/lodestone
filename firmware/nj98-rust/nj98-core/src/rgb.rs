//! Data-oriented 125+ FPS Cortex-M4F FPU Wooting-class RGB shader engine + word-aligned WS2812B encoder.
//!
//! Data-Oriented Design optimizations:
//! - Zero `libm` dependency: 256-entry `const` sine LUT with linear interpolation (`< 8e-5` error,
//!   ~15× faster than `libm::sinf`) + hardware `VSQRT.F32` on Cortex-M4F.
//! - Compile-time LED-ordered SoA geometry (`LED_X`, `LED_Y`, `LED_RAD`, `LED_ANG_TURNS`, `LED_COL`)
//!   eliminates per-LED `KEYS[LED_TO_KEY[led]]` scatter-gather, `/ 255.0`, `atan2f`, and `sqrtf`.
//! - Effect dispatch `match` hoisted OUTSIDE the 98-LED inner loop (1 branch/frame instead of 98)
//!   so loop-invariant shader uniforms stay in FPU registers.
//! - Compact active ripple pool (`0..ripple_count` swap-remove) + squared-distance culling
//!   (0 iterations when no ripples are active).
//! - Bitset rising-edge scan (`cur & !prev` + `trailing_zeros`) for zero-cost idle press detection.
//! - `u32`-word NIBBLE_LUT WS2812B SPI encoder: 6 word stores per LED (588 stores total, ~2.7 µs @ 216 MHz).

use crate::board::{
    CAPS_LED, KEY_COUNT, LED_ANG_TURNS, LED_COL, LED_COUNT, LED_RAD, LED_TO_KEY, LED_X, LED_Y, NUM_LED,
};
use crate::hall::BITSET_WORDS;

pub const WS2812_SPI_BYTES: usize = LED_COUNT * 24; // 2352 = 0x930 bytes
pub const WS2812_SPI_WORDS: usize = LED_COUNT * 6;  // 588 u32 stores

pub const LIVE_STREAM_MODE: u8 = 22;
pub const PER_KEY_MODE: u8 = 23;
pub const MIXED_MODE: u8 = 24;
pub const MAX_EFFECT_ID: u8 = 24;
pub const MIXED_REGIONS: usize = 4;
pub const MIXED_SLOTS_PER_REGION: usize = 3;

const MAX_RIPPLES: usize = 16;
const INV_TAU: f32 = 1.0 / core::f32::consts::TAU;

/// 256-entry compile-time sine LUT over `[0, 1]` turns (257 entries for wrap-free linear interp).
const fn const_sin_rad(x: f32) -> f32 {
    // Reduce to [-pi, pi] then [-pi/2, pi/2]
    let pi = core::f32::consts::PI;
    let half_pi = core::f32::consts::FRAC_PI_2;
    let mut r = x;
    if r > pi {
        r -= core::f32::consts::TAU;
    }
    if r > half_pi {
        r = pi - r;
    } else if r < -half_pi {
        r = -pi - r;
    }
    let r2 = r * r;
    r * (1.0
        + r2 * (-1.0 / 6.0
            + r2 * (1.0 / 120.0
                + r2 * (-1.0 / 5040.0 + r2 * (1.0 / 362_880.0 - r2 / 39_916_800.0)))))
}

const SIN_LUT: [f32; 257] = {
    let mut lut = [0.0f32; 257];
    let mut i = 0;
    while i <= 256 {
        lut[i] = const_sin_rad((i as f32) * (core::f32::consts::TAU / 256.0));
        i += 1;
    }
    lut
};

/// Fast sine where input is in full turns (`1.0` = `2π`). Max error `7.5e-5`.
#[inline(always)]
pub fn fast_sin_turns(turns: f32) -> f32 {
    let u = wrap01(turns) * 256.0;
    let idx = (u as usize) & 0xFF;
    let frac = u - (idx as f32);
    let a = SIN_LUT[idx];
    a + (SIN_LUT[idx + 1] - a) * frac
}

#[inline(always)]
fn fast_sin(rad: f32) -> f32 {
    fast_sin_turns(rad * INV_TAU)
}

#[inline(always)]
fn fast_cos(rad: f32) -> f32 {
    fast_sin_turns(rad * INV_TAU + 0.25)
}

#[inline(always)]
fn fast_abs(x: f32) -> f32 {
    if x < 0.0 { -x } else { x }
}

/// Hardware `VSQRT.F32` on Cortex-M4F; fast `no_std` Newton-Raphson on other targets.
#[inline(always)]
fn fast_sqrt(x: f32) -> f32 {
    if x <= 0.0 {
        return 0.0;
    }
    #[cfg(all(target_arch = "arm", target_feature = "vfp4"))]
    unsafe {
        let mut out = x;
        core::arch::asm!("vsqrt.f32 {0}, {0}", inout(sreg) out, options(pure, nomem, nostack));
        out
    }
    #[cfg(not(all(target_arch = "arm", target_feature = "vfp4")))]
    {
        // Fast inverse-sqrt initial guess + 2 Newton steps (< 1e-5 relative error).
        let i = 0x5f37_5a86u32.wrapping_sub(x.to_bits() >> 1);
        let mut y = f32::from_bits(i);
        let xh = 0.5 * x;
        y = y * (1.5 - xh * y * y);
        y = y * (1.5 - xh * y * y);
        x * y
    }
}

/// Precomputed 16-entry `u32` WS2812B SPI nibble LUT (`0xF0` = 1, `0xC0` = 0, little-endian bytes).
const NIBBLE_LUT_U32: [u32; 16] = {
    let mut lut = [0u32; 16];
    let mut n = 0usize;
    while n < 16 {
        let b0 = if (n & 8) != 0 { 0xF0u32 } else { 0xC0u32 };
        let b1 = if (n & 4) != 0 { 0xF0u32 } else { 0xC0u32 };
        let b2 = if (n & 2) != 0 { 0xF0u32 } else { 0xC0u32 };
        let b3 = if (n & 1) != 0 { 0xF0u32 } else { 0xC0u32 };
        lut[n] = b0 | (b1 << 8) | (b2 << 16) | (b3 << 24);
        n += 1;
    }
    lut
};

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct Rgb {
    pub r: u8,
    pub g: u8,
    pub b: u8,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Hsv {
    pub h: u8,
    pub s: u8,
    pub v: u8,
}

impl Default for Hsv {
    fn default() -> Self {
        Self { h: 168, s: 220, v: 255 }
    }
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct MixedSlot {
    pub effect: u8,
    pub hue: u8,
    pub sat: u8,
    pub speed: u8,
    pub duration_ms: u32,
}

#[derive(Clone, Copy, Default)]
struct Ripple {
    x: f32,
    y: f32,
    age: f32,
    /// Precomputed HSV color `(r, g, b)` at full strength (eliminates HSV conversion inside 98-LED loop!).
    r: f32,
    g: f32,
    b: f32,
}

pub struct RgbEngine {
    pub enabled: bool,
    /// Effect ID (`0..=24`; `22` = live USB stream, `23` = per-key custom, `24` = mixed regions).
    pub effect: u8,
    pub brightness: u8,
    pub speed: u8,
    pub color: Hsv,
    /// Per-key sub-effect (`0` Solid, `1` Breathing, `2` Reactive Simple, `3` Multiwide, `4` Splash).
    pub per_key_type: u8,
    pub per_key_colors: [Hsv; LED_COUNT],
    /// Mixed regions assignment (`0..3` per LED).
    pub regions: [u8; LED_COUNT],
    pub mixed: [[MixedSlot; MIXED_SLOTS_PER_REGION]; MIXED_REGIONS],
    /// Indicator disable mask (`bit 0` Num, `bit 1` Caps, `bit 2` Scroll) + color.
    pub indicators_disabled: u8,
    pub indicator_color: Hsv,
    /// Host HID LED status bitmask (`bit 0` Num, `bit 1` Caps, `bit 2` Scroll).
    pub host_leds: u8,
    /// RAM-only live USB RGB stream framebuffer (set via `0xAD`, zero flash wear!).
    pub live_frame: [Rgb; LED_COUNT],
    /// Rendered 24-bit RGB output buffer (indexed by WS2812B LED index `0..97`).
    pub frame: [Rgb; LED_COUNT],

    time_s: f32,
    /// LED-ordered reactive energy & travel scratch (avoids indirect `LED_TO_KEY` inside hoisted loops!).
    energy_key: [f32; KEY_COUNT],
    heat_key: [f32; KEY_COUNT],
    led_travel: [f32; LED_COUNT],
    led_energy: [f32; LED_COUNT],
    prev_pressed_bits: [u32; BITSET_WORDS],
    /// Compact dense active ripple list (`0..ripple_count`).
    ripples: [Ripple; MAX_RIPPLES],
    ripple_count: usize,
    rng: u32,
    stars: [f32; LED_COUNT],
    rain_y: [f32; 18],
    rain_spd: [f32; 18],
}

impl RgbEngine {
    /// Initialize a zeroed `RgbEngine` directly in-place (for bare-metal `.bss` without large stack copies).
    #[inline(never)]
    pub unsafe fn init_in_place(dst: *mut Self) {
        unsafe {
            core::ptr::write_bytes(dst, 0, 1);
            let eng = &mut *dst;
            eng.enabled = true;
            eng.effect = 5;
            eng.brightness = 210;
            eng.speed = 145;
            eng.color = Hsv { h: 172, s: 235, v: 255 };
            eng.per_key_type = 2;
            for c in eng.per_key_colors.iter_mut() {
                *c = Hsv { h: 172, s: 230, v: 255 };
            }
            eng.indicator_color = Hsv { h: 0, s: 0, v: 255 };
            eng.rng = 0x1357_9BDF;
            for i in 0..LED_COUNT {
                eng.stars[i] = eng.next_f32();
            }
            for c in 0..18 {
                eng.rain_y[c] = eng.next_f32() * 1.4 - 0.2;
                eng.rain_spd[c] = 0.45 + eng.next_f32() * 0.65;
            }
            eng.mixed[0][0] = MixedSlot { effect: 5, hue: 172, sat: 235, speed: 150, duration_ms: 0 };
            eng.mixed[1][0] = MixedSlot { effect: 7, hue: 210, sat: 240, speed: 150, duration_ms: 0 };
            eng.mixed[2][0] = MixedSlot { effect: 12, hue: 140, sat: 235, speed: 140, duration_ms: 0 };
            eng.mixed[3][0] = MixedSlot { effect: 3, hue: 190, sat: 240, speed: 160, duration_ms: 0 };
        }
    }

    #[inline(never)]
    pub fn new() -> Self {
        let mut eng = Self {
            enabled: true,
            effect: 5, // Aurora Borealis + analog shimmer out of the box!
            brightness: 210,
            speed: 145,
            color: Hsv { h: 172, s: 235, v: 255 },
            per_key_type: 2,
            per_key_colors: [Hsv { h: 172, s: 230, v: 255 }; LED_COUNT],
            regions: [0; LED_COUNT],
            mixed: [[MixedSlot::default(); MIXED_SLOTS_PER_REGION]; MIXED_REGIONS],
            indicators_disabled: 0,
            indicator_color: Hsv { h: 0, s: 0, v: 255 },
            host_leds: 0,
            live_frame: [Rgb::default(); LED_COUNT],
            frame: [Rgb::default(); LED_COUNT],
            time_s: 0.0,
            energy_key: [0.0; KEY_COUNT],
            heat_key: [0.0; KEY_COUNT],
            led_travel: [0.0; LED_COUNT],
            led_energy: [0.0; LED_COUNT],
            prev_pressed_bits: [0; BITSET_WORDS],
            ripples: [Ripple::default(); MAX_RIPPLES],
            ripple_count: 0,
            rng: 0x1357_9BDF,
            stars: [0.0; LED_COUNT],
            rain_y: [0.0; 18],
            rain_spd: [0.55; 18],
        };
        for i in 0..LED_COUNT {
            eng.stars[i] = eng.next_f32();
        }
        for c in 0..18 {
            eng.rain_y[c] = eng.next_f32() * 1.4 - 0.2;
            eng.rain_spd[c] = 0.45 + eng.next_f32() * 0.65;
        }
        eng.mixed[0][0] = MixedSlot { effect: 5, hue: 172, sat: 235, speed: 150, duration_ms: 0 };
        eng.mixed[1][0] = MixedSlot { effect: 7, hue: 210, sat: 240, speed: 150, duration_ms: 0 };
        eng.mixed[2][0] = MixedSlot { effect: 12, hue: 140, sat: 235, speed: 140, duration_ms: 0 };
        eng.mixed[3][0] = MixedSlot { effect: 3, hue: 190, sat: 240, speed: 160, duration_ms: 0 };
        eng
    }

    #[inline]
    fn next_u32(&mut self) -> u32 {
        let mut x = self.rng;
        x ^= x << 13;
        x ^= x >> 17;
        x ^= x << 5;
        self.rng = x;
        x
    }

    #[inline]
    fn next_f32(&mut self) -> f32 {
        (self.next_u32() & 0xFFFF) as f32 * (1.0 / 65536.0)
    }

    pub fn next_effect(&mut self) {
        self.effect = if self.effect >= MAX_EFFECT_ID { 1 } else { self.effect + 1 };
    }

    pub fn prev_effect(&mut self) {
        self.effect = if self.effect <= 1 { MAX_EFFECT_ID } else { self.effect - 1 };
    }

    /// Convenience wrapper accepting `&[bool; KEY_COUNT]`.
    pub fn step(&mut self, dt_s: f32, travel_norm: &[f32; KEY_COUNT], pressed: &[bool; KEY_COUNT]) {
        let mut bits = [0u32; BITSET_WORDS];
        for i in 0..KEY_COUNT {
            if pressed[i] {
                bits[i >> 5] |= 1u32 << (i & 31);
            }
        }
        self.step_bits(dt_s, travel_norm, &bits);
    }

    /// Hot data-oriented frame step consuming packed `[u32; 4]` pressed bitset from `HallEngine`.
    pub fn step_bits(&mut self, dt_s: f32, travel_norm: &[f32; KEY_COUNT], pressed_bits: &[u32; BITSET_WORDS]) {
        if self.begin_frame_bits(dt_s, travel_norm, pressed_bits) {
            self.render_range(0, LED_COUNT);
            self.finish_frame();
        }
    }

    /// Phase 0a of a time-sliced 125 Hz frame: advance animation timers, rising-edge ripples, and
    /// rain/starlight state (~3-5 µs). Returns `false` when LEDs are off (frame already cleared).
    #[inline(never)]
    pub fn begin_frame_timers(&mut self, dt_s: f32, pressed_bits: &[u32; BITSET_WORDS]) -> bool {
        let speed_mul = 0.25 + (self.speed as f32) * (2.25 / 255.0);
        self.time_s += dt_s * speed_mul;
        if self.time_s > 3600.0 {
            self.time_s -= 3600.0;
        }

        // Spawn ripples ONLY on rising press edges via bitset scan (0 iterations when idle!).
        let base_h = self.color.h as f32 * (1.0 / 255.0);
        for w in 0..BITSET_WORDS {
            let mut rising = pressed_bits[w] & !self.prev_pressed_bits[w];
            self.prev_pressed_bits[w] = pressed_bits[w];
            while rising != 0 {
                let bit = rising.trailing_zeros() as usize;
                rising &= rising - 1;
                let ki = (w << 5) + bit;
                if ki < KEY_COUNT {
                    self.energy_key[ki] = 1.0;
                    self.heat_key[ki] = (self.heat_key[ki] + 0.35).min(1.0);
                    let led = crate::board::KEYS[ki].led as usize;
                    let hue = wrap01(base_h + self.time_s * 0.08 + LED_X[led] * 0.25);
                    let (rr, rg, rb) = hsv_f32_to_rgb(hue, 0.92, 1.0);
                    let rip = Ripple { x: LED_X[led], y: LED_Y[led], age: 0.0, r: rr, g: rg, b: rb };
                    if self.ripple_count < MAX_RIPPLES {
                        self.ripples[self.ripple_count] = rip;
                        self.ripple_count += 1;
                    } else {
                        let mut oldest = 0;
                        for j in 1..MAX_RIPPLES {
                            if self.ripples[j].age > self.ripples[oldest].age {
                                oldest = j;
                            }
                        }
                        self.ripples[oldest] = rip;
                    }
                }
            }
        }

        // Advance & swap-remove compact active ripples.
        let rip_step = dt_s * (0.85 + speed_mul * 0.55);
        let mut r_idx = 0;
        while r_idx < self.ripple_count {
            self.ripples[r_idx].age += rip_step;
            if self.ripples[r_idx].age > 1.45 {
                self.ripple_count -= 1;
                self.ripples[r_idx] = self.ripples[self.ripple_count];
            } else {
                r_idx += 1;
            }
        }

        // Advance rain & starlight only when those effects are active.
        if self.effect == 14 || self.effect == MIXED_MODE {
            for c in 0..18 {
                self.rain_y[c] += dt_s * self.rain_spd[c] * speed_mul;
                if self.rain_y[c] > 1.65 {
                    self.rain_y[c] = -0.25 - self.next_f32() * 0.4;
                    self.rain_spd[c] = 0.45 + self.next_f32() * 0.75;
                }
            }
        }
        if self.effect == 15 || self.effect == MIXED_MODE {
            let step = dt_s * 0.6 * speed_mul;
            for s in self.stars.iter_mut() {
                let n = *s + step;
                *s = if n >= 1.0 { n - 1.0 } else { n };
            }
        }

        if !self.enabled || self.effect == 0 || self.brightness == 0 {
            self.frame.fill(Rgb::default());
            return false;
        }
        true
    }

    /// Phase 0b/0c of a time-sliced 125 Hz frame: decay reactive energy & heatmap and gather
    /// LED-ordered travel & energy for LEDs `start..end` (split across 2 scans for <12 µs/scan).
    #[inline(never)]
    pub fn gather_energy_range(&mut self, dt_s: f32, travel_norm: &[f32; KEY_COUNT], start: usize, end: usize) {
        let speed_mul = 0.25 + (self.speed as f32) * (2.25 / 255.0);
        let energy_decay = (dt_s * (1.2 + speed_mul * 0.9)).min(1.0);
        let heat_decay = (dt_s * 0.12).min(1.0);
        let end = end.min(LED_COUNT);
        for led in start..end {
            let ki = LED_TO_KEY[led] as usize;
            if ki < KEY_COUNT {
                let t = travel_norm[ki];
                let e = self.energy_key[ki];
                let ne = if t > e { t } else { (e - energy_decay).max(0.0) };
                self.energy_key[ki] = ne;
                self.heat_key[ki] = (self.heat_key[ki] - heat_decay).max(0.0);
                self.led_travel[led] = t;
                self.led_energy[led] = ne;
            } else {
                self.led_travel[led] = 0.0;
                self.led_energy[led] = 0.0;
            }
        }
    }

    /// Single-shot frame setup (convenience wrapper over `begin_frame_timers` + `gather_energy_range`).
    pub fn begin_frame_bits(
        &mut self,
        dt_s: f32,
        travel_norm: &[f32; KEY_COUNT],
        pressed_bits: &[u32; BITSET_WORDS],
    ) -> bool {
        let active = self.begin_frame_timers(dt_s, pressed_bits);
        if active {
            self.gather_energy_range(dt_s, travel_norm, 0, LED_COUNT);
        }
        active
    }

    /// Render a slice `start..end` of LEDs for the current frame (call across 4-8 scans to eliminate
    /// any 125 µs jitter spikes on Cortex-M4F while preserving identical 125 Hz frame output).
    #[inline(never)]
    pub fn render_range(&mut self, start: usize, end: usize) {
        let end = end.min(LED_COUNT);
        if start >= end {
            return;
        }
        let base_h = self.color.h as f32 * (1.0 / 255.0);
        let base_s = self.color.s as f32 * (1.0 / 255.0);
        let master = self.brightness as f32 * (1.0 / 255.0);
        let t = self.time_s;

        // 6. Hoisted effect dispatch: 1 branch per slice instead of per LED!
        match self.effect {
            LIVE_STREAM_MODE => {
                let scale = self.brightness as u32;
                for led in start..end {
                    let p = self.live_frame[led];
                    self.frame[led] = Rgb {
                        r: ((p.r as u32 * scale) >> 8) as u8,
                        g: ((p.g as u32 * scale) >> 8) as u8,
                        b: ((p.b as u32 * scale) >> 8) as u8,
                    };
                }
            }
            PER_KEY_MODE => self.render_per_key(master, t, start, end),
            MIXED_MODE => self.render_mixed(master, t, start, end),
            1 => {
                // Solid Color
                let (r, g, b) = hsv_f32_to_rgb(base_h, base_s, 1.0);
                let px = Rgb { r: gamma_u8(r * master), g: gamma_u8(g * master), b: gamma_u8(b * master) };
                self.frame[start..end].fill(px);
            }
            2 => {
                // Breathing
                let v = 0.08 + 0.92 * (0.5 + 0.5 * fast_sin(t * 2.1));
                let (r, g, b) = hsv_f32_to_rgb(base_h, base_s, v);
                let px = Rgb { r: gamma_u8(r * master), g: gamma_u8(g * master), b: gamma_u8(b * master) };
                self.frame[start..end].fill(px);
            }
            3 => {
                // Wooting Analog Depth Glow
                for led in start..end {
                    let d = self.led_travel[led].max(self.led_energy[led] * 0.45);
                    let (r, g, b) = hsv_f32_to_rgb(
                        wrap01(base_h + d * 0.22),
                        (base_s * (1.0 - 0.55 * d * d)).clamp(0.0, 1.0),
                        (0.04 + 0.96 * d).clamp(0.0, 1.0),
                    );
                    self.frame[led] = to_rgb_gamma(r, g, b, master);
                }
            }
            4 => {
                // Wooting Analog Gradient
                let t06 = t * 0.6;
                let press_h = wrap01(base_h + 0.42);
                for led in start..end {
                    let x = LED_X[led];
                    let y = LED_Y[led];
                    let tr = self.led_travel[led];
                    let bg_h = wrap01(base_h + x * 0.18 + fast_sin(t06 + y * 2.5) * 0.04);
                    let (br, bg, bb) = hsv_f32_to_rgb(bg_h, base_s, 0.28);
                    let d = tr.max(self.led_energy[led] * 0.65);
                    let (pr, pg, pb) = hsv_f32_to_rgb(press_h, (base_s * (1.0 - 0.4 * tr)).max(0.1), 1.0);
                    self.frame[led] = to_rgb_gamma(lerp(br, pr, d), lerp(bg, pg, d), lerp(bb, pb, d), master);
                }
            }
            5 => {
                // Aurora Borealis (signature 2D FPU northern lights + analog shimmer)
                let t115 = t * 1.15;
                let t065 = t * 0.65;
                let t085 = t * 0.85;
                let t035 = t * 0.35;
                for led in start..end {
                    let x = LED_X[led];
                    let y = LED_Y[led];
                    let tr = self.led_travel[led];
                    let en = self.led_energy[led];
                    let w1 = fast_sin(x * 4.8 + t115 + fast_sin(y * 3.1 - t065));
                    let w2 = fast_cos((x * 2.9 - y * 3.8) + t085);
                    let band = 0.5 + 0.5 * fast_sin((w1 * 1.2 + w2 * 0.9) * 1.4);
                    let h = wrap01(base_h - 0.14 + band * 0.34 + 0.05 * fast_sin(t035 + x * 2.0));
                    let s = (0.78 + 0.20 * band - 0.45 * tr).clamp(0.15, 1.0);
                    let v = (0.42 + 0.52 * band + 0.45 * en.max(tr)).clamp(0.0, 1.0);
                    let (r, g, b) = hsv_f32_to_rgb(h, s, v);
                    self.frame[led] = to_rgb_gamma(r, g, b, master);
                }
            }
            6 => {
                // Cyberpunk Plasma (uses precomputed LED_RAD — zero sqrtf!)
                let t14 = t * 1.4;
                let t11 = t * 1.1;
                let t12 = t * 1.2;
                let t20 = t * 2.0;
                let ht = base_h + t * 0.04;
                for led in start..end {
                    let x = LED_X[led];
                    let y = LED_Y[led];
                    let v1 = fast_sin(x * 7.0 + t14);
                    let v2 = fast_sin(y * 5.5 - t11);
                    let v3 = fast_sin((x + y) * 5.0 + t12);
                    let v4 = fast_sin(LED_RAD[led] * 12.0 - t20);
                    let p = (v1 + v2 + v3 + v4) * 0.125 + 0.5;
                    let rip = self.sample_ripple_scalar(x, y);
                    let boost = self.led_energy[led].max(rip * 0.8);
                    let (r, g, b) = hsv_f32_to_rgb(
                        wrap01(ht + p * 0.55),
                        (0.95 - 0.5 * boost).max(0.15),
                        (0.65 + 0.35 * p + 0.4 * boost).min(1.0),
                    );
                    self.frame[led] = to_rgb_gamma(r, g, b, master);
                }
            }
            7 => {
                // Dual-Layer Gradient + Ripple
                let ht = base_h + t * 0.06;
                let sat = base_s * 0.9;
                for led in start..end {
                    let x = LED_X[led];
                    let y = LED_Y[led];
                    let (mut r, mut g, mut b) = hsv_f32_to_rgb(wrap01(ht + x * 0.28 + y * 0.12), sat, 0.38);
                    let (rr, rg, rb) = self.sample_ripples_rgb(x, y);
                    let flash = self.led_energy[led].max(self.led_travel[led]) * 0.55;
                    r = (r + rr * 0.95 + flash).min(1.0);
                    g = (g + rg * 0.95 + flash).min(1.0);
                    b = (b + rb * 0.95 + flash).min(1.0);
                    self.frame[led] = to_rgb_gamma(r, g, b, master);
                }
            }
            8 => {
                // Dual-Layer Gradient + Analog Trail
                let ht = base_h + t * 0.05;
                for led in start..end {
                    let bg_h = wrap01(ht + LED_X[led] * 0.22);
                    let tr = self.led_travel[led];
                    let m = self.led_energy[led].max(tr);
                    let (br, bg, bb) = hsv_f32_to_rgb(bg_h, base_s, 0.26);
                    let (tr_r, tr_g, tr_b) = hsv_f32_to_rgb(wrap01(bg_h + 0.38), (1.0 - 0.5 * tr).max(0.2), 1.0);
                    self.frame[led] = to_rgb_gamma(lerp(br, tr_r, m), lerp(bg, tr_g, m), lerp(bb, tr_b, m), master);
                }
            }
            9 => {
                // Rainbow Wave
                let shift = -t * 0.38;
                for led in start..end {
                    let h = wrap01(LED_X[led] * 0.85 + LED_Y[led] * 0.18 + shift);
                    let (r, g, b) = hsv_f32_to_rgb(h, 0.96, 1.0);
                    self.frame[led] = to_rgb_gamma(r, g, b, master);
                }
            }
            10 => {
                // Rainbow Pinwheel (zero atan2f — uses precomputed LED_ANG_TURNS!)
                let shift = -t * 0.35;
                for led in start..end {
                    let (r, g, b) = hsv_f32_to_rgb(wrap01(LED_ANG_TURNS[led] + shift), 0.96, 1.0);
                    self.frame[led] = to_rgb_gamma(r, g, b, master);
                }
            }
            11 => {
                // Rainbow Spiral (zero atan2f, zero sqrtf — pure SoA FMA!)
                let shift = -t * 0.45;
                for led in start..end {
                    let h = wrap01(LED_ANG_TURNS[led] + LED_RAD[led] * 1.4 + shift);
                    let (r, g, b) = hsv_f32_to_rgb(h, 0.96, 1.0);
                    self.frame[led] = to_rgb_gamma(r, g, b, master);
                }
            }
            12 => {
                // Ocean Bioluminescence
                let t12 = t * 1.2;
                let t07 = t * 0.7;
                for led in start..end {
                    let x = LED_X[led];
                    let y = LED_Y[led];
                    let swell = 0.5 + 0.5 * fast_sin(x * 5.2 - t12 + fast_cos(y * 3.8 + t07));
                    let rip = self.sample_ripple_scalar(x, y);
                    let bio = self.led_energy[led].max(self.led_travel[led]).max(rip * 0.85);
                    let (wr, wg, wb) = hsv_f32_to_rgb(wrap01(0.52 + swell * 0.10), 0.92, 0.24 + 0.42 * swell);
                    self.frame[led] = to_rgb_gamma(
                        (wr + bio * 0.45).min(1.0),
                        (wg + bio * 0.88).min(1.0),
                        (wb + bio * 0.98).min(1.0),
                        master,
                    );
                }
            }
            13 => {
                // Embers / Fireplace
                let t22 = t * 2.2;
                let t41 = t * 4.1;
                for led in start..end {
                    let x = LED_X[led];
                    let y = LED_Y[led];
                    let flame = 0.5 + 0.3 * fast_sin(x * 9.0 + t22) + 0.2 * fast_sin(y * 7.5 + t41 + x * 4.0);
                    let height_heat = (0.35 + 0.65 * y) * flame;
                    let spark = self.led_energy[led].max(self.led_travel[led]);
                    let (r, g, b) = hsv_f32_to_rgb(
                        wrap01(0.01 + height_heat * 0.09 + spark * 0.06),
                        (1.0 - spark * 0.65).clamp(0.15, 1.0),
                        (height_heat * 0.95 + spark * 0.85).clamp(0.05, 1.0),
                    );
                    self.frame[led] = to_rgb_gamma(r, g, b, master);
                }
            }
            14 => {
                // Digital Rain / Matrix (uses LED_COL directly!)
                const INV_TRAIL: f32 = 1.0 / 0.62;
                for led in start..end {
                    let dist = self.rain_y[LED_COL[led] as usize] - LED_Y[led];
                    let trail = if dist >= 0.0 && dist < 0.62 { 1.0 - dist * INV_TRAIL } else { 0.0 };
                    let head: f32 = if dist >= 0.0 && dist < 0.11 { 1.0 } else { 0.0 };
                    let flash = self.led_energy[led].max(self.led_travel[led]);
                    let v = (0.05 + trail * 0.90 + flash * 0.7).min(1.0);
                    let s = (base_s * (1.0 - 0.7 * head.max(flash))).clamp(0.1, 1.0);
                    let (r, g, b) = hsv_f32_to_rgb(base_h, s, v);
                    self.frame[led] = to_rgb_gamma(r, g, b, master);
                }
            }
            15 => {
                // Starlight / Bokeh Twinkle
                for led in start..end {
                    let tw = fast_sin_turns(self.stars[led] * 0.5);
                    let v = 0.06 + 0.94 * tw * tw * tw;
                    let h = wrap01(base_h + ((led as f32 * 0.013) % 0.18));
                    let boost = self.led_energy[led].max(self.led_travel[led]);
                    let (r, g, b) = hsv_f32_to_rgb(h, (base_s * (1.0 - 0.6 * boost)).max(0.1), v.max(boost));
                    self.frame[led] = to_rgb_gamma(r, g, b, master);
                }
            }
            16 => {
                // Typing Heatmap
                for led in start..end {
                    let ki = LED_TO_KEY[led] as usize;
                    let hval = if ki < KEY_COUNT { self.heat_key[ki] } else { 0.0 };
                    let q = hval.max(self.led_travel[led] * 0.8);
                    let (r, g, b) = hsv_f32_to_rgb(
                        wrap01(0.66 - q * 0.66),
                        (1.0 - (q - 0.75).max(0.0) * 3.0).clamp(0.1, 1.0),
                        (0.08 + 0.92 * q).clamp(0.0, 1.0),
                    );
                    self.frame[led] = to_rgb_gamma(r, g, b, master);
                }
            }
            17 => {
                // Reactive Analog Touch
                for led in start..end {
                    let tr = self.led_travel[led];
                    let v = self.led_energy[led].max(tr);
                    let (r, g, b) = hsv_f32_to_rgb(wrap01(base_h + tr * 0.14), base_s * (1.0 - 0.35 * tr), v);
                    self.frame[led] = to_rgb_gamma(r, g, b, master);
                }
            }
            18 => {
                // Reactive Multi-Ripple
                for led in start..end {
                    let (rr, rg, rb) = self.sample_ripples_rgb(LED_X[led], LED_Y[led]);
                    let e = self.led_energy[led].max(self.led_travel[led]) * 0.6;
                    let (er, eg, eb) = hsv_f32_to_rgb(base_h, base_s, e);
                    self.frame[led] = to_rgb_gamma((rr + er).min(1.0), (rg + eg).min(1.0), (rb + eb).min(1.0), master);
                }
            }
            19 => {
                // Reactive Nexus
                let nrip = self.ripple_count;
                for led in start..end {
                    let x = LED_X[led];
                    let y = LED_Y[led];
                    let (mut ar, mut ag, mut ab) = (0.0f32, 0.0f32, 0.0f32);
                    for i in 0..nrip {
                        let rip = self.ripples[i];
                        let dx = fast_abs(x - rip.x);
                        let dy = fast_abs(y - rip.y);
                        let rad = rip.age * 1.15;
                        if (dy < 0.09 && fast_abs(dx - rad) < 0.12) || (dx < 0.06 && fast_abs(dy - rad) < 0.16) {
                            let fade = (1.0 - rip.age * (1.0 / 1.35)).max(0.0);
                            ar += rip.r * fade;
                            ag += rip.g * fade;
                            ab += rip.b * fade;
                        }
                    }
                    self.frame[led] = to_rgb_gamma(ar.min(1.0), ag.min(1.0), ab.min(1.0), master);
                }
            }
            20 => {
                // Dual Beacon (uses precomputed LED_ANG_TURNS — zero atan2f!)
                let shift = t * (1.8 * INV_TAU);
                let h_alt = wrap01(base_h + 0.5);
                for led in start..end {
                    let beam = 0.5 + 0.5 * fast_sin_turns(2.0 * (LED_ANG_TURNS[led] - shift) + 0.25);
                    let h = if beam > 0.5 { base_h } else { h_alt };
                    let (r, g, b) = hsv_f32_to_rgb(h, base_s, 0.15 + 0.85 * beam * beam);
                    self.frame[led] = to_rgb_gamma(r, g, b, master);
                }
            }
            _ => {
                // 21: Rainbow Splash
                for led in start..end {
                    let (rr, rg, rb) = self.sample_ripples_rgb(LED_X[led], LED_Y[led]);
                    self.frame[led] = to_rgb_gamma(rr.min(1.0), rg.min(1.0), rb.min(1.0), master);
                }
            }
        }
    }

    /// Final phase of a time-sliced frame: apply Caps/Num Lock indicator overlays and 5 V current limiter.
    #[inline(never)]
    pub fn finish_frame(&mut self) {
        let master = self.brightness as f32 * (1.0 / 255.0);
        // 7. Apply Caps Lock / Num Lock indicator overlays unless disabled.
        let ind = self.indicator_color;
        if (self.host_leds & 0x03) != 0 {
            let (ir, ig, ib) = hsv_f32_to_rgb(ind.h as f32 / 255.0, ind.s as f32 / 255.0, ind.v as f32 / 255.0);
            let ind_px = to_rgb_gamma(ir, ig, ib, master.max(0.45));
            if (self.host_leds & 0x02) != 0 && (self.indicators_disabled & 0x02) == 0 {
                self.frame[CAPS_LED as usize] = ind_px;
            }
            if (self.host_leds & 0x01) != 0 && (self.indicators_disabled & 0x01) == 0 {
                self.frame[NUM_LED as usize] = ind_px;
            }
        }

        // 8. Soft proportional USB 5 V current-budget limiter (preserves exact hues).
        self.apply_power_budget(13600);
    }

    fn render_per_key(&mut self, master: f32, t: f32, start: usize, end: usize) {
        let breath = 0.15 + 0.85 * (0.5 + 0.5 * fast_sin(t * 2.2));
        for led in start..end {
            let c = self.per_key_colors[led];
            let h = c.h as f32 * (1.0 / 255.0);
            let s = c.s as f32 * (1.0 / 255.0);
            let v = c.v as f32 * (1.0 / 255.0);
            let (r, g, b) = match self.per_key_type {
                0 => hsv_f32_to_rgb(h, s, v),
                1 => hsv_f32_to_rgb(h, s, v * breath),
                2 => hsv_f32_to_rgb(h, s, v * self.led_energy[led].max(self.led_travel[led])),
                3 => {
                    let rip = self.sample_ripple_scalar(LED_X[led], LED_Y[led]);
                    hsv_f32_to_rgb(h, s, v * self.led_energy[led].max(rip))
                }
                _ => {
                    let (rr, rg, rb) = self.sample_ripples_rgb(LED_X[led], LED_Y[led]);
                    let (br, bg, bb) = hsv_f32_to_rgb(h, s, v * 0.25);
                    ((br + rr).min(1.0), (bg + rg).min(1.0), (bb + rb).min(1.0))
                }
            };
            self.frame[led] = to_rgb_gamma(r, g, b, master);
        }
    }

    fn render_mixed(&mut self, master: f32, t: f32, start: usize, end: usize) {
        for led in start..end {
            let reg = (self.regions[led] as usize).min(MIXED_REGIONS - 1);
            let slot = self.mixed[reg][0];
            let eff = if slot.effect == 0 { 1 } else { slot.effect.min(21) };
            let bh = slot.hue as f32 * (1.0 / 255.0);
            let bs = slot.sat as f32 * (1.0 / 255.0);
            let x = LED_X[led];
            let y = LED_Y[led];
            let tr = self.led_travel[led];
            let en = self.led_energy[led];
            let (r, g, b) = match eff {
                1 => hsv_f32_to_rgb(bh, bs, 1.0),
                2 => hsv_f32_to_rgb(bh, bs, 0.08 + 0.92 * (0.5 + 0.5 * fast_sin(t * 2.1))),
                3 => {
                    let d = tr.max(en * 0.45);
                    hsv_f32_to_rgb(wrap01(bh + d * 0.22), (bs * (1.0 - 0.55 * d * d)).clamp(0.0, 1.0), (0.04 + 0.96 * d).clamp(0.0, 1.0))
                }
                5 => {
                    let w1 = fast_sin(x * 4.8 + t * 1.15 + fast_sin(y * 3.1 - t * 0.65));
                    let w2 = fast_cos((x * 2.9 - y * 3.8) + t * 0.85);
                    let band = 0.5 + 0.5 * fast_sin((w1 * 1.2 + w2 * 0.9) * 1.4);
                    hsv_f32_to_rgb(wrap01(bh - 0.14 + band * 0.34), (0.78 + 0.20 * band - 0.45 * tr).clamp(0.15, 1.0), (0.42 + 0.52 * band + 0.45 * en.max(tr)).clamp(0.0, 1.0))
                }
                7 => {
                    let (mr, mg, mb) = hsv_f32_to_rgb(wrap01(bh + x * 0.28 + y * 0.12 + t * 0.06), bs * 0.9, 0.38);
                    let (rr, rg, rb) = self.sample_ripples_rgb(x, y);
                    let f = en.max(tr) * 0.55;
                    ((mr + rr * 0.95 + f).min(1.0), (mg + rg * 0.95 + f).min(1.0), (mb + rb * 0.95 + f).min(1.0))
                }
                9 => hsv_f32_to_rgb(wrap01(x * 0.85 + y * 0.18 - t * 0.38), 0.96, 1.0),
                10 => hsv_f32_to_rgb(wrap01(LED_ANG_TURNS[led] - t * 0.35), 0.96, 1.0),
                11 => hsv_f32_to_rgb(wrap01(LED_ANG_TURNS[led] + LED_RAD[led] * 1.4 - t * 0.45), 0.96, 1.0),
                12 => {
                    let swell = 0.5 + 0.5 * fast_sin(x * 5.2 - t * 1.2 + fast_cos(y * 3.8 + t * 0.7));
                    let bio = en.max(tr).max(self.sample_ripple_scalar(x, y) * 0.85);
                    let (wr, wg, wb) = hsv_f32_to_rgb(wrap01(0.52 + swell * 0.10), 0.92, 0.24 + 0.42 * swell);
                    ((wr + bio * 0.45).min(1.0), (wg + bio * 0.88).min(1.0), (wb + bio * 0.98).min(1.0))
                }
                _ => hsv_f32_to_rgb(wrap01(bh + x * 0.22 + t * 0.05), bs, (0.35 + 0.65 * en.max(tr)).min(1.0)),
            };
            self.frame[led] = to_rgb_gamma(r, g, b, master);
        }
    }

    #[inline]
    fn sample_ripple_scalar(&self, x: f32, y: f32) -> f32 {
        let n = self.ripple_count;
        if n == 0 {
            return 0.0;
        }
        let mut best = 0.0f32;
        for i in 0..n {
            let r = self.ripples[i];
            let rad = r.age * 0.95;
            let outer = rad + 0.16;
            let dx = x - r.x;
            if fast_abs(dx) > outer {
                continue;
            }
            let dy = (y - r.y) * 0.42;
            if fast_abs(dy) > outer {
                continue;
            }
            let d2 = dx * dx + dy * dy;
            let inner = (rad - 0.16).max(0.0);
            if d2 > outer * outer || d2 < inner * inner {
                continue;
            }
            let wave = fast_abs(fast_sqrt(d2) - rad);
            if wave < 0.16 {
                let ring = (1.0 - wave * (1.0 / 0.16)) * (1.0 - r.age * (1.0 / 1.45)).max(0.0);
                if ring > best {
                    best = ring;
                }
            }
        }
        best
    }

    #[inline]
    fn sample_ripples_rgb(&self, x: f32, y: f32) -> (f32, f32, f32) {
        let n = self.ripple_count;
        if n == 0 {
            return (0.0, 0.0, 0.0);
        }
        let (mut ar, mut ag, mut ab) = (0.0f32, 0.0f32, 0.0f32);
        for i in 0..n {
            let r = self.ripples[i];
            let rad = r.age * 0.95;
            let outer = rad + 0.18;
            let dx = x - r.x;
            if fast_abs(dx) > outer {
                continue;
            }
            let dy = (y - r.y) * 0.42;
            if fast_abs(dy) > outer {
                continue;
            }
            let d2 = dx * dx + dy * dy;
            let inner = (rad - 0.18).max(0.0);
            if d2 > outer * outer || d2 < inner * inner {
                continue;
            }
            let wave = fast_abs(fast_sqrt(d2) - rad);
            if wave < 0.18 {
                let ring = (1.0 - wave * (1.0 / 0.18)) * (1.0 - r.age * (1.0 / 1.45)).max(0.0);
                ar += r.r * ring;
                ag += r.g * ring;
                ab += r.b * ring;
            }
        }
        (ar.min(1.0), ag.min(1.0), ab.min(1.0))
    }

    fn apply_power_budget(&mut self, max_sum: u32) {
        let mut sum = 0u32;
        for p in &self.frame {
            sum += p.r as u32 + p.g as u32 + p.b as u32;
        }
        if sum <= max_sum || sum == 0 {
            return;
        }
        let scale = (max_sum << 8) / sum;
        for p in self.frame.iter_mut() {
            p.r = ((p.r as u32 * scale) >> 8) as u8;
            p.g = ((p.g as u32 * scale) >> 8) as u8;
            p.b = ((p.b as u32 * scale) >> 8) as u8;
        }
    }

    /// Word-aligned WS2812B SPI2 DMA encoder for LED slice `start..end` (6 `u32` stores per LED).
    #[inline]
    pub fn encode_ws2812_spi_words_range(&self, out: &mut [u32; WS2812_SPI_WORDS], start: usize, end: usize) {
        let end = end.min(LED_COUNT);
        for i in start..end {
            let p = self.frame[i];
            let base = i * 6;
            out[base] = NIBBLE_LUT_U32[(p.g >> 4) as usize];
            out[base + 1] = NIBBLE_LUT_U32[(p.g & 0x0F) as usize];
            out[base + 2] = NIBBLE_LUT_U32[(p.r >> 4) as usize];
            out[base + 3] = NIBBLE_LUT_U32[(p.r & 0x0F) as usize];
            out[base + 4] = NIBBLE_LUT_U32[(p.b >> 4) as usize];
            out[base + 5] = NIBBLE_LUT_U32[(p.b & 0x0F) as usize];
        }
    }

    /// Word-aligned WS2812B SPI2 DMA encoder: 6 single-cycle `u32` stores per LED (588 stores total).
    #[inline]
    pub fn encode_ws2812_spi_words(&self, out: &mut [u32; WS2812_SPI_WORDS]) {
        self.encode_ws2812_spi_words_range(out, 0, LED_COUNT);
    }

    /// Byte-slice WS2812B SPI2 DMA encoder (GRB order, `0xF0` = 1, `0xC0` = 0).
    pub fn encode_ws2812_spi(&self, out: &mut [u8; WS2812_SPI_BYTES]) {
        for i in 0..LED_COUNT {
            let p = self.frame[i];
            let base = i * 24;
            out[base..base + 4].copy_from_slice(&NIBBLE_LUT_U32[(p.g >> 4) as usize].to_le_bytes());
            out[base + 4..base + 8].copy_from_slice(&NIBBLE_LUT_U32[(p.g & 0x0F) as usize].to_le_bytes());
            out[base + 8..base + 12].copy_from_slice(&NIBBLE_LUT_U32[(p.r >> 4) as usize].to_le_bytes());
            out[base + 12..base + 16].copy_from_slice(&NIBBLE_LUT_U32[(p.r & 0x0F) as usize].to_le_bytes());
            out[base + 16..base + 20].copy_from_slice(&NIBBLE_LUT_U32[(p.b >> 4) as usize].to_le_bytes());
            out[base + 20..base + 24].copy_from_slice(&NIBBLE_LUT_U32[(p.b & 0x0F) as usize].to_le_bytes());
        }
    }
}

#[inline(always)]
fn wrap01(x: f32) -> f32 {
    let f = x - (x as i32 as f32);
    if f < 0.0 { f + 1.0 } else { f }
}

#[inline(always)]
fn lerp(a: f32, b: f32, t: f32) -> f32 {
    a + (b - a) * t
}

#[inline(always)]
fn gamma_u8(x: f32) -> u8 {
    let c = x.clamp(0.0, 1.0);
    ((c * c) * 255.0 + 0.5) as u8
}

#[inline(always)]
fn to_rgb_gamma(r: f32, g: f32, b: f32, master: f32) -> Rgb {
    Rgb {
        r: gamma_u8(r * master),
        g: gamma_u8(g * master),
        b: gamma_u8(b * master),
    }
}

#[inline(always)]
pub fn hsv_f32_to_rgb(h: f32, s: f32, v: f32) -> (f32, f32, f32) {
    let h6 = wrap01(h) * 6.0;
    let sector = (h6 as u8) % 6;
    let f = h6 - (sector as f32);
    let p = v * (1.0 - s);
    let q = v * (1.0 - s * f);
    let t = v * (1.0 - s * (1.0 - f));
    match sector {
        0 => (v, t, p),
        1 => (q, v, p),
        2 => (p, v, t),
        3 => (p, q, v),
        4 => (t, p, v),
        _ => (v, p, q),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::board::KEYS;

    #[test]
    fn ws2812_encoder_matches_stock_grb_encoding() {
        let mut eng = RgbEngine::new();
        eng.frame.fill(Rgb::default());
        eng.frame[0] = Rgb { r: 0xAA, g: 0xF0, b: 0x01 };
        let mut spi = [0u8; WS2812_SPI_BYTES];
        eng.encode_ws2812_spi(&mut spi);
        assert_eq!(&spi[0..8], &[0xF0, 0xF0, 0xF0, 0xF0, 0xC0, 0xC0, 0xC0, 0xC0]);
        assert_eq!(&spi[8..16], &[0xF0, 0xC0, 0xF0, 0xC0, 0xF0, 0xC0, 0xF0, 0xC0]);
        assert_eq!(&spi[16..24], &[0xC0, 0xC0, 0xC0, 0xC0, 0xC0, 0xC0, 0xC0, 0xF0]);

        let mut words = [0u32; WS2812_SPI_WORDS];
        eng.encode_ws2812_spi_words(&mut words);
        assert_eq!(words[0].to_le_bytes(), [0xF0, 0xF0, 0xF0, 0xF0]);
        assert_eq!(words[1].to_le_bytes(), [0xC0, 0xC0, 0xC0, 0xC0]);
    }

    #[test]
    fn fast_sin_lut_matches_std_sin() {
        for i in -500..=500 {
            let turns = i as f32 * 0.0073;
            let got = fast_sin_turns(turns);
            let want = (turns * core::f32::consts::TAU).sin();
            assert!((got - want).abs() < 2e-4, "turns={turns} got={got} want={want}");
        }
    }

    #[test]
    fn analog_depth_glow_tracks_press_travel() {
        let mut eng = RgbEngine::new();
        eng.effect = 3;
        eng.brightness = 255;
        let mut travel = [0.0f32; KEY_COUNT];
        let pressed = [false; KEY_COUNT];
        eng.step(0.008, &travel, &pressed);
        let led0 = KEYS[0].led as usize;
        let rest_sum = eng.frame[led0].r as u32 + eng.frame[led0].g as u32 + eng.frame[led0].b as u32;

        travel[0] = 0.95;
        eng.step(0.008, &travel, &pressed);
        let deep_sum = eng.frame[led0].r as u32 + eng.frame[led0].g as u32 + eng.frame[led0].b as u32;
        assert!(deep_sum > rest_sum + 200, "expected bright analog glow: rest={rest_sum} deep={deep_sum}");
    }

    #[test]
    fn all_25_effects_render_cleanly_within_power_budget() {
        let mut eng = RgbEngine::new();
        eng.brightness = 255;
        let mut travel = [0.0f32; KEY_COUNT];
        let mut pressed = [false; KEY_COUNT];
        travel[10] = 0.8;
        pressed[10] = true;
        for eff in 0..=MAX_EFFECT_ID {
            eng.effect = eff;
            eng.step(0.008, &travel, &pressed);
            let sum: u32 = eng.frame.iter().map(|p| p.r as u32 + p.g as u32 + p.b as u32).sum();
            assert!(sum <= 13600, "effect {eff} exceeded power budget: {sum}");
        }
    }

    #[test]
    fn time_sliced_render_matches_single_shot_across_all_25_effects() {
        let mut travel = [0.0f32; KEY_COUNT];
        let mut bits = [0u32; BITSET_WORDS];
        for k in [0usize, 10, 35, 55, 72] {
            travel[k] = 0.75;
            bits[k >> 5] |= 1u32 << (k & 31);
        }
        for eff in 0..=MAX_EFFECT_ID {
            let mut full = RgbEngine::new();
            let mut sliced = RgbEngine::new();
            full.effect = eff;
            sliced.effect = eff;
            full.host_leds = 0x03;
            sliced.host_leds = 0x03;

            full.step_bits(0.008, &travel, &bits);
            if sliced.begin_frame_bits(0.008, &travel, &bits) {
                sliced.render_range(0, 25);
                sliced.render_range(25, 50);
                sliced.render_range(50, 75);
                sliced.render_range(75, LED_COUNT);
                sliced.finish_frame();
            }
            assert_eq!(full.frame, sliced.frame, "sliced mismatch on effect {eff}");
        }
    }
}
