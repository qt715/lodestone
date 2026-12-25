#!/usr/bin/env python3
"""
Closed-case USB HID vendor IAP flasher for Keydous NJ98-CP V4S (AT32F405).

Uses the board's existing vendor IAP bootloader (0x08000000..0x08004FFF, USB HID 3151:502a)
so you can flash nj98-rust.bin (or restore stock app slot from a 256 KiB backup) without
opening the keyboard case.

Protocol verified directly from NJ98-CP V4S v4.11 flash dump:
  1. Stock app (3151:5030, usage 0xFFFF:0x0002, 64B Feature Report ID 0):
       [0x7F, 0x55, 0xAA, 0x55, 0xAA, 0x00, 0x00, 0x82, 0...]
     -> erases stock settings (0x08028000, 0x08033800..0x08037000; factory Hall cal at
        0x08032000 is preserved), writes 0x55AA55AA to 0x08004800, resets into IAP.
  2. Vendor IAP bootloader (3151:502a, usage 0xFF01:0x0001, 64B Feature Report ID 0):
     On entry, IAP erases exactly 70 pages (140 KiB = 0x08005000..0x08027FFF).
       - Ping:   SET [0xBA, 0xFF, ...]               -> GET [0xAB, 0xFF, 0, 0, 0, 0, ...]
       - Start:  SET [0xBA, 0xC0, pkts_lo, pkts_hi, len_lo, len_mid, len_hi, ...]
                                                     -> GET [0xAB, 0xC0, pkts_lo, pkts_hi, ...]
       - Data:   SET <64-byte raw chunk> × num_pkts  (IAP writes & readback-verifies every 64 B)
       - Commit: SET [0xBA, 0xC2, pkts_lo, pkts_hi, sum_lo, sum_mid, sum_hi, ...]
                                                     -> GET [0xAB, 0xC2, pkts_lo, pkts_hi,
                                                             0x55(ok)|0xAA(fail), sum24_le...]
     On 0x55 ACK, IAP erases 0x08004800 and resets into 0x08005200 (app).
     On 0xAA NACK, IAP resets back into 3151:502a IAP mode for immediate retry.

Zero external Python dependencies (uses Linux /dev/hidraw* HIDIOCSFEATURE/HIDIOCGFEATURE ioctls).
"""

from __future__ import annotations

import argparse
import fcntl
import os
import subprocess
import sys
import time
from pathlib import Path
from typing import Protocol

# ---- Hardware / Protocol Constants ----
VENDOR_ID = 0x3151
STOCK_PID = 0x5030
IAP_PID = 0x502A

STOCK_USAGE = (0xFFFF, 0x0002)
IAP_USAGE = (0xFF01, 0x0001)

REPORT_SIZE = 64
APP_BASE = 0x08005000
APP_MAX_BYTES = 0x23000  # 70 × 2 KiB pages = 143,360 B (0x08005000..0x08027FFF)
APP_MAGIC = b"AT32F405 8KMKB"
FULL_FLASH_SIZE = 262144

# Linux hidraw ioctl numbers (identical across x86_64/arm64/riscv64 Linux ABIs)
_IOC_WRITE = 1
_IOC_READ = 2


def _ioc(direction: int, ioc_type: int, nr: int, size: int) -> int:
    return (direction << 30) | (size << 16) | (ioc_type << 8) | nr


def _hidiocsfeature(length: int) -> int:
    return _ioc(_IOC_WRITE | _IOC_READ, ord("H"), 0x06, length)


def _hidiocgfeature(length: int) -> int:
    return _ioc(_IOC_WRITE | _IOC_READ, ord("H"), 0x07, length)


# ---- Packet Builders & Firmware Preparation ----


def build_stock_enter_iap_packet() -> bytes:
    """64-byte RongYuan Feature Report (0x7F + 55 AA 55 AA + bit7 checksum 0x82)."""
    buf = bytearray(REPORT_SIZE)
    buf[0] = 0x7F
    buf[1:5] = bytes((0x55, 0xAA, 0x55, 0xAA))
    buf[7] = (0xFF - (sum(buf[0:7]) & 0xFF)) & 0xFF
    return bytes(buf)


