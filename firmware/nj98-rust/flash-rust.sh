#!/usr/bin/env bash
set -euo pipefail

# Safe DFU flasher & rollback script for NJ98-CP V4S Rust firmware (AT32F405, 2e3c:df11).
# - NEVER erases or modifies vendor IAP bootloader (0x08000000..0x08004FFF).
# - NEVER erases or modifies stock settings (0x08028000..0x08031FFF) or factory calibration (0x08032000..0x0803FFFF).
# - Refuses to flash unless a double-verified 256 KiB backup exists first.

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
DFU_ID="2e3c:df11"
APP_ADDR="0x08005000"
APP_MAX_BYTES=$((0x23000)) # 0x08005000..0x08027FFF (140 KiB, leaves stock settings/cal untouched)

if [[ "${1:-}" == "--restore" ]]; then
  BACKUP="${2:?Usage: $0 --restore <backup-256k.bin>}"
  [[ "$(stat -c%s "$BACKUP")" -eq 262144 ]] || { echo "ERROR: backup must be exactly 262144 bytes"; exit 1; }
  TMP_RESTORE="$(mktemp)"
  trap 'rm -f "$TMP_RESTORE"' EXIT
  dd if="$BACKUP" of="$TMP_RESTORE" bs=1 skip=$((0x5000)) count="$APP_MAX_BYTES" status=none
  echo "Restoring stock app slot (0x08005000..0x08027FFF) from $BACKUP..."
  dfu-util -d "$DFU_ID" -a 0 -s "${APP_ADDR}:leave" -D "$TMP_RESTORE"
  echo "Restored! Unplug and replug USB-C to boot stock firmware."
  exit 0
fi

echo "[1/4] Building nj98-fw release image for thumbv7em-none-eabihf..."
(cd "$SCRIPT_DIR" && cargo build -p nj98-fw --target thumbv7em-none-eabihf --release)

ELF="$SCRIPT_DIR/target/thumbv7em-none-eabihf/release/nj98-fw"
BIN="$SCRIPT_DIR/target/nj98-rust.bin"
if command -v rust-objcopy >/dev/null 2>&1; then
  rust-objcopy -O binary "$ELF" "$BIN"
elif command -v arm-none-eabi-objcopy >/dev/null 2>&1; then
  arm-none-eabi-objcopy -O binary "$ELF" "$BIN"
elif command -v llvm-objcopy >/dev/null 2>&1; then
  llvm-objcopy -O binary "$ELF" "$BIN"
else
  echo "ERROR: need rust-objcopy, llvm-objcopy, or arm-none-eabi-objcopy"; exit 1
fi

SIZE="$(stat -c%s "$BIN")"
echo "      Built $BIN ($SIZE bytes; max app slot = $APP_MAX_BYTES bytes)"
[[ "$SIZE" -le "$APP_MAX_BYTES" ]] || { echo "ERROR: binary exceeds app slot!"; exit 1; }
[[ "$(head -c 14 "$BIN")" == "AT32F405 8KMKB" ]] || { echo "ERROR: missing AT32F405 8KMKB header at 0x08005000!"; exit 1; }

if [[ "${1:-}" == "--build-only" ]]; then
  echo "Build-only mode complete: $BIN verified."
  exit 0
fi

echo "[2/4] Checking for AT32F405 ROM DFU ($DFU_ID)..."
dfu-util -l | grep -q "$DFU_ID" || {
  echo "ERROR: No AT32F405 ROM DFU ($DFU_ID) found."
  echo "Enter DFU via hold-knob on USB plug-in / Fn+Esc / Lodestone Bootloader button (if on Rust FW), or bridge BOOT1 -> J3 +3.3V."
  exit 1
}

TS="$(date +%Y%m%d-%H%M%S)"
BK1="$SCRIPT_DIR/backup-nj98-$TS.bin"
TMPDIR_WORK="$(mktemp -d)"
BK2="$TMPDIR_WORK/bk2.bin"
VERIFY="$TMPDIR_WORK/verify.bin"
trap 'rm -rf "$TMPDIR_WORK"' EXIT

echo "[3/4] Double-dumping 256 KiB flash backup before writing..."
dfu-util -d "$DFU_ID" -a 0 -s 0x08000000:262144 -U "$BK1"
dfu-util -d "$DFU_ID" -a 0 -s 0x08000000:262144 -U "$BK2"
cmp -s "$BK1" "$BK2" || { echo "ERROR: backup read mismatch — aborting safely!"; rm -f "$BK1"; exit 1; }
chmod 444 "$BK1"
echo "      Verified backup saved to $BK1"

echo "[4/4] Flashing $BIN to $APP_ADDR and verifying readback..."
dfu-util -d "$DFU_ID" -a 0 -s "$APP_ADDR" -D "$BIN"
dfu-util -d "$DFU_ID" -a 0 -s "${APP_ADDR}:${SIZE}" -U "$VERIFY"
cmp -s "$BIN" "$VERIFY" || { echo "ERROR: flash readback mismatch! Restore with: $0 --restore $BK1"; exit 1; }
echo "SUCCESS! Unplug and replug USB-C to boot NJ98-CP V4S Rust firmware (8 kHz)."
