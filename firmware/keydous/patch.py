#!/usr/bin/env python3
"""In-place binary patcher for Keydous NJ98-CP V4S (dev_id 3793, firmware v4.11, AT32F405).

Operates on a 256 KiB internal-flash dump read from 0x08000000 via Artery ROM DFU.
Refuses to patch unless the app header magic and every target site match stock v4.11 bytes.
"""

from __future__ import annotations

import argparse
import os
import sys
from dataclasses import dataclass
from pathlib import Path

FLASH_BASE = 0x08000000
FLASH_SIZE = 256 * 1024
PAGE_SIZE = 2048
APP_HEADER_OFF = 0x5000
APP_HEADER_MAGIC = b"AT32F405 8KMKB  "


@dataclass(frozen=True)
class Hunk:
    name: str
    offset: int
    stock: bytes
    patched: bytes


# Verified Thumb-2 hunks for NJ98-CP V4S (3793) v4.11:
#
# 1. 0x08011b5c..0x08011bb0 (FUN_08005868 upward rest-drift, shared by FUN_08019fd0):
#    Insert `cur_travel < 10` guard (`movw r0, #0x6f44; ldrh r0, [r0, r7]; cmp r0, #10; bhs 0x8011bb0`)
#    matching the downward drift check at 0x08011bc4, tighten redundant loads so the block fits
#    in-place in 84 bytes, and write `last_adc = rest_adc` (not `filt_adc`).
#
# 2. 0x0800f64c (FUN_0800f1c0 release-to-rest):
#    Change `blo 0x800f656` (03 d3) -> `b 0x800f656` (03 e0) so `raw_adc >= eff_rest_adc`
#    zeroes travel immediately instead of waiting on the 64-sample `filt_adc` average.
#
# 3a. 0x0800fb04 (FUN_0800f1c0 flag_77a6 release hook):
#     Replace `strh.w r0, [r4, #0xda4]` (a4 f8 a4 0d) with `nop; nop` (00 bf 00 bf).
#
# 3b. 0x0800f0e2 (FUN_0800e930 flag_77a6 release hook):
#     Replace `strh.w r0, [r5, #0xda4]` (a5 f8 a4 0d) with `nop; nop` (00 bf 00 bf).
HUNKS: tuple[Hunk, ...] = (
    Hunk(
        name="upward_drift_guard",
        offset=0x11B5C,
        stock=bytes.fromhex(
            "07f50040b0f81821521c92b2a0f81821142a23d30022a0f8182199f8002a62b1"
            "b1f8883eb0f80a25934294bfb1f8880eb0f80a05a6f8a40d07e0b1f8882ea6f8"
            "a42db1f8882ea0f80a25b1f8880ea6f8a80c03e0"
        ),
        patched=bytes.fromhex(
            "46f64470c05b0a2824d207f50040b0f81821521c92b2a0f81821142a1ed30022"
            "a0f8182199f8002a52b1b1f8883eb0f80a25934294bf18461046a6f8a40d06e0"
            "b1f8882ea6f8a42da0f80a251046a6f8a80c03e0"
        ),
    ),
    Hunk(
        name="release_to_rest_zero",
        offset=0x0F64C,
        stock=bytes.fromhex("03d3"),
        patched=bytes.fromhex("03e0"),
    ),
    Hunk(
        name="f1c0_skip_rest_adc_write",
        offset=0x0FB04,
        stock=bytes.fromhex("a4f8a40d"),
        patched=bytes.fromhex("00bf00bf"),
    ),
    Hunk(
        name="e930_skip_rest_adc_write",
        offset=0x0F0E2,
        stock=bytes.fromhex("a5f8a40d"),
        patched=bytes.fromhex("00bf00bf"),
    ),
)

# Minimal contiguous page ranges covering all hunks (2 KiB AT32F405 pages).
PAGE_SLICES: tuple[tuple[str, int, int], ...] = (
    ("page_0f000_4k.bin", 0x0F000, 0x10000),
    ("page_11800_2k.bin", 0x11800, 0x12000),
)


def validate_image(data: bytes) -> None:
    if len(data) != FLASH_SIZE:
        raise ValueError(f"expected {FLASH_SIZE} bytes (256 KiB full flash dump), got {len(data)}")
    hdr = data[APP_HEADER_OFF : APP_HEADER_OFF + len(APP_HEADER_MAGIC)]
    if hdr != APP_HEADER_MAGIC:
        raise ValueError(
            f"unexpected app header at 0x{FLASH_BASE + APP_HEADER_OFF:08x}: {hdr!r} "
            f"(expected {APP_HEADER_MAGIC!r})"
        )


def classify(data: bytes) -> str:
    validate_image(data)
    states = []
    for h in HUNKS:
        cur = data[h.offset : h.offset + len(h.stock)]
        if cur == h.stock:
            states.append("stock")
        elif cur == h.patched:
            states.append("patched")
        else:
            raise ValueError(
                f"hunk {h.name} @ 0x{FLASH_BASE + h.offset:08x} does not match stock or patched v4.11 "
                f"(got {cur[:8].hex()}...)"
            )
    if all(s == "stock" for s in states):
        return "stock"
    if all(s == "patched" for s in states):
        return "patched"
    raise ValueError(f"mixed hunk states: {dict(zip((h.name for h in HUNKS), states))}")


def apply_patch(data: bytes, *, revert: bool = False) -> bytes:
    state = classify(data)
    expected = "patched" if revert else "stock"
    if state != expected:
        raise ValueError(f"image is already {state}; expected {expected}")
    out = bytearray(data)
    for h in HUNKS:
        repl = h.stock if revert else h.patched
        out[h.offset : h.offset + len(repl)] = repl
    return bytes(out)


def write_pages(data: bytes, pages_dir: Path) -> list[Path]:
    pages_dir.mkdir(parents=True, exist_ok=True)
    written: list[Path] = []
    for name, start, end in PAGE_SLICES:
        p = pages_dir / name
        p.write_bytes(data[start:end])
        written.append(p)
    return written


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description="Patch or verify a Keydous NJ98-CP V4S (3793 v4.11) flash dump.")
    ap.add_argument("input", type=Path, help="256 KiB flash dump from 0x08000000")
    ap.add_argument("output", type=Path, nargs="?", help="output patched 256 KiB flash image")
    ap.add_argument("--check", action="store_true", help="report whether input is stock or patched and exit")
    ap.add_argument("--revert", action="store_true", help="revert a patched image back to stock v4.11")
    ap.add_argument("--pages-dir", type=Path, help="also write the 2 minimal DfuSe page slices into this directory")
    args = ap.parse_args(argv)

    data = args.input.read_bytes()
    if args.check:
        state = classify(data)
        print(f"{args.input}: {state} NJ98-CP V4S (3793 v4.11)")
        return 0

    if not args.output and not args.pages_dir:
        ap.error("provide an output path, --pages-dir, or --check")

    result = apply_patch(data, revert=args.revert)
    if args.output:
        args.output.write_bytes(result)
        changed = sum(a != b for a, b in zip(data, result))
        action = "reverted" if args.revert else "patched"
        print(f"{action} {args.output} ({changed} bytes changed across 3 pages)")
    if args.pages_dir:
        for p in write_pages(result, args.pages_dir):
            print(f"wrote {p} ({os.path.getsize(p)} bytes)")
    return 0


if __name__ == "__main__":
    try:
        raise SystemExit(main())
    except ValueError as err:
        print(f"error: {err}", file=sys.stderr)
        raise SystemExit(1)