def prepare_app_image(raw: bytes) -> tuple[bytes, int, int]:
    """Validate header & size, pad with 0xFF to 64-byte boundary, return (padded, num_pkts, sum24)."""
    if len(raw) < 512:
        raise ValueError(f"image too small ({len(raw)} bytes; expected >= 512)")
    if raw[: len(APP_MAGIC)] != APP_MAGIC:
        raise ValueError(
            f"missing {APP_MAGIC!r} header at offset 0 (found {raw[:16]!r}); refusing to flash"
        )
    if len(raw) > APP_MAX_BYTES:
        raise ValueError(
            f"image size {len(raw)} bytes exceeds 140 KiB app slot ({APP_MAX_BYTES} bytes)"
        )
    rem = len(raw) % REPORT_SIZE
    padded = raw if rem == 0 else raw + (b"\xff" * (REPORT_SIZE - rem))
    if len(padded) > APP_MAX_BYTES:
        raise ValueError(f"padded image size {len(padded)} exceeds app slot ({APP_MAX_BYTES})")
    num_pkts = len(padded) // REPORT_SIZE
    checksum24 = sum(padded) & 0xFFFFFF
    return padded, num_pkts, checksum24


def build_iap_ping() -> bytes:
    buf = bytearray(REPORT_SIZE)
    buf[0] = 0xBA
    buf[1] = 0xFF
    return bytes(buf)


def build_iap_start(num_pkts: int, total_len: int) -> bytes:
    buf = bytearray(REPORT_SIZE)
    buf[0] = 0xBA
    buf[1] = 0xC0
    buf[2] = num_pkts & 0xFF
    buf[3] = (num_pkts >> 8) & 0xFF
    buf[4] = total_len & 0xFF
    buf[5] = (total_len >> 8) & 0xFF
    buf[6] = (total_len >> 16) & 0xFF
    return bytes(buf)


def build_iap_finish(num_pkts: int, checksum24: int) -> bytes:
    buf = bytearray(REPORT_SIZE)
    buf[0] = 0xBA
    buf[1] = 0xC2
    buf[2] = num_pkts & 0xFF
    buf[3] = (num_pkts >> 8) & 0xFF
    buf[4] = checksum24 & 0xFF
    buf[5] = (checksum24 >> 8) & 0xFF
    buf[6] = (checksum24 >> 16) & 0xFF
    return bytes(buf)


# ---- Linux hidraw Transport ----


class FeatureDevice(Protocol):
    def set_feature(self, data: bytes) -> None: ...
    def get_feature(self) -> bytes: ...
    def close(self) -> None: ...


def parse_top_usage(rdesc: bytes) -> tuple[int, int] | None:
    """Extract first (usage_page, usage) pair from a HID report descriptor."""
    i = 0
    usage_page: int | None = None
    usage: int | None = None
    n = len(rdesc)
    while i < n:
        b0 = rdesc[i]
        i += 1
        if b0 == 0xFE:  # Long item
            if i >= n:
                break
            i += 2 + rdesc[i]
            continue
        size_code = b0 & 0x03
        size = 4 if size_code == 3 else size_code
        item_type = (b0 >> 2) & 0x03
        tag = (b0 >> 4) & 0x0F
        if i + size > n:
            break
        val = int.from_bytes(rdesc[i : i + size], "little")
        i += size
        if item_type == 1 and tag == 0 and usage_page is None:  # Global: Usage Page
            usage_page = val
        elif item_type == 2 and tag == 0 and usage is None:  # Local: Usage
            usage = val
        if usage_page is not None and usage is not None:
            return (usage_page, usage)
    return None


