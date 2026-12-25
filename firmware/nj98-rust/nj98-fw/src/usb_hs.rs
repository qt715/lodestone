//! Bare-metal USB 2.0 High-Speed (480 Mbps, 8 kHz native `bInterval = 1`) Synopsys DWC2 / AT32F405
//! `OTGHS1` (`0x4004_0000`) composite HID driver.
//!
//! Composite interfaces:
//! - IF0 (EP1 IN):  NKRO + Boot 6KRO Keyboard + Consumer Media Control (8 kHz!)
//! - IF1 (EP2 IN/OUT): VIA v12 + Keychron/Lodestone Analog/RGB/Misc/Bootloader/Live-RGB Raw HID (32 B, 0xFF60:0x61)
//! - IF2 (EP3 IN):  6-Axis 32-Button Analog HID Gamepad (8 kHz!)

use nj98_core::hall::GamepadReport;
use nj98_core::keymap::{HidKeyboardState, NKRO_BYTES};
use nj98_core::protocol::REPORT_SIZE;

use crate::at32f405::{cycles, delay_us, modify, rd, wr, CRM_BASE, OTGHS1_BASE};

// ---- DWC2 OTGHS1 register offsets ----
const GAHBCFG: usize = OTGHS1_BASE + 0x008;
const GUSBCFG: usize = OTGHS1_BASE + 0x00C;
const GRSTCTL: usize = OTGHS1_BASE + 0x010;
const GINTSTS: usize = OTGHS1_BASE + 0x014;
const GRXSTSP: usize = OTGHS1_BASE + 0x020;
const GRXFSIZ: usize = OTGHS1_BASE + 0x024;
const GNPTXFSIZ: usize = OTGHS1_BASE + 0x028;
const GCCFG: usize = OTGHS1_BASE + 0x038;
const DIEPTXF1: usize = OTGHS1_BASE + 0x104;
const DIEPTXF2: usize = OTGHS1_BASE + 0x108;
const DIEPTXF3: usize = OTGHS1_BASE + 0x10C;

const GINTMSK: usize = OTGHS1_BASE + 0x018;
const DCFG: usize = OTGHS1_BASE + 0x800;
const DCTL: usize = OTGHS1_BASE + 0x804;
const DSTS: usize = OTGHS1_BASE + 0x808;
const DIEPMSK: usize = OTGHS1_BASE + 0x810;
const DOEPMSK: usize = OTGHS1_BASE + 0x814;
const DAINTMSK: usize = OTGHS1_BASE + 0x81C;
const PCGCCTL: usize = OTGHS1_BASE + 0xE00;

#[inline(always)]
const fn diepctl(ep: usize) -> usize { OTGHS1_BASE + 0x900 + ep * 0x20 }
#[inline(always)]
const fn diepint(ep: usize) -> usize { OTGHS1_BASE + 0x908 + ep * 0x20 }
#[inline(always)]
const fn dieptsiz(ep: usize) -> usize { OTGHS1_BASE + 0x910 + ep * 0x20 }
#[inline(always)]
const fn dtxfsts(ep: usize) -> usize { OTGHS1_BASE + 0x918 + ep * 0x20 }
#[inline(always)]
const fn doepctl(ep: usize) -> usize { OTGHS1_BASE + 0xB00 + ep * 0x20 }
#[inline(always)]
const fn doepint(ep: usize) -> usize { OTGHS1_BASE + 0xB08 + ep * 0x20 }
#[inline(always)]
const fn doeptsiz(ep: usize) -> usize { OTGHS1_BASE + 0xB10 + ep * 0x20 }
#[inline(always)]
const fn ep_fifo(ep: usize) -> usize { OTGHS1_BASE + 0x1000 + ep * 0x1000 }

