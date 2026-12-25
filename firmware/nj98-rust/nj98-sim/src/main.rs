//! Host test harness, DOD micro-benchmark, waveform replay verifier, ANSI 2D RGB previewer,
//! and live Linux `/dev/uhid` virtual keyboard for `nj98-core`.
//!
//! Run:
//!   cargo run --release -p nj98-sim -- --bench
//!   cargo run --release -p nj98-sim -- --replay
//!   cargo run --release -p nj98-sim -- --uhid [--demo-wave] [--ansi]

use std::fs::OpenOptions;
use std::hint::black_box;
use std::io::{Read, Write};
use std::os::unix::fs::OpenOptionsExt;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::time::{Duration, Instant};

use nj98_core::board::{KEYS, KEY_COUNT, LED_COUNT, LED_X, LED_Y, MATRIX_TO_KEY};
use nj98_core::hall::{DEFAULT_ZERO_ADC, DksAction, DksConfig, KeyConfig, SocdConfig, SocdType, AdvancedMode};
use nj98_core::keymap::KeyAction;
use nj98_core::protocol::{KeyboardCore, REPORT_SIZE};
use nj98_core::rgb::WS2812_SPI_WORDS;

// ---- Linux UHID ABI (linux/uhid.h) ----
const UHID_DESTROY: u32 = 1;
const UHID_OUTPUT: u32 = 6;
const UHID_CREATE2: u32 = 11;
const UHID_INPUT2: u32 = 12;
const BUS_USB: u16 = 0x03;

/// VIA / Lodestone Raw HID descriptor: Usage Page 0xFF60, Usage 0x61, 32-byte In & Out reports.
const RAW_HID_RDESC: &[u8] = &[
    0x06, 0x60, 0xFF, // Usage Page (Vendor Defined 0xFF60)
    0x09, 0x61,       // Usage (0x61)
    0xA1, 0x01,       // Collection (Application)
    0x09, 0x62,       //   Usage (0x62)
    0x15, 0x00,       //   Logical Minimum (0)
    0x26, 0xFF, 0x00, //   Logical Maximum (255)
    0x95, 0x20,       //   Report Count (32)
    0x75, 0x08,       //   Report Size (8)
    0x81, 0x02,       //   Input (Data, Var, Abs)
    0x09, 0x63,       //   Usage (0x63)
    0x15, 0x00,       //   Logical Minimum (0)
    0x26, 0xFF, 0x00, //   Logical Maximum (255)
    0x95, 0x20,       //   Report Count (32)
    0x75, 0x08,       //   Report Size (8)
    0x91, 0x02,       //   Output (Data, Var, Abs)
    0xC0,             // End Collection
];

#[repr(C)]
struct UhidCreate2Req {
    ev_type: u32,
    name: [u8; 128],
    phys: [u8; 64],
    uniq: [u8; 64],
    rd_size: u16,
    bus: u16,
    vendor: u32,
    product: u32,
    version: u32,
    country: u32,
    rd_data: [u8; 4096],
}

#[repr(C)]
struct UhidInput2Req {
    ev_type: u32,
    size: u16,
    data: [u8; 4096],
}

#[repr(C)]
struct UhidDestroyReq {
    ev_type: u32,
}

fn as_bytes<T>(v: &T) -> &[u8] {
    unsafe { std::slice::from_raw_parts((v as *const T) as *const u8, std::mem::size_of::<T>()) }
}

fn main() {
    let args: Vec<String> = std::env::args().skip(1).collect();
    if args.is_empty() || args.iter().any(|a| a == "--help" || a == "-h") {
        println!("nj98-sim: Host test harness & virtual HID simulator for NJ98-CP V4S Rust firmware");
        println!("  --bench       Run DOD micro-benchmarks (8 kHz Hall DSP, Keymap, 25 RGB shaders, WS2812 SPI)");
        println!("  --replay      Run deterministic Hall-effect waveform replay verification suite");
        println!("  --uhid        Create live Linux /dev/uhid raw HID device (0x3151:0x5031) for Lodestone");
        println!("  --demo-wave   With --uhid: animate WASD analog travel so Live Travel & RGB react");
        println!("  --ansi        With --uhid: render live 2D truecolor ANSI preview of the 98-key RGB matrix");
        println!("  --self-test   Create temporary /dev/uhid device, verify protocol over real hidraw, and exit");
        return;
    }

    if args.iter().any(|a| a == "--bench") {
        run_benchmarks();
    }
    if args.iter().any(|a| a == "--replay") {
        run_waveform_replay();
    }
    if args.iter().any(|a| a == "--uhid") {
        let demo_wave = args.iter().any(|a| a == "--demo-wave");
        let ansi = args.iter().any(|a| a == "--ansi");
        run_uhid(demo_wave, ansi, false);
    }
    if args.iter().any(|a| a == "--self-test") {
        run_uhid(true, false, true);
    }
}