def find_hidraw(vid: int, pid: int, target_usage: tuple[int, int] | None = None) -> Path | None:
    """Locate /dev/hidrawN matching VID:PID and optional top-level (usage_page, usage)."""
    sys_hidraw = Path("/sys/class/hidraw")
    if not sys_hidraw.exists():
        return None
    fallback: Path | None = None
    for entry in sorted(sys_hidraw.iterdir()):
        uevent = entry / "device" / "uevent"
        if not uevent.exists():
            continue
        hid_id = ""
        for line in uevent.read_text(errors="ignore").splitlines():
            if line.startswith("HID_ID="):
                hid_id = line.split("=", 1)[1].strip()
                break
        parts = hid_id.split(":")
        if len(parts) != 3:
            continue
        try:
            dev_vid = int(parts[1], 16)
            dev_pid = int(parts[2], 16)
        except ValueError:
            continue
        if dev_vid != vid or dev_pid != pid:
            continue
        dev_path = Path("/dev") / entry.name
        if target_usage is None:
            return dev_path
        rdesc_path = entry / "device" / "report_descriptor"
        if rdesc_path.exists():
            usage = parse_top_usage(rdesc_path.read_bytes())
            if usage == target_usage:
                return dev_path
        if fallback is None:
            fallback = dev_path
    return fallback if target_usage is None else None


class LinuxHidrawDevice:
    def __init__(self, path: Path) -> None:
        self.path = path
        try:
            self.fd = os.open(str(path), os.O_RDWR)
        except PermissionError as exc:
            raise PermissionError(
                f"Cannot open {path} (VID {VENDOR_ID:04x}). Install packaging/linux/70-lodestone.rules "
                "or run with sufficient permissions."
            ) from exc

    def set_feature(self, data: bytes) -> None:
        if len(data) != REPORT_SIZE:
            raise ValueError(f"expected {REPORT_SIZE}-byte feature report, got {len(data)}")
        # Linux hidraw expects leading report ID byte (0x00 for unnumbered reports).
        buf = bytearray(REPORT_SIZE + 1)
        buf[0] = 0x00
        buf[1:] = data
        fcntl.ioctl(self.fd, _hidiocsfeature(len(buf)), buf, True)

    def get_feature(self) -> bytes:
        buf = bytearray(REPORT_SIZE + 1)
        buf[0] = 0x00
        fcntl.ioctl(self.fd, _hidiocgfeature(len(buf)), buf, True)
        return bytes(buf[1:])

    def close(self) -> None:
        if self.fd >= 0:
            os.close(self.fd)
            self.fd = -1


# ---- Core IAP Flash State Machine ----


def enter_iap_from_stock(dev: FeatureDevice) -> None:
    """Trigger stock v4.11 firmware (3151:5030) to reboot into vendor IAP (3151:502a)."""
    pkt = build_stock_enter_iap_packet()
    try:
        dev.set_feature(pkt)
    except OSError:
        # Stock firmware immediately resets via NVIC_SystemReset() after writing 0x55AA55AA,
        # so the USB control transfer may report EPIPE/ENODEV right as the MCU reboots.
        pass