// ---- USB Descriptors (VID 0x3151, PID 0x5031 = Keydous NJ98-CP V4S Rust) ----
static DEVICE_DESC: [u8; 18] = [
    18, 0x01,       // bLength, DEVICE
    0x00, 0x02,     // bcdUSB = 2.00
    0x00, 0x00, 0x00,
    64,             // bMaxPacketSize0 = 64
    0x51, 0x31,     // idVendor  = 0x3151 (Keydous)
    0x31, 0x50,     // idProduct = 0x5031 (NJ98-CP V4S Rust)
    0x00, 0x01,     // bcdDevice = 1.00
    1, 2, 3,        // iManufacturer, iProduct, iSerialNumber
    1,              // bNumConfigurations
];

/// IF0: NKRO Keyboard (Report ID 1) + Consumer Control (Report ID 2)
static KBD_RDESC: [u8; 89] = [
    // Report ID 1: NKRO Keyboard (1B mods + 15B bitmap for usages 0x00..0x77) + 5-bit LEDs
    0x05, 0x01, 0x09, 0x06, 0xA1, 0x01, 0x85, 0x01,
    0x05, 0x07, 0x19, 0xE0, 0x29, 0xE7, 0x15, 0x00, 0x25, 0x01, 0x75, 0x01, 0x95, 0x08, 0x81, 0x02,
    0x05, 0x08, 0x19, 0x01, 0x29, 0x05, 0x75, 0x01, 0x95, 0x05, 0x91, 0x02,
    0x75, 0x03, 0x95, 0x01, 0x91, 0x01,
    0x05, 0x07, 0x19, 0x00, 0x29, 0x77, 0x15, 0x00, 0x25, 0x01, 0x75, 0x01, 0x95, 0x78, 0x81, 0x02,
    0xC0,
    // Report ID 2: Consumer Control (16-bit usage)
    0x05, 0x0C, 0x09, 0x01, 0xA1, 0x01, 0x85, 0x02,
    0x15, 0x00, 0x26, 0xFF, 0x03, 0x19, 0x00, 0x2A, 0xFF, 0x03, 0x75, 0x10, 0x95, 0x01, 0x81, 0x00,
    0xC0,
    0x00, 0x00, 0x00, 0x00, 0x00, // pad-free exact length checked via KBD_RDESC_LEN below
];
const KBD_RDESC_LEN: usize = 84;

/// IF1: VIA v12 / Keychron / Lodestone Raw HID (Usage Page 0xFF60, Usage 0x61, 32 B In/Out)
static RAW_RDESC: [u8; 34] = [
    0x06, 0x60, 0xFF, 0x09, 0x61, 0xA1, 0x01,
    0x09, 0x62, 0x15, 0x00, 0x26, 0xFF, 0x00, 0x95, 0x20, 0x75, 0x08, 0x81, 0x02,
    0x09, 0x63, 0x15, 0x00, 0x26, 0xFF, 0x00, 0x95, 0x20, 0x75, 0x08, 0x91, 0x02,
    0xC0,
];

/// IF2: 6-Axis (-127..127) + 32-Button Analog Gamepad (10-byte report)
static GAMEPAD_RDESC: [u8; 44] = [
    0x05, 0x01, 0x09, 0x05, 0xA1, 0x01,
    0x05, 0x01, 0x09, 0x30, 0x09, 0x31, 0x09, 0x32, 0x09, 0x33, 0x09, 0x34, 0x09, 0x35,
    0x15, 0x81, 0x25, 0x7F, 0x75, 0x08, 0x95, 0x06, 0x81, 0x02,
    0x05, 0x09, 0x19, 0x01, 0x29, 0x20, 0x15, 0x00, 0x25, 0x01, 0x75, 0x01, 0x95, 0x20,
];
// Append Input(Data,Var,Abs) + End Collection in a clean 47-byte descriptor:
static GAMEPAD_RDESC_FULL: [u8; 47] = {
    let mut d = [0u8; 47];
    let mut i = 0;
    while i < 44 {
        d[i] = GAMEPAD_RDESC[i];
        i += 1;
    }
    d[44] = 0x81;
    d[45] = 0x02;
    d[46] = 0xC0;
    d
};

