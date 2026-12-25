#!/usr/bin/env python3
"""
Restore user keymap (Base + Fn diffs) and Hall-effect Profile 0 settings (Continuous RT,
actuation, RT press/release, report rate) from a Keydous NJ98-CP V4S 256 KiB stock backup
directly to a live NJ98-CP V4S running the Rust 8 kHz firmware (3151:5031).
"""

from __future__ import annotations

import argparse
import json
import os
import select
import sys
from collections import Counter
from pathlib import Path

VENDOR_ID = "3151"
RUST_PID = "5031"
REPORT_SIZE = 32


def find_rust_raw_hid() -> Path:
    for entry in sorted(Path("/sys/class/hidraw").iterdir()):
        uevent = entry / "device" / "uevent"
        if not uevent.exists():
            continue
        txt = uevent.read_text(errors="ignore")
        if VENDOR_ID in txt and RUST_PID in txt and "input1" in txt:
            return Path("/dev") / entry.name
    raise RuntimeError("NJ98-CP V4S Rust Raw HID (3151:5031 input1) not found")


def extract_stock_settings(dump_path: Path, factory_keymap_path: Path) -> dict:
    fw = dump_path.read_bytes()
    if len(fw) != 262144:
        raise ValueError(f"Expected 262144-byte backup dump, got {len(fw)}")

    factory = json.loads(factory_keymap_path.read_text())
    f_base = bytes.fromhex(factory["base"]) if isinstance(factory["base"], str) else bytes(factory["base"])
    f_fn = bytes.fromhex(factory["fn"]) if isinstance(factory["fn"], str) else bytes(factory["fn"])
    u_base = fw[0x28800 : 0x28800 + 512]
    u_fn = fw[0x2A800 : 0x2A800 + 512]

    keymap_edits: list[tuple[int, int, int, int]] = []  # (layer, row, col, qmk_kc)
    for layer, f_buf, u_buf in [(0, f_base, u_base), (1, f_fn, u_fn)]:
        for slot in range(128):
            a = f_buf[slot * 4 : (slot + 1) * 4]
            b = u_buf[slot * 4 : (slot + 1) * 4]
            if a != b and b[0] == 0x00 and b[2] != 0:
                col, row = divmod(slot, 6)
                if row < 6 and col < 21:
                    keymap_edits.append((layer, row, col, b[2]))

    # Profile 0 switch table @ 0x08033800 (v4.11 unit = 0.01 mm)
    p0 = fw[0x33800 : 0x34000]
    modes = [b for b in p0[0x000:0x080] if b != 0 and b != 0xFF]
    acts = [b for b in p0[0x080:0x100] if b != 0 and b != 0xFF and b < 150]
    rt_ps = [b for b in p0[0x280:0x300] if b != 0 and b != 0xFF]
    rt_rs = [b for b in p0[0x380:0x400] if b != 0 and b != 0xFF]

    rt_enabled = bool(modes and (Counter(modes).most_common(1)[0][0] & 0x80))
    act_mm = (Counter(acts).most_common(1)[0][0] * 0.01) if acts else 0.40
    rtp_mm = (Counter(rt_ps).most_common(1)[0][0] * 0.01) if rt_ps else 0.35
    rtr_mm = (Counter(rt_rs).most_common(1)[0][0] * 0.01) if rt_rs else rtp_mm

    # Exact 0.01 mm hundredths (1..395) + legacy 0.1 mm tenths (1..39) fallback
    act_001 = max(1, min(395, round(act_mm * 100)))
    rtp_001 = max(1, min(395, round(rtp_mm * 100)))
    rtr_001 = max(1, min(395, round(rtr_mm * 100)))
    act_tenths = max(1, min(39, round(act_mm * 10)))
    rtp_tenths = max(1, min(39, round(rtp_mm * 10)))
    rtr_tenths = max(1, min(39, round(rtr_mm * 10)))

    return {
        "keymap_edits": keymap_edits,
        "continuous_rt": rt_enabled,
        "act_mm_stock": act_mm,
        "rtp_mm_stock": rtp_mm,
        "rtr_mm_stock": rtr_mm,
        "act_001": act_001,
        "rtp_001": rtp_001,
        "rtr_001": rtr_001,
        "act_tenths": act_tenths,
        "rtp_tenths": rtp_tenths,
        "rtr_tenths": rtr_tenths,
    }