def flash_over_iap(
    dev: FeatureDevice,
    raw_image: bytes,
    chunk_delay_s: float = 0.003,
    cmd_delay_s: float = 0.015,
    progress_cb=None,
) -> dict[str, int]:
    """Execute the verified 4-step vendor IAP HID flash sequence on an open 3151:502a device."""
    padded, num_pkts, checksum24 = prepare_app_image(raw_image)

    # 1. Probe / ping (0xBA 0xFF -> 0xAB 0xFF)
    dev.set_feature(build_iap_ping())
    time.sleep(cmd_delay_s)
    pong = dev.get_feature()
    if pong[0] != 0xAB or pong[1] != 0xFF:
        raise RuntimeError(
            f"IAP ping failed: expected [0xAB, 0xFF], got [{pong[0]:#04x}, {pong[1]:#04x}]"
        )

    # 2. Start download (0xBA 0xC0 -> 0xAB 0xC0)
    dev.set_feature(build_iap_start(num_pkts, len(padded)))
    time.sleep(cmd_delay_s)
    ack = dev.get_feature()
    ack_pkts = ack[2] | (ack[3] << 8)
    if ack[0] != 0xAB or ack[1] != 0xC0 or ack_pkts != num_pkts:
        raise RuntimeError(
            f"IAP start ACK mismatch: got [{ack[0]:#04x}, {ack[1]:#04x}], pkts={ack_pkts} (want {num_pkts})"
        )

    # 3. Stream raw 64-byte chunks; IAP flashes & readback-verifies every 64-byte chunk inline.
    for idx in range(num_pkts):
        chunk = padded[idx * REPORT_SIZE : (idx + 1) * REPORT_SIZE]
        dev.set_feature(chunk)
        if chunk_delay_s > 0:
            time.sleep(chunk_delay_s)
        if progress_cb is not None and (idx + 1 == num_pkts or (idx + 1) % 64 == 0):
            progress_cb(idx + 1, num_pkts)

    # Brief settle before commit command
    time.sleep(cmd_delay_s)

    # 4. Commit & verify 24-bit checksum + inline flash readback error count (0xBA 0xC2)
    dev.set_feature(build_iap_finish(num_pkts, checksum24))
    time.sleep(cmd_delay_s)
    fin = dev.get_feature()
    fin_pkts = fin[2] | (fin[3] << 8)
    status = fin[4]
    dev_sum24 = fin[5] | (fin[6] << 8) | (fin[7] << 16)
    if fin[0] != 0xAB or fin[1] != 0xC2 or fin_pkts != num_pkts:
        raise RuntimeError(
            f"IAP commit reply malformed: [{fin[0]:#04x}, {fin[1]:#04x}], pkts={fin_pkts}"
        )
    if status != 0x55:
        raise RuntimeError(
            f"IAP verification FAILED (status={status:#04x}, host_sum24={checksum24:#08x}, "
            f"device_sum24={dev_sum24:#08x}); board is resetting back into 3151:502a IAP for retry"
        )
    return {
        "raw_bytes": len(raw_image),
        "padded_bytes": len(padded),
        "packets": num_pkts,
        "checksum24": checksum24,
        "device_checksum24": dev_sum24,
    }


# ---- Bit-Accurate In-Memory Emulator for --self-test ----