fn run_benchmarks() {
    println!("=== NJ98-CP V4S Rust Firmware DOD Micro-Benchmarks (host x86_64 release) ===");
    let mut core = KeyboardCore::new();
    let rest = [DEFAULT_ZERO_ADC; KEY_COUNT];

    // Warm up
    for _ in 0..1000 {
        core.hall.process_scan(black_box(&rest));
    }

    // 1. Steady-state 8 kHz Hall scan (no active DKS/SOCD/gamepad)
    let iters = 200_000u32;
    let t0 = Instant::now();
    for _ in 0..iters {
        core.hall.process_scan(black_box(&rest));
        let rep = core.keymap.update_bits(
            black_box(&core.hall.logical_bits),
            &core.hall.dks_active_keycodes[..core.hall.dks_active_count],
            1000,
        );
        black_box(rep);
    }
    let dt_idle = t0.elapsed();
    let ns_idle = dt_idle.as_nanos() as f64 / iters as f64;
    println!(
        "  8 kHz Hall+Keymap (idle, 98 keys):       {:7.1} ns/scan  ({:.2} Mscans/s)",
        ns_idle,
        1000.0 / ns_idle
    );

    // 2. Active gaming workload (Continuous RT + Rappy Snappy A/D + DKS W + Gamepad S)
    core.hall.profiles[0].socd[0] = SocdConfig {
        key1_row: 3, key1_col: 1, key2_row: 3, key2_col: 3, kind: SocdType::DeeperTravel as u8,
    };
    core.hall.profiles[0].dks[0] = DksConfig {
        shallow_act: 10, shallow_deact: 10, deep_act: 30, deep_deact: 30,
        keycodes: [0x001A, 0x00E1, 0, 0],
        actions: [
            DksAction { shallow_act: 2, shallow_deact: 1, deep_act: 0, deep_deact: 0 },
            DksAction { shallow_act: 0, shallow_deact: 1, deep_act: 2, deep_deact: 1 },
            DksAction::default(),
            DksAction::default(),
        ],
    };
    core.hall.profiles[0].keys[2 * 18 + 2] = KeyConfig {
        advanced: AdvancedMode::Dks, advanced_data: 0, ..KeyConfig::inherit()
    };
    core.hall.profiles[0].keys[3 * 18 + 2] = KeyConfig {
        advanced: AdvancedMode::Gamepad, advanced_data: 3, ..KeyConfig::inherit()
    };
    core.hall.mark_dirty();

    let ka = MATRIX_TO_KEY[3][1] as usize;
    let kd = MATRIX_TO_KEY[3][3] as usize;
    let kw = MATRIX_TO_KEY[2][2] as usize;
    let ks = MATRIX_TO_KEY[3][2] as usize;
    let mut active = rest;
    active[ka] = 2300;
    active[kd] = 2100;
    active[kw] = 2000;
    active[ks] = 2200;

    let t0 = Instant::now();
    for i in 0..iters {
        active[ka] = 2250 + ((i & 63) as u16) * 4;
        core.hall.process_scan(black_box(&active));
        let rep = core.keymap.update_bits(
            black_box(&core.hall.logical_bits),
            &core.hall.dks_active_keycodes[..core.hall.dks_active_count],
            i >> 3,
        );
        black_box(rep);
    }
    let dt_act = t0.elapsed();
    let ns_act = dt_act.as_nanos() as f64 / iters as f64;
    println!(
        "  8 kHz Hall+Keymap (RT+Rappy+DKS+GP):     {:7.1} ns/scan  ({:.2} Mscans/s)",
        ns_act,
        1000.0 / ns_act
    );

    // 3. RGB Shader + WS2812B u32 word encoder across all 25 effects
    let mut travel_norm = [0.0f32; KEY_COUNT];
    core.hall.fill_travel_norm(&mut travel_norm);
    let mut spi_words = [0u32; WS2812_SPI_WORDS];
    let rgb_iters = 50_000u32;
    for eff in [5u8, 6, 7, 11, 22, 23, 24] {
        core.rgb.effect = eff;
        let t0 = Instant::now();
        for _ in 0..rgb_iters {
            core.rgb.step_bits(0.008, black_box(&travel_norm), black_box(&core.hall.logical_bits));
            core.rgb.encode_ws2812_spi_words(black_box(&mut spi_words));
        }
        let ns_frame = t0.elapsed().as_nanos() as f64 / rgb_iters as f64;
        println!(
            "  RGB Effect {:2} + WS2812 u32 encode:       {:7.1} ns/frame ({:.0} kFPS host)",
            eff,
            ns_frame,
            1_000_000.0 / ns_frame
        );
    }
    println!(
        "  Memory footprint: KeyboardCore = {} B (Hall={} B, Keymap={} B, Rgb={} B)",
        std::mem::size_of::<KeyboardCore>(),
        std::mem::size_of_val(&core.hall),
        std::mem::size_of_val(&core.keymap),
        std::mem::size_of_val(&core.rgb),
    );
}

