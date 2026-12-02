import { keyId, type LayoutKey } from '../../device/layout';
import { decodeComposite } from '../../keycodes';

/**
 * QMK basic keycodes (HID keyboard usages) for each `KeyboardEvent.code`. Some codes stand for
 * more than one keycode because the OS reports both keys the same way (ANSI `\|` and ISO `#~`).
 */
const named: Readonly<Record<string, readonly number[]>> = {
  Enter: [0x28],
  Escape: [0x29],
  Backspace: [0x2a],
  Tab: [0x2b],
  Space: [0x2c],
  Minus: [0x2d],
  Equal: [0x2e],
  BracketLeft: [0x2f],
  BracketRight: [0x30],
  Backslash: [0x31, 0x32],
  IntlHash: [0x32],
  Semicolon: [0x33],
  Quote: [0x34],
  Backquote: [0x35],
  Comma: [0x36],
  Period: [0x37],
  Slash: [0x38],
  CapsLock: [0x39],
  PrintScreen: [0x46],
  ScrollLock: [0x47],
  Pause: [0x48],
  Insert: [0x49],
  Home: [0x4a],
  PageUp: [0x4b],
  Delete: [0x4c],
  End: [0x4d],
  PageDown: [0x4e],
  ArrowRight: [0x4f],
  ArrowLeft: [0x50],
  ArrowDown: [0x51],
  ArrowUp: [0x52],
  NumLock: [0x53],
  NumpadDivide: [0x54],
  NumpadMultiply: [0x55],
  NumpadSubtract: [0x56],
  NumpadAdd: [0x57],
  NumpadEnter: [0x58],
  NumpadDecimal: [0x63],
  IntlBackslash: [0x64],
  ContextMenu: [0x65],
  Power: [0x66],
  NumpadEqual: [0x67],
  NumpadComma: [0x85],
  IntlRo: [0x87],
  KanaMode: [0x88],
  IntlYen: [0x89],
  Convert: [0x8a],
  NonConvert: [0x8b],
  Lang1: [0x90],
  Lang2: [0x91],
  AudioVolumeMute: [0xa8],
  VolumeMute: [0xa8],
  AudioVolumeUp: [0xa9],
  VolumeUp: [0xa9],
  AudioVolumeDown: [0xaa],
  VolumeDown: [0xaa],
  MediaTrackNext: [0xab],
  MediaTrackPrevious: [0xac],
  MediaStop: [0xad],
  MediaPlayPause: [0xae],
  ControlLeft: [0xe0],
  ShiftLeft: [0xe1],
  AltLeft: [0xe2],
  MetaLeft: [0xe3],
  OSLeft: [0xe3],
  ControlRight: [0xe4],
  ShiftRight: [0xe5],
  AltRight: [0xe6],
  MetaRight: [0xe7],
  OSRight: [0xe7],
};

/** QMK basic keycodes a physical key press (`KeyboardEvent.code`) can come from; empty when unknown. */
export function keycodesForCode(code: string): readonly number[] {
  if (Object.hasOwn(named, code)) return named[code];
  let match = /^Key([A-Z])$/.exec(code);
  if (match) return [0x04 + match[1].charCodeAt(0) - 65];
  match = /^Digit(\d)$/.exec(code);
  if (match) return [match[1] === '0' ? 0x27 : 0x1d + Number(match[1])];
  match = /^Numpad(\d)$/.exec(code);
  if (match) return [match[1] === '0' ? 0x62 : 0x58 + Number(match[1])];
  match = /^F(\d{1,2})$/.exec(code);
  const f = match ? Number(match[1]) : 0;
  if (f >= 1 && f <= 12) return [0x39 + f];
  if (f >= 13 && f <= 24) return [0x5b + f];
  return [];
}

/** Codes of the modifier keys; tapped alone they select themselves, held they change the gesture. */
const modifiers: Readonly<Record<string, true>> = {
  ControlLeft: true,
  ControlRight: true,
  ShiftLeft: true,
  ShiftRight: true,
  AltLeft: true,
  AltRight: true,
  MetaLeft: true,
  MetaRight: true,
  OSLeft: true,
  OSRight: true,
};

export const isModifierCode = (code: string): boolean => Object.hasOwn(modifiers, code);

/**
 * The basic keycode a key sends when tapped: the keycode itself, or the tap key of a modded key,
 * mod-tap or layer-tap (`LCTL(KC_A)`, `MT(MOD_LSFT, KC_A)`, `LT(1, KC_SPC)` all type through KC_xx).
 */
export function tapKeycode(code: number): number | undefined {
  if (code <= 0xff) return code;
  const action = decodeComposite(code);
  return action && 'key' in action ? action.key : undefined;
}

/** Ids of the keys that type each tap keycode, in layout order. */
export function indexByKeycode(keys: readonly LayoutKey[], keycodeOf: (key: LayoutKey) => number | undefined): Map<number, string[]> {
  const index = new Map<number, string[]>();
  for (const key of keys) {
    const code = keycodeOf(key);
    const tap = code === undefined ? undefined : tapKeycode(code);
    if (tap === undefined || tap < 0x04) continue;
    const ids = index.get(tap);
    if (ids) ids.push(keyId(key));
    else index.set(tap, [keyId(key)]);
  }
  return index;
}

/** Ids of the keys a physical key press (`KeyboardEvent.code`) stands for. */
export function keysForCode(index: ReadonlyMap<number, readonly string[]>, code: string): string[] {
  return keycodesForCode(code).flatMap((keycode) => index.get(keycode) ?? []);
}

/** Presses closer together than this build one multi-key selection. */
export const PRESS_WINDOW_MS = 600;

/**
 * Turns physical key presses into selection steps. A press starts a new selection unless it comes
 * within {@link PRESS_WINDOW_MS} of the previous one, while another selected key is still held, or
 * with Shift held; then it adds. A modifier selects itself only when tapped alone (released with
 * no other key or click in between), so holding Shift to add, or Ctrl+C, never selects Shift or Ctrl.
 */
export class PressGesture {
  private held = new Set<string>();
  private last = -Infinity;
  private tap: string | undefined;

  constructor(private readonly window = PRESS_WINDOW_MS) {}

  private step(now: number, shift: boolean): 'replace' | 'add' {
    const how = shift || this.held.size > 0 || now - this.last < this.window ? 'add' : 'replace';
    this.last = now;
    return how;
  }

  /** A non-modifier key that selects keys went down (not a repeat). */
  press(code: string, now: number, shift: boolean): 'replace' | 'add' {
    this.tap = undefined;
    const how = this.step(now, shift);
    this.held.add(code);
    return how;
  }

  release(code: string): void {
    this.held.delete(code);
  }

  modifierDown(code: string): void {
    // A second modifier makes it a shortcut chord such as Ctrl+Shift, not a tap.
    this.tap = this.tap === undefined ? code : undefined;
  }

  /** A modifier came up: how its tap applies, or undefined when it was held for something else. */
  modifierUp(code: string, now: number): 'replace' | 'add' | undefined {
    if (this.tap !== code) return;
    this.tap = undefined;
    return this.step(now, false);
  }

  /** A click, shortcut or other input interrupted a pending modifier tap. */
  cancel(): void {
    this.tap = undefined;
  }

  /** Focus left the window: key-up events for held keys will not arrive. */
  reset(): void {
    this.held.clear();
    this.tap = undefined;
    this.last = -Infinity;
  }
}