/// Composite Configuration Descriptor (9 + 25 + 32 + 25 = 91 bytes, all EPs `bInterval = 1` = 8 kHz HS!).
static CONFIG_DESC: [u8; 91] = [
    // Configuration Header (9 B)
    9, 0x02, 91, 0, 3, 1, 0, 0xA0, 250, // 500 mA bus-powered

    // IF0: NKRO Keyboard + Consumer (25 B)
    9, 0x04, 0, 0, 1, 0x03, 0x01, 0x01, 0,
    9, 0x21, 0x11, 0x01, 0, 1, 0x22, KBD_RDESC_LEN as u8, 0,
    7, 0x05, 0x81, 0x03, 32, 0, 1, // EP1 IN, Interrupt, 32 B, bInterval=1 (125 us = 8 kHz!)

    // IF1: VIA / Lodestone Raw HID (32 B)
    9, 0x04, 1, 0, 2, 0x03, 0x00, 0x00, 0,
    9, 0x21, 0x11, 0x01, 0, 1, 0x22, RAW_RDESC.len() as u8, 0,
    7, 0x05, 0x82, 0x03, 32, 0, 1, // EP2 IN, 32 B, 8 kHz
    7, 0x05, 0x02, 0x03, 32, 0, 1, // EP2 OUT, 32 B, 8 kHz

    // IF2: Analog Gamepad (25 B)
    9, 0x04, 2, 0, 1, 0x03, 0x00, 0x00, 0,
    9, 0x21, 0x11, 0x01, 0, 1, 0x22, GAMEPAD_RDESC_FULL.len() as u8, 0,
    7, 0x05, 0x83, 0x03, 16, 0, 1, // EP3 IN, 16 B, 8 kHz
];

pub struct UsbHsDevice {
    pub configured: bool,
    pub host_leds: u8,
    pub boot_protocol: bool,
    setup_buf: [u8; 8],
    setup_pending: bool,
    pending_raw_out: Option<[u8; REPORT_SIZE]>,
    pending_ep0_out_leds: bool,
    last_nkro: bool,
    sof_pending: bool,
    last_sof_cyc: u32,
    last_kbd: HidKeyboardState,
    last_gp: GamepadReport,
}

impl UsbHsDevice {
    pub const fn new() -> Self {
        Self {
            configured: false,
            host_leds: 0,
            boot_protocol: false,
            setup_buf: [0; 8],
            setup_pending: false,
            pending_raw_out: None,
            pending_ep0_out_leds: false,
            last_nkro: true,
            sof_pending: false,
            last_sof_cyc: 0,
            last_kbd: HidKeyboardState { mods: 0, nkro: [0; NKRO_BYTES], boot_keys: [0; 6], consumer: 0 },
            last_gp: GamepadReport { axes: [0; 6], buttons: 0 },
        }
    }

    /// Consume the latest 125 µs USB 2.0 HS SOF DWT cycle timestamp, if a new SOF arrived.
    #[inline(always)]
    pub fn take_sof_cyc(&mut self) -> Option<u32> {
        if self.sof_pending {
            self.sof_pending = false;
            Some(self.last_sof_cyc)
        } else {
            None
        }
    }

    /// Program RX/TX FIFO sizes and flush both FIFOs afterward so internal DWC2 pointers sync.
    unsafe fn configure_and_flush_fifos() {
        unsafe {
            // RX FIFO = 256 words, EP0 TX = 64 words, EP1/2/3 TX = 64 words each (total 512 / 1024 words).
            wr(GRXFSIZ, 256);
            wr(GNPTXFSIZ, (64 << 16) | 256);
            wr(DIEPTXF1, (64 << 16) | 320);
            wr(DIEPTXF2, (64 << 16) | 384);
            wr(DIEPTXF3, (64 << 16) | 448);

            // Flush all TX FIFOs (TXFNUM=0x10, TXFFLSH bit 5) and RX FIFO (RXFFLSH bit 4) AFTER sizing!
            wr(GRSTCTL, (0x10 << 6) | (1 << 5));
            while (rd(GRSTCTL) & (1 << 5)) != 0 {}
            wr(GRSTCTL, 1 << 4);
            while (rd(GRSTCTL) & (1 << 4)) != 0 {}
        }
    }