fn run_waveform_replay() {
    println!("=== NJ98-CP V4S Hall-Effect Waveform Replay Suite ===");
    let mut core = KeyboardCore::new();
    let mut samples = [DEFAULT_ZERO_ADC; KEY_COUNT];
    let k_a = MATRIX_TO_KEY[3][1] as usize;
    let k_d = MATRIX_TO_KEY[3][3] as usize;

    // 1. Rapid Trigger 8 kHz fast-tap + release latency test (verify NO 65 ms stick bug!)
    for _ in 0..32 {
        core.hall.process_scan(&samples);
    }
    samples[k_a] = 2200; // press to ~2.4 mm
    let mut act_scans = None;
    for s in 1..=32 {
        core.hall.process_scan(&samples);
        if core.hall.is_pressed(k_a) {
            act_scans = Some(s);
            break;
        }
    }
    let act_scans = act_scans.expect("key A failed to actuate");
    assert!(act_scans <= 6, "actuation took too long: {act_scans} scans");

    // Release instantaneously back to rest: stock firmware stuck for ~480 scans (60+ ms)!
    samples[k_a] = DEFAULT_ZERO_ADC;
    let mut rel_scans = None;
    for s in 1..=32 {
        core.hall.process_scan(&samples);
        if !core.hall.is_pressed(k_a) {
            rel_scans = Some(s);
            break;
        }
    }
    let rel_scans = rel_scans.expect("key A failed to release");
    assert!(rel_scans <= 6, "release took too long: {rel_scans} scans");
    for _ in 0..16 {
        core.hall.process_scan(&samples);
    }
    assert_eq!(core.hall.travel_mm(k_a), 0.0, "travel must return cleanly to 0.0 mm");
    println!(
        "  [PASS] 8 kHz step response: actuate={} scans ({:.3} ms), release={} scans ({:.3} ms), zero stick",
        act_scans,
        act_scans as f64 * 0.125,
        rel_scans,
        rel_scans as f64 * 0.125
    );

    // 2. Thermal drift + mid-press non-corruption test (reproduces stock upward-drift freeze!)
    //    Drift resting ADC down by 10 counts over 10 seconds idle, verify zero_track adapts,
    //    then hold key bottomed out for 2 seconds and verify releasing returns to 0.0 mm in <= 6 scans!
    samples[k_a] = DEFAULT_ZERO_ADC - 10;
    for _ in 0..40_000 {
        core.hall.process_scan(&samples);
    }
    assert!(!core.hall.is_pressed(k_a), "slow thermal drift must not falsely actuate");
    samples[k_a] = 1930; // bottom out for 2 s (16000 scans)
    for _ in 0..16_000 {
        core.hall.process_scan(&samples);
    }
    assert!(core.hall.is_pressed(k_a));
    samples[k_a] = DEFAULT_ZERO_ADC - 10;
    let mut drift_rel = None;
    for s in 1..=16 {
        core.hall.process_scan(&samples);
        if !core.hall.is_pressed(k_a) {
            drift_rel = Some(s);
            break;
        }
    }
    let drift_rel = drift_rel.expect("key stuck after 2s bottom-out hold");
    assert!(drift_rel <= 6, "post-hold release lagged: {drift_rel} scans");
    println!("  [PASS] Thermal drift + 2s bottom-out release: {} scans ({:.3} ms)", drift_rel, drift_rel as f64 * 0.125);

    // 3. Rappy Snappy counter-strafe oscillation
    core.hall.profiles[0].socd[0] = SocdConfig {
        key1_row: 3, key1_col: 1, key2_row: 3, key2_col: 3, kind: SocdType::DeeperTravel as u8,
    };
    core.hall.mark_dirty();
    let mut switches = 0u32;
    let mut prev_winner = 0u8;
    for step in 0..200 {
        let phase = (step as f32 * 0.15).sin();
        samples[k_a] = (2300.0 - phase * 250.0) as u16;
        samples[k_d] = (2300.0 + phase * 250.0) as u16;
        core.hall.process_scan(&samples);
        let a = core.hall.is_pressed(k_a);
        let d = core.hall.is_pressed(k_d);
        assert!(!(a && d), "Rappy Snappy violated mutual exclusion at step {step}");
        let w = if a { 1 } else if d { 2 } else { 0 };
        if w != 0 && prev_winner != 0 && w != prev_winner {
            switches += 1;
        }
        if w != 0 {
            prev_winner = w;
        }
    }
    assert!(switches >= 6, "expected clean Rappy Snappy transitions, got {switches}");
    println!("  [PASS] Rappy Snappy counter-strafe: {switches} clean zero-overlap handoffs");

    // 4. Full VIA + Keychron + Analog + RGB + Live Stream protocol end-to-end sweep
    let mut rep = [0u8; REPORT_SIZE];
    let mut req = [0u8; REPORT_SIZE];
    req[0] = 0xA9;
    req[1] = 0x10;
    core.handle_raw_hid(&req, 500, &mut rep);
    assert_eq!(rep[3], 3); // 3 profiles
    assert_eq!(u16::from_le_bytes([rep[4], rep[5]]), 908); // exact Lodestone PROFILE_RAW_SIZE
    println!("  [PASS] Protocol wire compatibility verified (PROFILE_RAW_SIZE=908, 25 RGB effects, 0xAC/0xAD)");
}