def apply_to_live_board(settings: dict) -> None:
    dev_path = find_rust_raw_hid()
    fd = os.open(str(dev_path), os.O_RDWR | os.O_NONBLOCK)

    def xfer(payload: list[int]) -> bytes:
        buf = bytes([0x00]) + bytes(payload) + bytes(REPORT_SIZE - len(payload))
        os.write(fd, buf)
        r, _, _ = select.select([fd], [], [], 1.0)
        if not r:
            raise TimeoutError(f"HID timeout on cmd {payload[0]:#04x}")
        return os.read(fd, 64)

    try:
        # 1. Keymap overrides (VIA 0x05 DYNAMIC_KEYMAP_SET_KEYCODE)
        for layer, row, col, kc in settings["keymap_edits"]:
            rep = xfer([0x05, layer, row, col, (kc >> 8) & 0xFF, kc & 0xFF])
            if rep[0] != 0x05:
                raise RuntimeError(f"SET_KEYCODE failed at L{layer} r{row}c{col}")

        # 2. Profile 0 global travel & Continuous RT: use exact 0.01 mm (0xA9 0x50) when supported
        # BasicMode: 1=Static, 2=RapidTrigger, 3=RapidContinuous
        mode = 3 if settings["continuous_rt"] else 1
        ver = xfer([0xA9, 0x01])
        has_hr = ver[0] == 0xA9 and (ver[3] & 0x04) != 0
        if has_hr:
            act_hr, rtp_hr, rtr_hr = settings["act_001"], settings["rtp_001"], settings["rtr_001"]
            rep = xfer([
                0xA9, 0x50,
                0,  # profile 0
                mode,
                act_hr & 0xFF, act_hr >> 8,
                rtp_hr & 0xFF, rtp_hr >> 8,
                rtr_hr & 0xFF, rtr_hr >> 8,
                1,  # is_global = true
            ])
            if rep[2] != 0:
                raise RuntimeError(f"SET_TRAVEL_HR failed: status={rep[2]}")
        else:
            rep = xfer([
                0xA9, 0x14,
                0,  # profile 0
                mode,
                settings["act_tenths"],
                settings["rtp_tenths"],
                settings["rtr_tenths"],
                1,  # is_global = true
            ])
            if rep[2] != 0:
                raise RuntimeError(f"SET_TRAVEL failed: status={rep[2]}")

        # 3. Ensure 8000 Hz report rate (0xA7 0x0E 0x00) + NKRO on (0xA7 0x13 0x01)
        rep = xfer([0xA7, 0x0E, 0x00])
        if rep[0] != 0xA7 or rep[1] != 0x0E or rep[2] != 0:
            raise RuntimeError(f"REPORT_RATE_SET failed: reply={rep[:4].hex(' ')}")
        rep = xfer([0xA7, 0x13, 0x01])
        if rep[0] != 0xA7 or rep[1] != 0x13 or rep[2] != 0:
            raise RuntimeError(f"NKRO_SET failed: reply={rep[:4].hex(' ')}")

        # 4. Save profile + keymap + settings to NVM (0xA9 0x1F SAVE_PROFILE)
        rep = xfer([0xA9, 0x1F, 0])
        if rep[2] != 0:
            raise RuntimeError(f"SAVE_PROFILE failed: status={rep[2]}")

        # 5. Read back to verify live state
        for layer, row, col, kc in settings["keymap_edits"]:
            got = xfer([0x04, layer, row, col])
            got_kc = (got[4] << 8) | got[5]
            assert got_kc == kc, f"verify mismatch L{layer} r{row}c{col}: {got_kc:#x} != {kc:#x}"
        got_rate = xfer([0xA7, 0x0D])
        assert got_rate[0] == 0xA7 and got_rate[2] == 0 and got_rate[3] == 0, (
            f"verify report rate failed: {got_rate[:5].hex(' ')}"
        )
        got_nkro = xfer([0xA7, 0x12])
        assert got_nkro[0] == 0xA7 and got_nkro[2] == 0 and (got_nkro[3] & 1) == 1, (
            f"verify NKRO failed: {got_nkro[:4].hex(' ')}"
        )
        if has_hr:
            got_hr = xfer([0xA9, 0x51, 0, 1, 0, 0])
            got_act = got_hr[4] | (got_hr[5] << 8)
            got_rtp = got_hr[6] | (got_hr[7] << 8)
            got_rtr = got_hr[8] | (got_hr[9] << 8)
            assert (
                got_hr[0] == 0xA9
                and got_hr[2] == 0
                and got_hr[3] == mode
                and (got_act, got_rtp, got_rtr) == (settings["act_001"], settings["rtp_001"], settings["rtr_001"])
            ), f"verify GET_TRAVEL_HR mismatch: {got_hr[:10].hex(' ')}"

        print(f"Restored & verified on {dev_path}:")
        print(f"  Keymap overrides: {len(settings['keymap_edits'])} keys applied")
        for layer, row, col, kc in settings["keymap_edits"]:
            print(f"    L{layer} (r{row}, c{col}) -> 0x{kc:04x}")
        if has_hr:
            print(
                f"  Profile 0 (0.01 mm HR): ContinuousRT={settings['continuous_rt']}, "
                f"actuation={settings['act_001']/100:.2f}mm, "
                f"RT={settings['rtp_001']/100:.2f}/{settings['rtr_001']/100:.2f}mm (exact stock match!), 8000 Hz"
            )
        else:
            print(
                f"  Profile 0: ContinuousRT={settings['continuous_rt']}, "
                f"actuation={settings['act_tenths']/10:.1f}mm (stock {settings['act_mm_stock']:.2f}mm), "
                f"RT={settings['rtp_tenths']/10:.1f}/{settings['rtr_tenths']/10:.1f}mm "
                f"(stock {settings['rtp_mm_stock']:.2f}/{settings['rtr_mm_stock']:.2f}mm), 8000 Hz"
            )
    finally:
        os.close(fd)


def main() -> int:
    repo_root = Path(__file__).resolve().parents[2]
    env_backup = os.environ.get("NJ98_STOCK_BACKUP")
    ap = argparse.ArgumentParser(description="Restore NJ98-CP V4S settings from a 256 KiB stock backup")
    ap.add_argument(
        "backup",
        type=Path,
        nargs="?" if env_backup else None,
        default=Path(env_backup) if env_backup else None,
        help="Path to 256 KiB NJ98-CP V4S stock backup dump (or set $NJ98_STOCK_BACKUP)",
    )
    args = ap.parse_args()
    factory_json = repo_root / "src/lib/device/definitions/royuan/keydous_nj98cp_v4s_factory_keymap.json"
    settings = extract_stock_settings(args.backup, factory_json)
    apply_to_live_board(settings)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