    /// Initialize AT32F405 internal HS PHY & OTGHS1 peripheral (matched to stock v4.11 0x080172C8 & 0x0801CCB2).
    pub fn init(&mut self) {
        unsafe {
            // 1. Hardware-reset OTGHS1 (CRM_AHBRST1 bit 29) and enable clock (CRM_AHBEN1 bit 29).
            modify(CRM_BASE + 0x10, 0, 1 << 29);
            delay_us(100);
            modify(CRM_BASE + 0x10, 1 << 29, 0);
            modify(CRM_BASE + 0x30, 0, 1 << 29);
            wr(CRM_BASE + 0x78, 0); // Select HEXT 12 MHz internal HS PHY reference

            // 2. Disable global IRQ, power up internal HS transceiver + disable VBUS sensing (NOVBUSSENS | PWRDOWN).
            wr(GAHBCFG, 0);
            wr(GCCFG, 0x0021_0000);

            // 3. Soft-reset DWC2 core (GRSTCTL bit 0) and wait for AHB idle (bit 31).
            while (rd(GRSTCTL) & (1 << 31)) == 0 {}
            wr(GRSTCTL, 1);
            while (rd(GRSTCTL) & 1) != 0 {}
            while (rd(GRSTCTL) & (1 << 31)) == 0 {}

            // 4. Force Device mode AFTER core reset (FDMOD bit 30, clear FHMOD bit 29) and wait 25 ms (DWC2 spec).
            modify(GUSBCFG, 1 << 29, 1 << 30);
            delay_us(25_000);
            wr(PCGCCTL, 0);

            // 5. Device mode: High Speed (DCFG bits [1:0] = 0b00), zero address, clear frame interval.
            wr(DCFG, 0);

            // 6. Configure RX/TX FIFOs FIRST, then flush them so DWC2 FIFO pointers start clean.
            Self::configure_and_flush_fifos();

            // 7. Reset endpoint registers & enable status masks (polling mode: NVIC IRQ & GAHBCFG remain 0).
            for ep in 0..4 {
                wr(diepctl(ep), 0);
                wr(dieptsiz(ep), 0);
                wr(diepint(ep), 0xFFFF);
                wr(doepctl(ep), 0);
                wr(doeptsiz(ep), 0);
                wr(doepint(ep), 0xFFFF);
            }
            wr(DAINTMSK, 0x000F_000F);
            wr(DIEPMSK, 0x0B);
            wr(DOEPMSK, 0x0B);
            wr(GINTSTS, 0xFFFF_FFFF);
            wr(GINTMSK, (1 << 4) | (1 << 12) | (1 << 13) | (1 << 18) | (1 << 19));

            // 8. Clear soft-disconnect -> pull up D+ and chirp at 480 Mbps High-Speed!
            modify(DCTL, 1 << 1, 0);
            self.arm_ep0_out();
        }
    }

