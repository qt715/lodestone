#!/usr/bin/env bash
# Back up, patch, and flash a Keydous NJ98-CP V4S (3793, v4.11, AT32F405) via Artery ROM DFU.
#
#   ./flash.sh                       # double-backup stock flash, patch 3 pages, verify full readback
#   ./flash.sh --restore <dump.bin>  # restore the 3 patched pages from a stock 256 KiB backup
#
# Only touches the 3 changed 2 KiB pages inside the app region (0x0800f000, 0x0800f800, 0x08011800).
# IAP bootloader (0x08000000-0x08004FFF), app header, config, and switch calibration are never erased.
set -euo pipefail

DFU=2e3c:df11
FLASH_SIZE=262144
SCRIPT_DIR=$(cd "$(dirname "$0")" && pwd)

command -v dfu-util >/dev/null || { echo "dfu-util is required" >&2; exit 1; }
command -v python3 >/dev/null || { echo "python3 is required" >&2; exit 1; }

restore_file=""
if [ "${1:-}" = "--restore" ]; then
  restore_file=${2:?usage: flash.sh --restore <stock-256k-backup.bin>}
elif [ $# -gt 0 ]; then
  echo "usage: flash.sh [--restore <stock-256k-backup.bin>]" >&2
  exit 2
fi

if ! lsusb -d "$DFU" >/dev/null 2>&1; then
  echo "waiting for Artery ROM DFU ($DFU) — bridge BOOT1 to J3 square pad (+3.3V) while plugging USB-C..."
fi
until lsusb -d "$DFU" >/dev/null 2>&1; do sleep 0.5; done

tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT

if [ -n "$restore_file" ]; then
  python3 "$SCRIPT_DIR/patch.py" --check "$restore_file"
  python3 - "$restore_file" "$tmp" <<'PY'
import pathlib, sys
d = pathlib.Path(sys.argv[1]).read_bytes()
out = pathlib.Path(sys.argv[2])
(out / "page_0f000_4k.bin").write_bytes(d[0x0f000:0x10000])
(out / "page_11800_2k.bin").write_bytes(d[0x11800:0x12000])
PY
  expected="$restore_file"
else
  ts=$(date +%Y%m%d-%H%M%S)
  backup="backup-nj98-v411-${ts}.bin"
  dfu-util -a 0 -d "$DFU" -s 0x08000000:"$FLASH_SIZE" -U "$tmp/dump1.bin" >/dev/null
  dfu-util -a 0 -d "$DFU" -s 0x08000000:"$FLASH_SIZE" -U "$tmp/dump2.bin" >/dev/null
  [ "$(stat -c %s "$tmp/dump1.bin")" = "$FLASH_SIZE" ] || { echo "backup incomplete, nothing flashed" >&2; exit 1; }
  cmp -s "$tmp/dump1.bin" "$tmp/dump2.bin" || { echo "two readback dumps differed, aborting without flashing" >&2; exit 1; }
  cp "$tmp/dump1.bin" "$backup"
  chmod 444 "$backup"
  echo "backed up verified 256 KiB flash to $backup"

  python3 "$SCRIPT_DIR/patch.py" "$backup" "$tmp/patched.bin" --pages-dir "$tmp"
  expected="$tmp/patched.bin"
fi

dfu-util -a 0 -d "$DFU" -s 0x0800f000 -D "$tmp/page_0f000_4k.bin" >/dev/null
dfu-util -a 0 -d "$DFU" -s 0x08011800 -D "$tmp/page_11800_2k.bin" >/dev/null

dfu-util -a 0 -d "$DFU" -s 0x08000000:"$FLASH_SIZE" -U "$tmp/verify.bin" >/dev/null
cmp -s "$tmp/verify.bin" "$expected" || { echo "readback verification FAILED — keep device in DFU and restore from backup!" >&2; exit 1; }
echo "verified full 256 KiB readback matches expected image byte-for-byte"
echo "unplug and replug USB-C (without the BOOT1 bridge) to boot"