class MockVendorIapBootloader:
    """Faithful model of NJ98-CP V4S stock 0x7F trigger + 0x08000000..0x08004FFF IAP state machine."""

    def __init__(self, inject_flash_mismatch: bool = False, corrupt_rx_byte: bool = False) -> None:
        self.mode = "stock"  # "stock" -> "iap" -> "app"
        self.iap_flag = 0xFFFFFFFF
        self.flash = bytearray(b"\xff" * APP_MAX_BYTES)
        self.in_data_phase = False
        self.total_pkts = 0
        self.expected_len = 0
        self.rx_pkts = 0
        self.running_sum = 0
        self.mismatch_count = 0
        self.write_off = 0
        self.tx_buf = bytearray(REPORT_SIZE)
        self.finish_pending = False
        self.verify_ok = False
        self.inject_flash_mismatch = inject_flash_mismatch
        self.corrupt_rx_byte = corrupt_rx_byte

    def set_feature(self, data: bytes) -> None:
        assert len(data) == REPORT_SIZE
        if self.mode == "stock":
            # Verify bit7 checksum and 0x7F 55 AA 55 AA magic (0x08015dee + 0x08016608)
            chk = (sum(data[0:7]) + data[7]) & 0xFF
            if chk != 0xFF:
                raise RuntimeError(f"stock checksum invalid: sum={chk:#x}")
            if data[0] == 0x7F and data[1:5] == bytes((0x55, 0xAA, 0x55, 0xAA)):
                self.iap_flag = 0x55AA55AA
                self.mode = "iap"
                # 0x08000420: IAP erases all 70 pages (140 KiB) on entry
                self.flash[:] = b"\xff" * APP_MAX_BYTES
                return
            raise RuntimeError(f"unexpected stock opcode {data[0]:#04x}")

        if self.mode != "iap":
            raise RuntimeError(f"device not in IAP mode (mode={self.mode})")

        if self.in_data_phase:
            # 0x080006d0: sum bytes, write 64 B to flash, readback-compare every byte
            chunk = bytearray(data)
            if self.corrupt_rx_byte and self.rx_pkts == 0:
                chunk[16] ^= 0x01
            self.running_sum = (self.running_sum + sum(chunk)) & 0xFFFFFFFF
            end = self.write_off + REPORT_SIZE
            if end > APP_MAX_BYTES:
                self.mismatch_count += 1
            else:
                self.flash[self.write_off : end] = chunk
                if self.inject_flash_mismatch and self.rx_pkts == 2:
                    self.mismatch_count += 1
            self.write_off = end
            self.rx_pkts += 1
            if self.rx_pkts == self.total_pkts:
                self.in_data_phase = False
            return

        # Command phase (0x0800048c)
        cmd = data[0] | (data[1] << 8)
        if cmd == 0xFFBA:
            self.tx_buf[0:6] = bytes((0xAB, 0xFF, 0, 0, 0, 0))
        elif cmd == 0xC0BA:
            self.total_pkts = data[2] | (data[3] << 8)
            self.expected_len = data[4] | (data[5] << 8) | (data[6] << 16)
            self.rx_pkts = 0
            self.running_sum = 0
            self.write_off = 0
            self.in_data_phase = True
            self.finish_pending = False
            self.tx_buf[0:4] = bytes((0xAB, 0xC0, data[2], data[3]))
        elif cmd == 0xC2BA:
            host_sum24 = data[4] | (data[5] << 8) | (data[6] << 16)
            dev_sum24 = self.running_sum & 0xFFFFFF
            self.tx_buf[0:4] = bytes((0xAB, 0xC2, data[2], data[3]))
            self.tx_buf[5] = dev_sum24 & 0xFF
            self.tx_buf[6] = (dev_sum24 >> 8) & 0xFF
            self.tx_buf[7] = (dev_sum24 >> 16) & 0xFF
            if host_sum24 == dev_sum24 and self.mismatch_count == 0:
                self.tx_buf[4] = 0x55
                self.verify_ok = True
            else:
                self.tx_buf[4] = 0xAA
                self.mismatch_count = 0
                self.verify_ok = False
            self.finish_pending = True

    def get_feature(self) -> bytes:
        reply = bytes(self.tx_buf)
        if self.finish_pending:
            self.finish_pending = False
            if self.verify_ok:
                # 0x08001316: erase 0x08004800 flag & reboot into app if header matches
                self.iap_flag = 0xFFFFFFFF
                if bytes(self.flash[: len(APP_MAGIC)]) == APP_MAGIC:
                    self.mode = "app"
                else:
                    self.mode = "iap"
            else:
                # 0x0800133a: keep 0x55AA55AA flag & reboot back into IAP
                self.mode = "iap"
        return reply

    def close(self) -> None:
        pass