    /// Poll OTGHS1 events (bus reset, enumeration done, RxFIFO SETUP/OUT packets).
    pub fn poll(&mut self) {
        unsafe {
            let sts = rd(GINTSTS);

            // USB 2.0 HS Start-of-Frame (GINTSTS bit 3, 125 µs microframe): capture DWT timestamp for SOF phase-lock.
            if (sts & (1 << 3)) != 0 {
                wr(GINTSTS, 1 << 3);
                self.last_sof_cyc = cycles();
                self.sof_pending = true;
            }

            // USB Reset (exact stock 0x0801DC2A sequence: clear RWKUPSIG, re-init+flush FIFOs, addr 0, arm EP0 OUT)
            if (sts & (1 << 12)) != 0 {
                wr(GINTSTS, 1 << 12);
                modify(DCTL, 1 << 0, 0);
                Self::configure_and_flush_fifos();
                for ep in 0..4 {
                    wr(diepint(ep), 0xFFFF);
                    wr(doepint(ep), 0xFFFF);
                }
                wr(DAINTMSK, 0x000F_000F);
                wr(DIEPMSK, 0x0B);
                wr(DOEPMSK, 0x0B);
                modify(DCFG, 0x7F << 4, 0); // address = 0
                self.configured = false;
                self.boot_protocol = false;
                self.setup_pending = false;
                self.pending_ep0_out_leds = false;
                self.sof_pending = false;
                self.arm_ep0_out();
            }

            // Enumeration Done (exact stock 0x0801D9C0: program GUSBCFG.TRDT=9 for HS or 5 for FS, EP0 MPS=64)
            if (sts & (1 << 13)) != 0 {
                wr(GINTSTS, 1 << 13);
                let is_hs = (rd(DSTS) & 0x6) == 0;
                let trdt = if is_hs { 9u32 << 10 } else { 5u32 << 10 };
                modify(GUSBCFG, 0xF << 10, trdt);
                // EP0 MPS = 64 bytes (bits [10:0] = 0); clear DCTL bit 8 (exact stock 0x0801C586).
                modify(diepctl(0), 0x7FF, 0);
                modify(DCTL, 1 << 8, 0);
                self.arm_ep0_out();
            }

            // Drain RxFIFO non-empty (RXFLVL bit 4)
            while (rd(GINTSTS) & (1 << 4)) != 0 {
                let grx = rd(GRXSTSP);
                let ep = (grx & 0xF) as usize;
                let bcnt = ((grx >> 4) & 0x7FF) as usize;
                let pktsts = (grx >> 17) & 0xF;
                match pktsts {
                    6 => {
                        // SETUP data packet (8 bytes)
                        let w0 = rd(ep_fifo(0));
                        let w1 = rd(ep_fifo(0));
                        self.setup_buf[0..4].copy_from_slice(&w0.to_le_bytes());
                        self.setup_buf[4..8].copy_from_slice(&w1.to_le_bytes());
                        self.setup_pending = true;
                    }
                    4 => {
                        // SETUP stage completed -> clear DOEPINT0.STUP and handle SETUP right away
                        wr(doepint(0), (1 << 3) | (1 << 15));
                        if self.setup_pending {
                            self.setup_pending = false;
                            self.handle_setup();
                        }
                        self.arm_ep0_out();
                    }
                    2 => {
                        // OUT data packet received
                        if ep == 2 && bcnt >= REPORT_SIZE {
                            let mut buf = [0u8; REPORT_SIZE];
                            for w in 0..(REPORT_SIZE / 4) {
                                buf[w * 4..w * 4 + 4].copy_from_slice(&rd(ep_fifo(2)).to_le_bytes());
                            }
                            let mut rem = bcnt.saturating_sub(REPORT_SIZE);
                            while rem > 0 {
                                let _ = rd(ep_fifo(2));
                                rem = rem.saturating_sub(4);
                            }
                            self.pending_raw_out = Some(buf);
                        } else if ep == 0 && self.pending_ep0_out_leds && bcnt >= 1 {
                            let w0 = rd(ep_fifo(0));
                            let mut rem = bcnt.saturating_sub(4);
                            while rem > 0 {
                                let _ = rd(ep_fifo(0));
                                rem = rem.saturating_sub(4);
                            }
                            // Report Protocol carries [Report ID 0x01, leds] (2 B); Boot Protocol carries [leds] (1 B).
                            self.host_leds = if !self.boot_protocol && bcnt >= 2 {
                                ((w0 >> 8) & 0xFF) as u8
                            } else {
                                (w0 & 0xFF) as u8
                            };
                            self.pending_ep0_out_leds = false;
                            self.ep0_write(&[]); // status ZLP
                        } else {
                            let words = (bcnt + 3) / 4;
                            for _ in 0..words {
                                let _ = rd(ep_fifo(ep));
                            }
                        }
                    }
                    3 => {
                        // OUT transfer completed -> re-arm EP2 OUT / EP0 OUT
                        if ep == 2 {
                            self.arm_ep2_out();
                        } else if ep == 0 {
                            self.arm_ep0_out();
                        }
                    }
                    _ => {}
                }
            }

            // Fallback: if DOEPINT0.STUP fired after RXFLVL already drained pktsts==6, handle it here too.
            let oep0 = rd(doepint(0));
            if (oep0 & (1 << 3)) != 0 {
                wr(doepint(0), (1 << 3) | (1 << 15));
                if self.setup_pending {
                    self.setup_pending = false;
                    self.handle_setup();
                }
                self.arm_ep0_out();
            }

            // Clear remaining IN/OUT endpoint interrupt flags directly.
            for ep in 0..4 {
                let iep = rd(diepint(ep));
                if iep != 0 {
                    wr(diepint(ep), iep);
                }
                let oep = rd(doepint(ep));
                if oep != 0 {
                    wr(doepint(ep), oep);
                }
            }
        }
    }

