# Keydous NJ98-CP V4S firmware patches

Binary patches for the Keydous NJ98-CP V4S (`3151:5030`, RongYuan device ID `3793`, firmware `v4.11`, Artery AT32F405 MCU, 256 KiB internal flash). No vendor firmware image is checked into this repository: `patch.py` patches your own flash dump in place after verifying the exact bytes at every site.

## What the patches fix

| Site | Change | Why |
| --- | --- | --- |
| `0x08011b5c–0x08011bae` (`FUN_08005868`, shared with wireless path `FUN_08019fd0`) | Guard upward rest-drift with `cur_travel < 10` (matching downward drift at `0x08011bc4`) and write `last_adc = rest_adc` instead of `filt_adc` | Upward rest-drift runs every 20 ms whenever `rest_adc < filt_adc`. Because `filt_adc` is a 64-sample moving average updated every 14 scans, it still reads near rest during the first ~14–20 ms of a keypress. Firing mid-press overwrote `last_adc` with the resting value while the key was bottomed out, routing the entire release upstroke into the downstroke branch and freezing the key at ~3.4 mm for 46–425 ms (until the 70-scan slow-path lockout expired and emitted a `-1` travel step). |
| `0x0800f64c` (`FUN_0800f1c0`) | `blo 0x0800f656` → `b 0x0800f656` (2 B) | When `raw_adc >= eff_rest_adc` (key physically back at rest) and the previous committed step was within 30 ADC counts of rest (0.10–0.18 mm), stock firmware refused to zero travel until the lagged 64-sample `filt_adc` caught up — leaving travel stuck at 0.10–0.18 mm for ~61–65 ms. |
| `0x0800fb04` (`FUN_0800f1c0`), `0x0800f0e2` (`FUN_0800e930`) | `strh.w r0, [r4/r5, #0xda4]` → `nop; nop` (4 B each) | On release past `<= 0.30 mm` (or during chords, where `eff_rest_adc` shifts down by 20 counts), the bottom-out reset hook wrote `rest_adc = raw_adc` (up to 49 ADC counts / ~0.25 mm below calibrated rest). Removing that write keeps the bottom-out reset (`bot_adc` / `min_bot_adc`) and the slow `filt_adc` thermal drift tracker intact without shifting actuation mid-play. |

Only tested on the NJ98-CP V4S (`3793`, `v4.11`). The vendor IAP bootloader (`0x08000000–0x08004FFF`, `FUN_08001288`) checks only the 14-byte header `"AT32F405 8KMKB"` at `0x08005000` before jumping to `0x08005200` (no CRC or signature).

## Entering ROM DFU

The board's AT32F405 mask ROM supports USB DFU (`2e3c:df11`) over the normal USB-C port.

1. On Linux, allow non-root access to Artery DFU:
   ```sh
   echo 'SUBSYSTEM=="usb", ATTRS{idVendor}=="2e3c", ATTRS{idProduct}=="df11", TAG+="uaccess"' \
     | sudo tee /etc/udev/rules.d/70-artery-dfu.rules
   sudo udevadm control --reload-rules
   ```
2. Open the case to access the main PCB near the AT32F405 (`U6`).
3. With USB-C unplugged, bridge the **`BOOT1`** round pad to the **`J3` square hole** (`+3.3 V`, leftmost of the 5 header holes) with tweezers or a jumper wire.
4. Plug USB-C in while holding the bridge for ~2 s, then remove the wire. LEDs and screen stay off and `dfu-util -l` lists `2e3c:df11` (`@Internal Flash /0x08000000/128*002Kg`).

## Backup, patch, and flash

Needs `dfu-util` and Python 3.

```sh
./flash.sh
```

What `flash.sh` does:

1. Dumps all 256 KiB of internal flash twice and refuses to continue unless both dumps are bit-for-bit identical (`backup-nj98-v411-<timestamp>.bin`, saved `chmod 444`).
2. Patches the dump with `patch.py`, verifying the app header and every stock byte at all 4 patch sites (aborts if your board runs a different firmware build).
3. Erases and writes **only the 3 changed 2 KiB pages** (`0x0800f000`, `0x0800f800`, `0x08011800` — 6 KiB total). The IAP bootloader (`0x08000000–0x08004FFF`), app header, settings (`0x08028000–0x08031FFF`), and switch calibration (`0x08032000–0x0803FFFF`) are untouched.
4. Reads back the full 256 KiB flash and verifies it matches the expected patched image byte-for-byte.
5. Unplug and replug USB-C (no bridge) to boot the patched firmware.

To inspect or patch a dump offline without flashing:

```sh
./patch.py --check backup.bin
./patch.py backup.bin patched.bin
```

## Roll back to stock

Put the keyboard back into ROM DFU (`2e3c:df11`) and restore the 3 pages from your stock backup:

```sh
./flash.sh --restore backup-nj98-v411-<timestamp>.bin
```

The AT32F405's DFU bootloader lives in mask ROM, so a bad app flash can always be recovered via `BOOT1`.
