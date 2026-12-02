#!/usr/bin/env bash
# Flash a Keychron Hall-effect (STM32F4, ROM DFU bootloader) board without losing its settings.
#
#   ./flash.sh <firmware.bin> [product-id]
#
# 1. If the keyboard already runs firmware with the Lodestone patches, it is asked over raw HID to
#    reboot into its bootloader (product-id picks the keyboard, e.g. 0e20 for the K2 HE ANSI;
#    required when more than one Keychron keyboard is plugged in). Otherwise put it in DFU yourself.
#    Holding Esc while plugging in also works, but that runs QMK bootmagic, which wipes keymap,
#    HE profiles and lighting on the next boot.
# 2. The whole flash is backed up to backup-flash-<time>.bin in the current directory.
# 3. The image is written in two parts around flash sector 1 (0x08004000-0x08007FFF), where the
#    firmware keeps its settings (wear-levelled EEPROM). QMK's STM32F4 images leave that sector empty.
set -euo pipefail

image=${1:?usage: flash.sh <firmware.bin> [product-id]}
pid=${2:-}
DFU=0483:df11
command -v dfu-util >/dev/null || { echo "dfu-util is required" >&2; exit 1; }

python3 - "$image" <<'PY'
import sys
d = open(sys.argv[1], "rb").read()
if len(d) <= 0x8000 or d[3] != 0x20:
    sys.exit("not an STM32 firmware image (no initial stack pointer in SRAM)")
if any(d[0x4000:0x8000]):
    sys.exit("image has data in flash sector 1; refusing, it would be overwritten by settings")
PY
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
head -c 16384 "$image" >"$tmp/sector0.bin"
tail -c +32769 "$image" >"$tmp/main.bin"

if ! lsusb -d $DFU >/dev/null 2>&1; then
  python3 - "$pid" <<'PY' || true
import glob, os, sys
pid = sys.argv[1].lower().removeprefix("0x").zfill(4) if sys.argv[1] else None
nodes = []
for d in glob.glob("/sys/class/hidraw/hidraw*"):
    uevent = open(d + "/device/uevent").read()
    hid_id = next((l.split("=")[1] for l in uevent.splitlines() if l.startswith("HID_ID=")), "")
    _, vid, prod = hid_id.split(":") if hid_id.count(":") == 2 else ("", "", "")
    if vid[-4:].lower() != "3434" or (pid and prod[-4:].lower() != pid):
        continue
    if open(d + "/device/report_descriptor", "rb").read()[:3] == b"\x06\x60\xff":
        nodes.append("/dev/" + os.path.basename(d))
if len(nodes) != 1:
    sys.exit(f"found {len(nodes)} Keychron raw HID interfaces; pass the product id, or enter DFU by hand")
fd = os.open(nodes[0], os.O_RDWR)
os.write(fd, bytes([0, 0xAC]) + b"BOOT" + bytes(27))
os.close(fd)
print("asked the keyboard to enter its bootloader")
PY
  echo "waiting for the STM32 bootloader ($DFU)..."
fi
until lsusb -d $DFU >/dev/null 2>&1; do sleep 0.5; done

# Flash size from the DfuSe layout, e.g. "/0x08000000/04*016Kg,01*064Kg,03*128Kg".
size=$(dfu-util -l -d $DFU 2>/dev/null | grep -m1 -o '/0x08000000/[^"]*' | python3 -c '
import re, sys
print(sum(int(n) * int(k) * 1024 for n, k in re.findall(r"(\d+)\*(\d+)K", sys.stdin.read())))')
backup=backup-flash-$(date +%Y%m%d-%H%M%S).bin
dfu-util -a 0 -d $DFU -s 0x08000000:"$size" -U "$backup" >/dev/null
[ "$(stat -c %s "$backup")" = "$size" ] || { echo "backup incomplete, nothing flashed" >&2; exit 1; }
echo "backed up $size bytes to $backup"
dfu-util -a 0 -d $DFU -s 0x08000000 -D "$tmp/sector0.bin" >/dev/null
# The ROM bootloader often drops off the bus on :leave before answering get_status, so judge by
# dfu-util's output rather than its exit code.
dfu-util -a 0 -d $DFU -s 0x08008000:leave -D "$tmp/main.bin" 2>&1 | grep -E 'Download done|rror' || true
echo "flashed; the keyboard restarts by itself"
