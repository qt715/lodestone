/**
 * RongYuan keymap entries <-> the QMK keycodes the keymap editor and picker work in.
 *
 * Entries are four bytes, [type, a, b, c]. Plain keys (type 0, usage in b) and consumer usages (type 3, usage b |
 * c << 8) map onto QMK's basic and media keycodes; mouse entries onto QMK's mouse keys. Everything else (Fn,
 * lighting, connection and display functions) becomes a board-specific custom keycode, so it shows with a name
 * and can be put back, but is never rewritten into something else.
 */
import type { CustomKeycode } from '../device/layout';
import { hex } from '../hid/transport';
import { KEYCHRON_FIRST, TRANSPARENT } from '../keycodes';
import { MACRO_SLOTS, type KeyEntry, type KeymapLayer } from './royuan';
import { MACRO_ENTRY_TYPE, MacroMode } from './royuan-macros';

const KC_NO = 0x0000;

/** QMK media/system keycode -> consumer usage. */
const CONSUMER: ReadonlyMap<number, number> = new Map([
  [0xa8, 0x00e2], // mute
  [0xa9, 0x00e9], // volume up
  [0xaa, 0x00ea], // volume down
  [0xab, 0x00b5], // next track
  [0xac, 0x00b6], // previous track
  [0xad, 0x00b7], // stop
  [0xae, 0x00cd], // play/pause
  [0xaf, 0x0183], // media player
  [0xb0, 0x00b8], // eject
  [0xb1, 0x018a], // mail
  [0xb2, 0x0192], // calculator
  [0xb3, 0x0194], // my computer
  [0xb4, 0x0221], // browser search
  [0xb5, 0x0223], // browser home
  [0xb6, 0x0224], // browser back
  [0xb7, 0x0225], // browser forward
  [0xb8, 0x0226], // browser stop
  [0xb9, 0x0227], // browser refresh
  [0xba, 0x022a], // browser favourites
  [0xbb, 0x00b3], // fast forward
  [0xbc, 0x00b4], // rewind
  [0xbd, 0x006f], // brightness up
  [0xbe, 0x0070], // brightness down
]);
const CONSUMER_TO_QMK: ReadonlyMap<number, number> = new Map([...CONSUMER].map(([qmk, usage]) => [usage, qmk]));

/** QMK mouse keycode -> mouse entry bytes a, b, c (type 1). */
const MOUSE: ReadonlyMap<number, readonly [number, number, number]> = new Map([
  [0xd1, [0, 240, 0]], // button 1 (left)
  [0xd2, [0, 241, 0]], // button 2 (right)
  [0xd3, [0, 242, 0]], // button 3 (middle)
  [0xd4, [0, 243, 0]], // button 4 (back)
  [0xd5, [0, 244, 0]], // button 5 (forward)
  [0xd9, [0, 245, 1]], // wheel up
  [0xda, [0, 245, 255]], // wheel down
  [0xcd, [0, 247, 251]], // cursor up
  [0xce, [0, 247, 5]], // cursor down
  [0xcf, [0, 246, 251]], // cursor left
  [0xd0, [0, 246, 5]], // cursor right
]);

/** Plain HID usages QMK's basic keycodes share one to one. */
const isPlainUsage = (u: number): boolean => (u >= 0x04 && u <= 0xa4) || (u >= 0xe0 && u <= 0xe7);

/** Firmware functions with a known meaning, from the vendor's own tables. */
export const VENDOR_FUNCTIONS: readonly (CustomKeycode & { entry: KeyEntry })[] = [
  { entry: [10, 1, 0, 0], name: 'RY_FN', title: 'Fn (momentary Fn layer)', shortName: 'Fn' },
  { entry: [10, 3, 0, 0], name: 'RY_WIN_LOCK', title: 'Windows key lock', shortName: 'WinLk' },
  { entry: [10, 7, 0, 0], name: 'RY_KB_LOCK', title: 'Keyboard lock', shortName: 'KbLk' },
  { entry: [10, 8, 0, 0], name: 'RY_BATTERY', title: 'Show battery level', shortName: 'Batt' },
  { entry: [10, 10, 0, 0], name: 'RY_WASD_SWAP', title: 'Swap WASD and arrows', shortName: 'WASD' },
  { entry: [10, 12, 0, 0], name: 'RY_POWER_SAVE', title: 'Power saving', shortName: 'PwrSv' },
  { entry: [10, 13, 0, 0], name: 'RY_FN_LOCK', title: 'Fn lock', shortName: 'FnLk' },
  { entry: [10, 17, 0, 0], name: 'RY_CAPS_LED', title: 'Caps Lock light swap', shortName: 'CapsL' },
  { entry: [13, 0, 0, 0], name: 'RY_LED_TOGGLE', title: 'Backlight on/off', shortName: 'LED' },
  { entry: [13, 1, 0, 0], name: 'RY_LED_EFFECT', title: 'Next lighting effect', shortName: 'Eff' },
  { entry: [13, 1, 1, 0], name: 'RY_LED_EFFECT_NEXT', title: 'Lighting effect forward', shortName: 'Eff+' },
  { entry: [13, 1, 2, 0], name: 'RY_LED_EFFECT_PREV', title: 'Lighting effect back', shortName: 'Eff−' },
  { entry: [13, 2, 1, 0], name: 'RY_LED_BRIGHTER', title: 'Backlight brighter', shortName: 'Bri+' },
  { entry: [13, 2, 2, 0], name: 'RY_LED_DIMMER', title: 'Backlight dimmer', shortName: 'Bri−' },
  { entry: [13, 3, 1, 0], name: 'RY_LED_FASTER', title: 'Lighting faster', shortName: 'Spd+' },
  { entry: [13, 3, 2, 0], name: 'RY_LED_SLOWER', title: 'Lighting slower', shortName: 'Spd−' },
  { entry: [13, 5, 0, 0], name: 'RY_LED_DIRECTION', title: 'Next lighting direction', shortName: 'Dir' },
  { entry: [13, 5, 1, 0], name: 'RY_LED_COLOR', title: 'Next lighting colour', shortName: 'Col' },
];

