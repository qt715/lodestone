# Lodestone

[![CI](https://github.com/qt715/lodestone/actions/workflows/ci.yml/badge.svg)](https://github.com/qt715/lodestone/actions/workflows/ci.yml)

My WebHID frontend for the keyboards I use. It talks to each keyboard's own protocol from the browser (WebHID) or as a desktop app, and since my boards run QMK, it happens to speak VIA too, so most VIA keyboards work as well.

Right now that means Keychron Hall-effect (magnetic switch) boards: everything Keychron Launcher does (actuation points, rapid trigger, DKS, snap tap, gamepad keys, live key travel, calibration) plus per-key **continuous rapid trigger**, which needs the small [firmware patch set](firmware/keychron/) in this repository. And the Keydous NJ98-CP V4S, a RongYuan Hall-effect board with its own protocol.

![Performance page: per-key actuation and rapid trigger](docs/screenshots/performance.png)

## Keyboards

| Keyboard                                                 | Support                                                                                                                                                                                                                                                                                                                                                                     |
| -------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Keychron K2 HE (ANSI)                                    | Everything, including the patched firmware. My daily driver, tested on hardware.                                                                                                                                                                                                                                                                                            |
| Other Keychron HE boards (K4/K6/K8/K10 HE, Q0-Q6/Q12 HE) | Same firmware and protocol, layouts bundled. Not tried on hardware.                                                                                                                                                                                                                                                                                                         |
| Keydous NJ98-CP V4S                                      | Everything the vendor driver does except the RGB per-key pattern and animated screen pictures: keymap, actuation, continuous rapid trigger, advanced keys, macros, live travel, calibration, report rate and input settings, lighting, screen pictures, plus [firmware patches](firmware/keydous/) for the stock 4.11 stuck-key and release-cliff bugs. Tested on hardware. |
| Keydous NJ98-CP V4                                       | Same protocol and layout as the V4S. Not tried on hardware.                                                                                                                                                                                                                                                                                                                 |
| Anything that speaks VIA                                 | Keymap, encoders, layout options, macros, lighting. Import the keyboard's VIA definition JSON once and Lodestone keeps it.                                                                                                                                                                                                                                                  |

Keyboards get added as I start using them. One with its own protocol gets its own protocol module (`src/lib/protocol/`) on top of the shared HID layer.

## What it does

**Keychron Hall-effect boards**

- Three HE profiles; per key or globally: Regular, Rapid Trigger or Continuous RT (patched firmware), actuation point (0.1-3.9 mm), separate press and release sensitivity.
- Actuation and rapid trigger are set on vertical travel sliders that move like the switch does (top = rest, bottom = bottomed out), next to a switch diagram; with one key selected, its live position shows on the slider. Presets (built-in and your own) apply in one click.
- Advanced keys: Dynamic Keystroke (DKS, up to four keycodes on four travel events), toggle keys, snap tap / SOCD pairs with all six resolution modes, analog gamepad keys (XInput or DirectInput) with a response curve editor.
- Live key travel heatmap and a per-key travel graph showing the actuation and rapid trigger points.
- Guided calibration.
- Keychron per-key RGB, mixed lighting regions, lock indicators, wireless sleep timers.

**Keydous NJ98-CP V4/V4S** (RongYuan RY5088 feature-report protocol)

- Three profiles. Per key or for every key at once, using the same vertical travel bench, switch diagram and presets as Keychron: actuation point (0.10-3.30 mm in 0.01 mm steps), continuous rapid trigger with separate press and release sensitivity, bottom dead zone. The board's rapid trigger is continuous by itself: once a key has actuated, it re-triggers anywhere in the travel until the key is fully released.
- Keymap for the base and Fn layer, including the knob's turns and press. Keydous' own functions (Fn, lighting keys, connection switching) show by name and can be put back.
- Live travel heatmap and per-key graph from the board's travel stream (USB only).
- Guided switch calibration (zero-position and full-travel bottom-out) plus live per-key raw ADC readback.
- Advanced keys: dynamic keystroke (up to four keys on four travel events, tap or hold), mod-tap, toggle (latching or repeating) and snap tap pairs.
- Macros: 50 slots of key, mouse button and mouse move events with delays and a repeat count, recorded from your keyboard or edited by hand. Keys run them once (repeated), in a loop until pressed again, or while held.
- USB report rate (125–8000 Hz, fixed 8000 Hz matrix scan), debounce, rapid-trigger stabilization, anti-mistouch, WASD/arrows swap, wireless sleep timers and factory reset.
- Backlight effects, brightness, speed, direction and colour. The screen's clock is set on connect.
- Screen pictures: any image fitted to the 160×80 display, into one of its five slots (USB only). The board cannot send pictures back, so Lodestone remembers what it uploaded.

**VIA, on any keyboard**

- Keymap editor for every layer, with a searchable keycode picker (layer keys, mod-tap, media, mouse, lighting, macros), JSON export/import.
- Rotary encoders (clockwise/counter-clockwise bindings), VIA layout options (split backspace, ISO enter, ...).
- Split and ergonomic layouts with rotated key clusters.
- Macros with key presses, text and delays.
- Lighting controls built from the keyboard's own VIA lighting menu.

**Everywhere**

- Select keys by clicking, dragging, box selection, or by pressing them on the keyboard itself.
- Appearance is yours to set: a Vercel/Geist theme by default (light, dark or following the OS), more presets, accent colour, font, density, corner radius, keycap style, mm or % travel units, motion. Export and import it as JSON.

| Live travel                                                 | Advanced keys                                        |
| ----------------------------------------------------------- | ---------------------------------------------------- |
| ![Live travel](docs/screenshots/live-travel.png)            | ![Advanced keys](docs/screenshots/advanced-keys.png) |
| **Split VIA keyboard with encoders**                        | **Lighting**                                         |
| ![Split keyboard keymap](docs/screenshots/keymap-split.png) | ![Lighting](docs/screenshots/lighting.png)           |
| **Appearance**                                              |                                                      |
| ![Appearance settings](docs/screenshots/appearance.png)     |                                                      |

Every page works against a simulated keyboard too: open the app with `?demo` (a Keychron K2 HE), `?demo=via` (a split VIA keyboard) or `?demo=nj98` (a Keydous NJ98-CP V4S), or click **Try the demo keyboard**.

## Use it

### In the browser

Build it and serve `dist/` from any static host. WebHID needs a secure context: HTTPS, or any `localhost`/`*.localhost` address.

```sh
bun install && bun run build
```

`server/` holds a dependency-free static server for hosting it on loopback at `http://webhid.localhost` (`--host` picks another name; requests for any other host get `421`), with an example systemd user unit in `deploy/`. Binding port 80 needs `sudo setcap cap_net_bind_service=+ep <binary>` once.

### Desktop app

Download an installer from [Releases](https://github.com/qt715/lodestone/releases) (Linux `.deb`/`.rpm`/AppImage, Windows, macOS).

On **Arch Linux**, build the package from a checkout (Bun and Rust are pulled in as make dependencies):

```sh
cd packaging/arch && makepkg -si
```

**Linux permissions.** Keyboards are opened through `/dev/hidraw*`, which needs a udev rule. The Arch package installs it; otherwise:

```sh
sudo install -Dm644 packaging/linux/70-lodestone.rules /etc/udev/rules.d/70-lodestone.rules
sudo udevadm control --reload-rules
```

Then replug the keyboard. The rule covers Keychron (`3434`), QMK's default vendor ID (`feed`) and RongYuan (`3151`, the NJ98-CP). If your keyboard uses another vendor ID (Lodestone shows it), add it to the rule's `idVendor` list. udev can't match the VIA usage page itself, and opening every hidraw device to your session would also expose security keys and other HID devices.

## Firmware patches

- **[`firmware/keychron/`](firmware/keychron/)** — patch series for [Keychron's QMK firmware](https://github.com/Keychron/qmk_firmware) (branch `2025q3`) with continuous rapid trigger, a USB "enter bootloader" command that keeps your settings, and fixes for calibration and the gamepad curve. Lodestone detects the patched firmware and enables the extra options; with stock firmware they stay hidden.
- **[`firmware/keydous/`](firmware/keydous/)** — in-place binary patcher and `dfu-util` flasher for the Keydous NJ98-CP V4S (`3793`, firmware `4.11`) fixing mid-press `last_adc` corruption (stuck keys / dropped inputs), the ~61 ms release-to-rest cliff, and mid-upstroke `rest_adc` pull-down.

## Development

Requirements: [Bun](https://bun.sh) 1.4+, and for the desktop app Rust (stable) plus the [Tauri prerequisites](https://v2.tauri.app/start/prerequisites/) (on Linux: WebKitGTK 4.1, GTK 3, libudev).

```sh
bun install
bun run dev                    # web app on http://localhost:5173 (?demo for the simulated keyboard)
bun run tauri dev              # desktop app
bun run lint                   # prettier --check
bun run check                  # svelte-check + tsc
bun test                       # protocol, codec and layout tests
bun run build && bun run smoke # browser smoke test of every page (needs `bunx playwright install chromium-headless-shell`)
bun run tauri build            # desktop installers
```

How it fits together:

- `src/lib/hid/`: transports. `backend.ts` is the interface; `webhid.ts` and `native.ts` (Tauri commands backed by `src-tauri/src/hid.rs`) implement it. VIA boards use raw HID reports (`transport.ts`), RongYuan boards 64-byte feature reports (`feature.ts`).
- `src/lib/protocol/`: VIA (`via.ts`), Keychron (`keychron.ts`, `analog.ts`, `rgb.ts`, `misc.ts`) and RongYuan (`royuan.ts`, keymap translation in `royuan-keys.ts` and `royuan-keymap.ts`) commands. Byte layouts follow the QMK and Keychron firmware sources; `analog.test.ts` checks the HE profile codec against bytes produced by the firmware's own structs (`fixtures/profile-golden.c`). The RongYuan opcodes follow [sharkfin's protocol notes](https://github.com/dniminenn/sharkfin/blob/master/docs/PROTOCOL.md) and were checked on a NJ98-CP V4S.
- `src/lib/mock/`: in-memory firmware that answers the same commands; used by the tests and the demo keyboards.
- `src/lib/device/`: VIA definition parsing (KLE layouts with rotation, encoders, layout options), the bundled Keychron definitions (`bun scripts/gen-definitions.ts` regenerates the index after adding JSON files) and the RongYuan board registry (`royuan.ts`), keyed by the device id the board reports.
- `src/lib/panels/`: one Svelte component per page; `panels/royuan/` holds the RongYuan board's own pages.

## License

[GPL-3.0-or-later](LICENSE). The bundled keyboard definitions (`src/lib/device/definitions/keychron/`) come from Keychron's `qmk_firmware` and the keycode table is generated from QMK's keycode data; both are GPL-2.0-or-later. The firmware patches in `firmware/keychron/` are GPL-2.0-or-later like the firmware they modify.

Lodestone is not affiliated with Keychron, Keydous, RongYuan, QMK or VIA.
