# Contributing

Bug reports, keyboard support requests and pull requests are welcome.

- **A keyboard doesn't work or draws wrong:** open a *Keyboard support* issue with its USB ID and, ideally, its VIA definition JSON.
- **Adding a bundled definition:** drop the VIA JSON into `src/lib/device/definitions/<vendor>/`, run `bun scripts/gen-definitions.ts`, and check that `bun test` (which validates every bundled layout) passes.
- **Protocol changes:** take byte layouts from the firmware source (QMK's `quantum/via.c`, Keychron's `keyboards/keychron/common/`), extend the mock firmware in `src/lib/mock/` to answer the same way, and add a round-trip test. The mocks must validate requests the way the firmware does, since the tests rely on them.
- **UI changes:** check them against the demo keyboards (`?demo`, `?demo=via`). `bun scripts/shot.ts <url> <out.png>` takes a headless screenshot.

Before opening a pull request run `bun run lint && bun run check && bun test && bun run build && bun run smoke`, plus `cargo fmt --check`, `cargo clippy --all-targets -- -D warnings` and `cargo test` in a Rust crate you changed. CI runs the same checks and builds the desktop app on Linux, Windows and macOS.

Don't test write paths on a keyboard you can't recover. Keychron HE boards can always be reflashed from the STM32 ROM bootloader (see `firmware/keychron/README.md`).

By contributing you agree that your contribution is licensed under GPL-3.0-or-later.