    pub fn take_raw_hid_out(&mut self) -> Option<[u8; REPORT_SIZE]> {
        self.pending_raw_out.take()
    }

    pub fn send_raw_hid_in(&mut self, pkt: &[u8; REPORT_SIZE]) -> bool {
        if !self.configured {
            return false;
        }
        self.ep_in_write(2, pkt)
    }

    pub fn send_keyboard_if_changed(&mut self, state: &HidKeyboardState, nkro: bool) {
        if !self.configured {
            return;
        }
        if state.mods != self.last_kbd.mods
            || state.nkro != self.last_kbd.nkro
            || state.boot_keys != self.last_kbd.boot_keys
            || nkro != self.last_nkro
        {
            if self.boot_protocol {
                let mut pkt = [0u8; 8];
                pkt[0] = state.mods;
                pkt[2..8].copy_from_slice(&state.boot_keys);
                if self.ep_in_write(1, &pkt) {
                    self.last_kbd.mods = state.mods;
                    self.last_kbd.nkro = state.nkro;
                    self.last_kbd.boot_keys = state.boot_keys;
                    self.last_nkro = nkro;
                }
            } else {
                // Report Protocol always uses numbered Report ID 1 (KBD_RDESC has no unnumbered reports).
                // When NKRO is disabled, cap active keys to boot_keys (6KRO) within Report ID 1's bitmap.
                let mut pkt = [0u8; 17];
                pkt[0] = 1;
                pkt[1] = state.mods;
                if nkro {
                    pkt[2..17].copy_from_slice(&state.nkro);
                } else {
                    for &usage in &state.boot_keys {
                        if usage != 0 {
                            let idx = (usage >> 3) as usize;
                            if idx < NKRO_BYTES {
                                pkt[2 + idx] |= 1u8 << (usage & 7);
                            }
                        }
                    }
                }
                if self.ep_in_write(1, &pkt) {
                    self.last_kbd.mods = state.mods;
                    self.last_kbd.nkro = state.nkro;
                    self.last_kbd.boot_keys = state.boot_keys;
                    self.last_nkro = nkro;
                }
            }
        }
        if state.consumer != self.last_kbd.consumer {
            let pkt = [2u8, (state.consumer & 0xFF) as u8, (state.consumer >> 8) as u8];
            if self.ep_in_write(1, &pkt) {
                self.last_kbd.consumer = state.consumer;
            }
        }
    }

    pub fn send_gamepad_if_changed(&mut self, gp: &GamepadReport) {
        if !self.configured || *gp == self.last_gp {
            return;
        }
        let mut pkt = [0u8; 10];
        for i in 0..6 {
            pkt[i] = gp.axes[i] as u8;
        }
        pkt[6..10].copy_from_slice(&gp.buttons.to_le_bytes());
        if self.ep_in_write(3, &pkt) {
            self.last_gp = *gp;
        }
    }