def run_self_test(script_dir: Path) -> None:
    print("=== NJ98-CP V4S Vendor IAP Flasher Self-Test ===")

    # 1. Verify HID report descriptor parser against actual IAP descriptor bytes from v4.11 dump
    iap_rdesc = bytes.fromhex(
        "06 01 ff 09 01 a1 01 05 0c 09 98 0c 15 80 25 7f 95 40 75 08 b1 02 c0"
    )
    assert parse_top_usage(iap_rdesc) == IAP_USAGE, f"got {parse_top_usage(iap_rdesc)}"

    # 2. Verify stock enter-IAP packet checksum byte
    enter_pkt = build_stock_enter_iap_packet()
    assert enter_pkt[:8] == bytes((0x7F, 0x55, 0xAA, 0x55, 0xAA, 0x00, 0x00, 0x82))
    assert (sum(enter_pkt[:8]) & 0xFF) == 0xFF

    # 3. Verify safety guards reject bad header and oversized binary
    try:
        prepare_app_image(b"\x00" * 1024)
        raise AssertionError("bad header should have been rejected")
    except ValueError:
        pass
    try:
        prepare_app_image(APP_MAGIC + b"\xff" * APP_MAX_BYTES)
        raise AssertionError("oversized binary should have been rejected")
    except ValueError:
        pass

    # 4. End-to-end simulated flash using real built nj98-rust.bin (or synthetic image if absent)
    built_bin = script_dir / "target" / "nj98-rust.bin"
    if built_bin.exists():
        image = built_bin.read_bytes()
        img_label = str(built_bin)
    else:
        image = APP_MAGIC + b"  " + bytes(range(256)) * 10
        img_label = "synthetic"

    mock = MockVendorIapBootloader()
    enter_iap_from_stock(mock)
    assert mock.mode == "iap" and mock.iap_flag == 0x55AA55AA

    res = flash_over_iap(mock, image, chunk_delay_s=0.0, cmd_delay_s=0.0)
    assert mock.mode == "app", f"expected app mode after commit, got {mock.mode}"
    assert mock.iap_flag == 0xFFFFFFFF, "IAP flag page 0x08004800 was not cleared"
    padded, _, _ = prepare_app_image(image)
    assert bytes(mock.flash[: len(padded)]) == padded, "flashed bytes differ from image"
    print(
        f"  [PASS] Full stock->IAP->app flash ({img_label}: {res['raw_bytes']} B, "
        f"{res['packets']} pkts, sum24={res['checksum24']:#08x})"
    )

    # 5. Verify checksum mismatch -> 0xAA NACK -> stays in IAP mode for safe retry
    bad_sum = MockVendorIapBootloader(corrupt_rx_byte=True)
    enter_iap_from_stock(bad_sum)
    try:
        flash_over_iap(bad_sum, image[:2048], chunk_delay_s=0.0, cmd_delay_s=0.0)
        raise AssertionError("corrupt stream should fail verification")
    except RuntimeError as exc:
        assert "0xaa" in str(exc).lower()
        assert bad_sum.mode == "iap" and bad_sum.iap_flag == 0x55AA55AA
    print("  [PASS] Checksum mismatch caught (0xAA NACK, stays in 3151:502a IAP for retry)")

    # 6. Verify inline flash readback mismatch -> 0xAA NACK -> stays in IAP mode
    bad_flash = MockVendorIapBootloader(inject_flash_mismatch=True)
    enter_iap_from_stock(bad_flash)
    try:
        flash_over_iap(bad_flash, image[:2048], chunk_delay_s=0.0, cmd_delay_s=0.0)
        raise AssertionError("flash readback error should fail verification")
    except RuntimeError as exc:
        assert "0xaa" in str(exc).lower()
        assert bad_flash.mode == "iap"
    print("  [PASS] Inline flash readback error caught (0xAA NACK, stays in IAP)")


# ---- CLI Entrypoint ----