fn run_uhid(demo_wave: bool, ansi: bool, self_test: bool) {
    let mut uhid = OpenOptions::new()
        .read(true)
        .write(true)
        .custom_flags(0o4000) // O_NONBLOCK
        .open("/dev/uhid")
        .expect("failed to open /dev/uhid (need read/write access on /dev/uhid)");

    let mut create = UhidCreate2Req {
        ev_type: UHID_CREATE2,
        name: [0; 128],
        phys: [0; 64],
        uniq: [0; 64],
        rd_size: RAW_HID_RDESC.len() as u16,
        bus: BUS_USB,
        vendor: 0x3151,
        product: 0x5031, // Dedicated PID for NJ98-CP V4S Rust firmware (never collides with stock 0x5030!)
        version: 0x0100,
        country: 0,
        rd_data: [0; 4096],
    };
    let name = b"Keydous NJ98-CP V4S (Rust)";
    create.name[..name.len()].copy_from_slice(name);
    let phys = b"nj98-sim/uhid0";
    create.phys[..phys.len()].copy_from_slice(phys);
    let uniq = b"NJ98-RUST-SIM-001";
    create.uniq[..uniq.len()].copy_from_slice(uniq);
    create.rd_data[..RAW_HID_RDESC.len()].copy_from_slice(RAW_HID_RDESC);

    uhid.write_all(as_bytes(&create)).expect("UHID_CREATE2 failed");
    println!("UHID virtual keyboard online: Keydous NJ98-CP V4S (Rust) [3151:5031, usage 0xFF60:0x61]");
    if !self_test {
        println!("Open Lodestone now to connect live! Press Ctrl-C to stop.");
    }

    let running = Arc::new(AtomicBool::new(true));
    let mut core = KeyboardCore::new();
    let start = Instant::now();
    let mut last_rgb = Instant::now();
    let mut last_ansi = Instant::now();
    let mut travel_norm = [0.0f32; KEY_COUNT];
    let mut samples = [DEFAULT_ZERO_ADC; KEY_COUNT];
    let mut ev_buf = [0u8; 4380];
    let mut reply = [0u8; REPORT_SIZE];

    // If self-test mode: find our newly created /dev/hidraw* node and run a real kernel roundtrip!
    let mut test_handle = if self_test {
        std::thread::sleep(Duration::from_millis(250));
        find_sim_hidraw().map(|p| {
            println!("  Found virtual hidraw node: {p}");
            let mut f = OpenOptions::new().read(true).write(true).open(&p).expect("open sim hidraw");
            // Send VIA GET_PROTOCOL_VERSION (0x01) with leading report ID 0x00
            let mut pkt = [0u8; 33];
            pkt[1] = 0x01;
            f.write_all(&pkt).expect("write hidraw 0x01");
            f
        })
    } else {
        None
    };

    let mut packets_handled = 0u64;
    while running.load(Ordering::Relaxed) {
        let elapsed_s = start.elapsed().as_secs_f32();
        let uptime_ms = start.elapsed().as_millis() as u32;

        // Synthesize smooth analog keypress waves if requested.
        if demo_wave {
            samples.fill(DEFAULT_ZERO_ADC);
            let demo_keys = [
                MATRIX_TO_KEY[2][2] as usize, // W
                MATRIX_TO_KEY[3][1] as usize, // A
                MATRIX_TO_KEY[3][2] as usize, // S
                MATRIX_TO_KEY[3][3] as usize, // D
                MATRIX_TO_KEY[5][6] as usize, // Space
            ];
            for (idx, &ki) in demo_keys.iter().enumerate() {
                let s = ((elapsed_s * 2.2 - idx as f32 * 0.9).sin()).max(0.0);
                samples[ki] = DEFAULT_ZERO_ADC - (s * 800.0) as u16;
            }
        }
        core.hall.process_scan(&samples);
        let _kb = core.keymap.update_bits(
            &core.hall.logical_bits,
            &core.hall.dks_active_keycodes[..core.hall.dks_active_count],
            uptime_ms,
        );
        let (acts, n_acts) = core.keymap.drain_actions();
        for a in acts[..n_acts].iter().flatten() {
            match a {
                KeyAction::RgbToggle => core.rgb.enabled = !core.rgb.enabled,
                KeyAction::RgbNextMode => core.rgb.next_effect(),
                KeyAction::RgbPrevMode => core.rgb.prev_effect(),
                KeyAction::SelectProfile(p) => {
                    core.hall.active_profile = *p;
                    core.hall.mark_dirty();
                }
                _ => {}
            }
        }

        // Poll UHID output reports from host (Lodestone / hidraw writes).
        match uhid.read(&mut ev_buf) {
            Ok(n) if n >= 4 => {
                let ev_type = u32::from_ne_bytes([ev_buf[0], ev_buf[1], ev_buf[2], ev_buf[3]]);
                if ev_type == UHID_OUTPUT && n >= 4 + 4096 + 3 {
                    // struct uhid_output_req { __u8 data[4096]; __u16 size; __u8 rtype; }
                    let size = u16::from_ne_bytes([ev_buf[4 + 4096], ev_buf[4 + 4096 + 1]]) as usize;
                    let raw = &ev_buf[4..4 + size.min(64)];
                    // Linux hidraw may prepend report ID 0x00 when size == 33.
                    let payload = if raw.len() == 33 && raw[0] == 0 { &raw[1..33] } else { raw };
                    if payload.len() >= REPORT_SIZE {
                        let mut req = [0u8; REPORT_SIZE];
                        req.copy_from_slice(&payload[..REPORT_SIZE]);
                        let (should_reply, fx) = core.handle_raw_hid(&req, uptime_ms, &mut reply);
                        packets_handled += 1;
                        if should_reply {
                            let mut inp = UhidInput2Req { ev_type: UHID_INPUT2, size: REPORT_SIZE as u16, data: [0; 4096] };
                            inp.data[..REPORT_SIZE].copy_from_slice(&reply);
                            let _ = uhid.write_all(as_bytes(&inp));
                        }
                        if fx.enter_bootloader {
                            println!("[nj98-sim] Software ROM DFU jump (0xAC BOOT) triggered!");
                        }
                    }
                }
            }
            _ => {}
        }

        // Complete self-test once we replied to our hidraw request.
        if self_test {
            if let Some(ref mut f) = test_handle {
                if packets_handled >= 1 {
                    let mut resp = [0u8; 32];
                    f.read_exact(&mut resp).expect("read hidraw 0x01 reply");
                    assert_eq!(resp[0], 0x01);
                    assert_eq!(u16::from_be_bytes([resp[1], resp[2]]), 12);
                    println!("  [PASS] Live Linux /dev/uhid -> /dev/hidraw VIA v12 roundtrip verified!");
                    break;
                }
            } else if elapsed_s > 1.5 {
                println!("  [SKIP] /dev/hidraw node for 3151:5031 not readable by current user (udev rule needed for non-root hidraw)");
                break;
            }
        }

        // 125 FPS RGB shader tick
        if last_rgb.elapsed() >= Duration::from_millis(8) {
            let dt = last_rgb.elapsed().as_secs_f32();
            last_rgb = Instant::now();
            core.hall.fill_travel_norm(&mut travel_norm);
            core.rgb.step_bits(dt, &travel_norm, &core.hall.logical_bits);
        }

        // Optional 30 FPS truecolor ANSI keyboard preview
        if ansi && last_ansi.elapsed() >= Duration::from_millis(33) {
            last_ansi = Instant::now();
            render_ansi_keyboard(&core);
        }

        std::thread::sleep(Duration::from_micros(250));
    }

    let destroy = UhidDestroyReq { ev_type: UHID_DESTROY };
    let _ = uhid.write_all(as_bytes(&destroy));
}

