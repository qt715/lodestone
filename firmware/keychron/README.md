# Keychron Hall-effect firmware patches

Patches for [Keychron's QMK firmware](https://github.com/Keychron/qmk_firmware) at `57e682c` (branch `2025q3`), the public source of Keychron's Hall-effect boards. They apply to every HE board, since they change the shared code in `keyboards/keychron/common/`. CI builds all HE keyboard families with them.

| Patch | Change |
| --- | --- |
| 0001, 0002 | **Continuous rapid trigger**, a new per-key mode next to Regular and Rapid Trigger. After the first actuation, rapid trigger stays active until the key returns to the very top (within 0.1 mm), instead of ending once the key rises above the actuation point, so you can lift a key part way and press it again anywhere in its travel. It's stored as basic mode `3` in the existing 2-bit field, so saved profiles keep their layout. `AMC_GET_VERSION` (`0xA9 0x01`) reports it with bit 0 of reply byte 3. Changing a profile's global settings now applies at once (stock firmware applied it only after a profile switch or replug). Also adds the `k2_he/ansi` keymap `keychron_crt` (stock keymap with 8 VIA layers, like Keychron's own v1.3.0 build). |
| 0003 | The gamepad response curve is checked for ordering before it is stored; stock firmware checked the old curve, so an unordered one was accepted. |
| 0004 | Stopping a manual calibration in its first moments no longer leaves every key unusable until a replug. |
| 0005 | Raw HID command `0xAC 'B' 'O' 'O' 'T'` reboots into the STM32 bootloader (bit 1 of reply byte 3 above). Entering it by holding Esc while plugging in goes through QMK bootmagic, which wipes keymap, HE profiles and lighting on the next boot; this route keeps them. |

Only the K2 HE ANSI has been tried on real hardware. The other boards share the changed code, but nobody has flashed them yet.

## Build

Needs Git and Docker (the build runs in QMK's `qmk_cli` image).

```sh
./build.sh prepare                                  # clone Keychron/qmk_firmware at the base commit, apply patches/ into .qmk/
./build.sh test                                     # host test of the rapid trigger state machine (needs a C compiler)
./build.sh build keychron/k2_he/ansi:keychron_crt   # or e.g. keychron/q1_he/ansi_encoder:keychron
```

The firmware image lands in `.qmk/.build/`. Release builds of Lodestone attach images for every HE keyboard variant.

## Flash

Needs `dfu-util` and, on Linux, the udev rules for raw HID and the STM32 bootloader (`0483:df11`) so it runs without root.

```sh
./flash.sh .qmk/.build/keychron_k2_he_ansi_keychron_crt.bin 0e20
```

- **Patched keyboard:** the script asks it to reboot into the bootloader. The second argument is the USB product ID, which picks the keyboard when several Keychron boards are plugged in.
- **Stock firmware:** put the keyboard into the bootloader yourself: switch to Cable mode, unplug, hold Esc while plugging back in. That one time, your keymap, profiles and lighting are reset. Calibration survives, because it lives on a separate EEPROM chip.
- **Backup first:** the script saves the whole flash to `backup-flash-<time>.bin`. Restore it with `dfu-util -a 0 -d 0483:df11 -s 0x08000000:leave -D backup-flash-<time>.bin`.
- **Settings sector:** the image is written in two parts around flash sector 1 (`0x08004000`-`0x08007FFF`), where the firmware keeps its settings.

The STM32's bootloader is in ROM, so a bad flash can always be fixed. If Esc doesn't get you into it, remove the space bar keycap and hold the reset button underneath while plugging in.

To go back to stock, flash Keychron's image with Keychron Launcher.