def main() -> int:
    script_dir = Path(__file__).resolve().parent
    ap = argparse.ArgumentParser(
        description="Closed-case USB HID vendor IAP flasher for Keydous NJ98-CP V4S (AT32F405)"
    )
    ap.add_argument("--bin", type=Path, help="App binary to flash at 0x08005000 (default: build nj98-rust.bin)")
    ap.add_argument(
        "--restore",
        type=Path,
        help="Restore stock app slot (0x08005000..0x08027FFF) from a 256 KiB backup dump",
    )
    ap.add_argument(
        "--enter-only",
        action="store_true",
        help="Send 0x7F enter-IAP command to stock 3151:5030 and wait for 3151:502a without flashing",
    )
    ap.add_argument("--dry-run", action="store_true", help="Validate image and print IAP transfer plan only")
    ap.add_argument("--self-test", action="store_true", help="Run protocol & emulator self-test (no hardware)")
    ap.add_argument(
        "--chunk-delay-ms",
        type=float,
        default=3.0,
        help="Delay between 64-byte flash packets in ms (default: 3.0 ms)",
    )
    args = ap.parse_args()

    if args.self_test:
        run_self_test(script_dir)
        return 0

    if not args.enter_only:
        if args.restore is not None:
            dump = args.restore.read_bytes()
            if len(dump) != FULL_FLASH_SIZE:
                ap.error(f"--restore file must be exactly {FULL_FLASH_SIZE} bytes (got {len(dump)})")
            raw_image = dump[0x5000 : 0x5000 + APP_MAX_BYTES]
            source_desc = f"{args.restore} [0x5000..0x28000]"
        elif args.bin is not None:
            raw_image = args.bin.read_bytes()
            source_desc = str(args.bin)
        else:
            subprocess.run([str(script_dir / "flash-rust.sh"), "--build-only"], check=True)
            bin_path = script_dir / "target" / "nj98-rust.bin"
            raw_image = bin_path.read_bytes()
            source_desc = str(bin_path)

        padded, num_pkts, checksum24 = prepare_app_image(raw_image)
        print(
            f"Verified app image: {source_desc}\n"
            f"  header:   {raw_image[:16]!r}\n"
            f"  size:     {len(raw_image)} B (padded {len(padded)} B = {num_pkts} × 64B packets; "
            f"slot max {APP_MAX_BYTES} B)\n"
            f"  sum24:    {checksum24:#08x}"
        )
        if args.dry_run:
            print("Dry-run complete (no USB device touched).")
            return 0

    # Locate IAP (3151:502a) directly, or reboot stock (3151:5030) into IAP first.
    iap_path = find_hidraw(VENDOR_ID, IAP_PID, IAP_USAGE) or find_hidraw(VENDOR_ID, IAP_PID)
    if iap_path is None:
        stock_path = find_hidraw(VENDOR_ID, STOCK_PID, STOCK_USAGE)
        if stock_path is None:
            print(
                "ERROR: Neither NJ98-CP V4S IAP (3151:502a) nor stock keyboard (3151:5030, usage FFFF:0002) found.\n"
                "Make sure the keyboard is connected in wired USB-C mode (or use flash-rust.sh in ROM DFU 2e3c:df11).",
                file=sys.stderr,
            )
            return 1

        print(f"Found stock NJ98-CP V4S at {stock_path} (3151:5030).")
        print("Sending 0x7F enter-IAP command (factory calibration at 0x08032000 stays untouched)...")
        stock_dev = LinuxHidrawDevice(stock_path)
        try:
            enter_iap_from_stock(stock_dev)
        finally:
            stock_dev.close()

        print("Waiting for vendor HID IAP bootloader (3151:502a) to enumerate...")
        deadline = time.monotonic() + 12.0
        while time.monotonic() < deadline:
            time.sleep(0.25)
            iap_path = find_hidraw(VENDOR_ID, IAP_PID, IAP_USAGE) or find_hidraw(VENDOR_ID, IAP_PID)
            if iap_path is not None:
                break
        if iap_path is None:
            print("ERROR: Timed out waiting for 3151:502a IAP device.", file=sys.stderr)
            return 1
        # Allow IAP's initial 70-page flash erase + USB settle to finish cleanly.
        time.sleep(0.35)

    print(f"Connected to vendor HID IAP bootloader at {iap_path} (3151:502a).")
    if args.enter_only:
        iap_dev = LinuxHidrawDevice(iap_path)
        try:
            iap_dev.set_feature(build_iap_ping())
            time.sleep(0.02)
            pong = iap_dev.get_feature()
            print(f"IAP ping reply: {pong[:8].hex(' ')}")
        finally:
            iap_dev.close()
        return 0

    iap_dev = LinuxHidrawDevice(iap_path)
    try:
        def _progress(done: int, total: int) -> None:
            pct = (done * 100) // total
            print(f"\rFlashing 0x08005000..: {done}/{total} packets ({pct}%)", end="", flush=True)

        res = flash_over_iap(
            iap_dev,
            raw_image,
            chunk_delay_s=max(0.0, args.chunk_delay_ms / 1000.0),
            progress_cb=_progress,
        )
        print()
    finally:
        iap_dev.close()

    print(
        f"SUCCESS! Verified {res['padded_bytes']} B (sum24={res['checksum24']:#08x}, "
        "0x55 ACK). Board is rebooting into new firmware."
    )
    print(
        "Note: vendor IAP erases all 70 app pages (0x08005000..0x08027FFF) on entry, which clears "
        "Rust NVM (0x08026800..0x08027FFF); use flash-rust.sh (dfu-util) for NVM-preserving updates, "
        "or re-run restore-from-stock.py after an IAP flash."
    )
    print(
        "Tip: hold the rotary knob button while plugging in USB-C to jump straight to mask ROM DFU "
        "(2e3c:df11) anytime without opening the case."
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