const sameEntry = (a: KeyEntry, b: KeyEntry) => a[0] === b[0] && a[1] === b[1] && a[2] === b[2] && a[3] === b[3];

const MACRO_MODES = [
  { mode: MacroMode.Repeat, suffix: '', short: '', title: '' },
  { mode: MacroMode.Toggle, suffix: '_TOGGLE', short: ' tgl', title: ', loops until pressed again' },
  { mode: MacroMode.Hold, suffix: '_HOLD', short: ' hold', title: ', loops while held' },
];

/** Keys that run a macro, numbered from 1 like the Macros page: every slot in each of the three binding modes. */
export const MACRO_BINDINGS: readonly (CustomKeycode & { entry: KeyEntry })[] = MACRO_MODES.flatMap(({ mode, suffix, short, title }) =>
  Array.from({ length: MACRO_SLOTS }, (_, slot) => ({
    entry: [MACRO_ENTRY_TYPE, mode, slot, 0] as const,
    name: `RY_MACRO_${slot + 1}${suffix}`,
    title: `Macro ${slot + 1}${title}`,
    shortName: `M${slot + 1}${short}`,
    category: 'Special' as const,
  })),
);

/**
 * Translates one board's entries. Vendor functions and macro bindings occupy the custom keycode range (QK_KB,
 * 0x7E00+) in the order of {@link customKeycodes}; entries without a known meaning found on the board are appended.
 */
export class RoyuanKeycodes {
  private readonly entries: KeyEntry[] = [...VENDOR_FUNCTIONS, ...MACRO_BINDINGS].map((f) => f.entry);
  readonly customKeycodes: CustomKeycode[] = [...VENDOR_FUNCTIONS, ...MACRO_BINDINGS].map(({ entry: _, ...keycode }) => keycode);

  /** Factory layers first, so the functions a board ships with keep the same keycodes in every session and backup. */
  constructor(factory?: { base: Uint8Array; fn: Uint8Array }) {
    if (factory) for (const layer of [factory.base, factory.fn]) this.learn(layer);
  }

  /** Register the entries of layers read from the board, so unknown functions get a custom keycode each. */
  learn(layer: Uint8Array): void {
    for (let o = 0; o + 4 <= layer.length; o += 4) {
      const entry: KeyEntry = [layer[o], layer[o + 1], layer[o + 2], layer[o + 3]];
      if (this.standard(entry, 'base') === undefined && !this.entries.some((e) => sameEntry(e, entry))) {
        const bytes = entry.map((b) => hex(b));
        this.entries.push(entry);
        this.customKeycodes.push({ name: `RY_${bytes.join('')}`, title: `Vendor function ${bytes.join(' ')}`, shortName: bytes.join('') });
      }
    }
  }

  private standard(entry: KeyEntry, layer: KeymapLayer): number | undefined {
    const [type, a, b, c] = entry;
    if (type === 0 && a === 0 && c === 0) {
      if (b === 0) return layer === 'fn' ? TRANSPARENT : KC_NO;
      if (isPlainUsage(b)) return b;
    }
    if (type === 3 && a === 0) return CONSUMER_TO_QMK.get(b | (c << 8));
    if (type === 1) for (const [code, bytes] of MOUSE) if (bytes[0] === a && bytes[1] === b && bytes[2] === c) return code;
  }

  toKeycode(entry: KeyEntry, layer: KeymapLayer): number {
    const code = this.standard(entry, layer);
    if (code !== undefined) return code;
    const index = this.entries.findIndex((e) => sameEntry(e, entry));
    // learn() saw every entry of a read layer; an unseen one can only come from an import.
    return index >= 0 ? KEYCHRON_FIRST + index : KC_NO;
  }

  /** The entry for a keycode, or undefined when this board cannot store it (on that layer). */
  toEntry(code: number, layer: KeymapLayer): KeyEntry | undefined {
    if (code === KC_NO) return layer === 'base' ? [0, 0, 0, 0] : undefined;
    if (code === TRANSPARENT) return layer === 'fn' ? [0, 0, 0, 0] : undefined;
    if (isPlainUsage(code)) return [0, 0, code, 0];
    const usage = CONSUMER.get(code);
    if (usage !== undefined) return [3, 0, usage & 0xff, usage >> 8];
    const mouse = MOUSE.get(code);
    if (mouse) return [1, ...mouse];
    return this.entries[code - KEYCHRON_FIRST];
  }
}