    fn handle_setup(&mut self) {
        let bm = self.setup_buf[0];
        let b_req = self.setup_buf[1];
        let w_val = u16::from_le_bytes([self.setup_buf[2], self.setup_buf[3]]);
        let w_idx = u16::from_le_bytes([self.setup_buf[4], self.setup_buf[5]]);
        let w_len = u16::from_le_bytes([self.setup_buf[6], self.setup_buf[7]]) as usize;

        match (bm & 0x60, b_req) {
            // Standard requests
            (0x00, 0x05) => {
                // SET_ADDRESS
                unsafe { modify(DCFG, 0x7F << 4, ((w_val & 0x7F) as u32) << 4) };
                self.ep0_write(&[]);
            }
            (0x00, 0x06) => {
                // GET_DESCRIPTOR
                let desc_type = (w_val >> 8) as u8;
                let desc_idx = (w_val & 0xFF) as u8;
                match desc_type {
                    0x01 => self.ep0_write_capped(&DEVICE_DESC, w_len),
                    0x02 => self.ep0_write_capped(&CONFIG_DESC, w_len),
                    0x03 => self.send_string_desc(desc_idx, w_len),
                    0x22 => match w_idx {
                        0 => self.ep0_write_capped(&KBD_RDESC[..KBD_RDESC_LEN], w_len),
                        1 => self.ep0_write_capped(&RAW_RDESC, w_len),
                        2 => self.ep0_write_capped(&GAMEPAD_RDESC_FULL, w_len),
                        _ => self.ep0_stall(),
                    },
                    _ => self.ep0_stall(),
                }
            }
            (0x00, 0x09) => {
                // SET_CONFIGURATION
                self.configured = (w_val & 0xFF) != 0;
                if self.configured {
                    self.activate_endpoints();
                }
                self.ep0_write(&[]);
            }
            (0x00, 0x00) => {
                // GET_STATUS
                self.ep0_write(&[0, 0]);
            }
            // HID Class requests (SET_IDLE=0x0A, SET_PROTOCOL=0x0B, SET_REPORT=0x09)
            (0x20, 0x0A) => self.ep0_write(&[]),
            (0x20, 0x0B) => {
                if w_idx == 0 {
                    self.boot_protocol = w_val == 0;
                }
                self.ep0_write(&[]);
            }
            (0x20, 0x09) => {
                // Host sending Caps/Num Lock LED status on IF0
                if w_idx == 0 && w_len > 0 {
                    self.pending_ep0_out_leds = true;
                } else {
                    self.ep0_write(&[]);
                }
            }
            _ => self.ep0_stall(),
        }
    }

    fn send_string_desc(&mut self, idx: u8, max_len: usize) {
        let mut buf = [0u8; 64];
        if idx == 0 {
            buf[0..4].copy_from_slice(&[4, 3, 0x09, 0x04]); // en-US
            self.ep0_write_capped(&buf[..4], max_len);
            return;
        }
        let s: &[u8] = match idx {
            1 => b"Keydous",
            2 => b"NJ98-CP V4S (Rust 8kHz)",
            _ => b"NJ98-AT32F405-RUST",
        };
        let len = (2 + s.len() * 2).min(64);
        buf[0] = len as u8;
        buf[1] = 3;
        for (i, &ch) in s.iter().enumerate() {
            if 2 + i * 2 + 1 < len {
                buf[2 + i * 2] = ch;
                buf[2 + i * 2 + 1] = 0;
            }
        }
        self.ep0_write_capped(&buf[..len], max_len);
    }

    fn activate_endpoints(&mut self) {
        unsafe {
            // EP1 IN: Interrupt (type=3 << 18), MPS=32, TxFIFO=1 (1 << 22), USBAEP(15), SD0PID(28)
            wr(diepctl(1), 32 | (1 << 15) | (3 << 18) | (1 << 22) | (1 << 28));
            // EP2 IN: Interrupt, MPS=32, TxFIFO=2
            wr(diepctl(2), 32 | (1 << 15) | (3 << 18) | (2 << 22) | (1 << 28));
            // EP3 IN: Interrupt, MPS=16, TxFIFO=3
            wr(diepctl(3), 16 | (1 << 15) | (3 << 18) | (3 << 22) | (1 << 28));
            // EP2 OUT: Interrupt, MPS=32, USBAEP(15), SD0PID(28)
            wr(doepctl(2), 32 | (1 << 15) | (3 << 18) | (1 << 28));
            self.arm_ep2_out();
        }
    }