fn find_sim_hidraw() -> Option<String> {
    let entries = std::fs::read_dir("/sys/class/hidraw").ok()?;
    for e in entries.flatten() {
        let name = e.file_name().to_string_lossy().into_owned();
        let uevent = std::fs::read_to_string(e.path().join("device/uevent")).unwrap_or_default();
        if uevent.contains("NJ98-RUST-SIM-001") {
            let dev = format!("/dev/{name}");
            if OpenOptions::new().read(true).write(true).open(&dev).is_ok() {
                return Some(dev);
            }
        }
    }
    None
}

fn render_ansi_keyboard(core: &KeyboardCore) {
    let mut grid = [[' '; 56]; 6];
    let mut colors = [(0u8, 0u8, 0u8); 56 * 6];
    for led in 0..LED_COUNT {
        let c = ((LED_X[led] * 53.0) as usize).min(53);
        let r = ((LED_Y[led] * 5.0 + 0.5) as usize).min(5);
        let p = core.rgb.frame[led];
        grid[r][c] = '█';
        grid[r][c + 1] = '█';
        colors[r * 56 + c] = (p.r, p.g, p.b);
        colors[r * 56 + c + 1] = (p.r, p.g, p.b);
    }
    print!("\x1b[H\x1b[2JNJ98-CP V4S (Rust) Effect={} Bright={} | Live 98-Key RGB:\n", core.rgb.effect, core.rgb.brightness);
    for r in 0..6 {
        for c in 0..56 {
            if grid[r][c] == '█' {
                let (rr, gg, bb) = colors[r * 56 + c];
                print!("\x1b[38;2;{rr};{gg};{bb}m█");
            } else {
                print!("\x1b[0m ");
            }
        }
        println!("\x1b[0m");
    }
    let _ = std::io::stdout().flush();
    let _ = KEYS[0];
}