    fn arm_ep0_out(&self) {
        unsafe {
            // Match stock 0x0801C5A0: do not clobber an already-enabled EP0 OUT; program STUPCNT=3, PKTCNT=1, XFRSIZ=64.
            if (rd(doepctl(0)) & (1 << 31)) != 0 {
                return;
            }
            wr(doeptsiz(0), (3 << 29) | (1 << 19) | 64);
            modify(doepctl(0), 1 << 21, (1 << 31) | (1 << 26)); // clear STALL, set EPENA | CNAK
        }
    }

    fn arm_ep2_out(&self) {
        unsafe {
            wr(doeptsiz(2), (1 << 19) | REPORT_SIZE as u32);
            modify(doepctl(2), 0, (1 << 31) | (1 << 26));
        }
    }

    fn ep0_stall(&self) {
        unsafe {
            modify(diepctl(0), 0, 1 << 21);
            modify(doepctl(0), 0, 1 << 21);
        }
    }

    fn ep0_write_capped(&self, data: &[u8], max_len: usize) {
        let len = data.len().min(max_len);
        let mut off = 0;
        while off < len {
            let chunk = (len - off).min(64);
            self.ep0_write(&data[off..off + chunk]);
            off += chunk;
            // Wait for packet complete (XFRC or EPENA clear) before loading next 64B chunk (~30 ms guard).
            let mut guard = 2_000_000u32;
            while unsafe { (rd(diepctl(0)) & (1 << 31)) != 0 && (rd(diepint(0)) & 1) == 0 } && guard > 0 {
                guard -= 1;
            }
            unsafe { wr(diepint(0), 0xFF) };
        }
        // Send trailing ZLP when transfer is empty or an exact 64B multiple shorter than wLength.
        if len == 0 || ((len & 63) == 0 && len < max_len) {
            self.ep0_write(&[]);
        }
    }

    fn ep0_write(&self, chunk: &[u8]) {
        let len = chunk.len();
        let words = (len + 3) / 4;
        unsafe {
            wr(diepint(0), 0xFF);
            wr(dieptsiz(0), (1 << 19) | (len as u32));
            modify(diepctl(0), 1 << 21, (1 << 31) | (1 << 26)); // clear STALL, set EPENA | CNAK
            if words > 0 {
                let mut guard = 200_000u32;
                while ((rd(dtxfsts(0)) & 0xFFFF) as usize) < words && guard > 0 {
                    guard -= 1;
                }
                let mut i = 0;
                while i < len {
                    let mut b = [0u8; 4];
                    for j in 0..4 {
                        if i + j < len {
                            b[j] = chunk[i + j];
                        }
                    }
                    wr(ep_fifo(0), u32::from_le_bytes(b));
                    i += 4;
                }
            }
        }
    }

    fn ep_in_write(&self, ep: usize, data: &[u8]) -> bool {
        let words = (data.len() + 3) / 4;
        unsafe {
            if (rd(diepctl(ep)) & (1 << 31)) != 0 {
                return false; // Endpoint busy
            }
            if (rd(dtxfsts(ep)) as usize) < words {
                return false;
            }
            wr(dieptsiz(ep), (1 << 19) | (data.len() as u32));
            modify(diepctl(ep), 0, (1 << 31) | (1 << 26));
            let mut i = 0;
            while i < data.len() {
                let mut b = [0u8; 4];
                for j in 0..4 {
                    if i + j < data.len() {
                        b[j] = data[i + j];
                    }
                }
                wr(ep_fifo(ep), u32::from_le_bytes(b));
                i += 4;
            }
        }
        true
    }
}
