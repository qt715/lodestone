/**
 * RongYuan macro blobs: 256 bytes per slot. A u16 little-endian repeat count, then events that each carry the delay
 * that follows them, then four zero bytes.
 * - key or mouse button: [code, pressed << 7 | delay] for delays 1-127 ms, else [code, pressed << 7, delay u16 LE]
 *   (a zero low field marks the long form, so a 0 ms delay takes it too)
 * - mouse move: [0xF9, delay ms, dx i8, dy i8]
 * Key codes are HID keyboard usages 0x04-0xEF; mouse buttons are 0xF0-0xF4 (left, right, middle, back, forward).
 * Checked against the two demo macros a NJ98-CP V4S ships with.
 */
import { MACRO_BYTES } from './royuan';

export type MacroEvent =
  | { kind: 'key'; usage: number; pressed: boolean; delay: number }
  | { kind: 'button'; button: number; pressed: boolean; delay: number }
  | { kind: 'move'; dx: number; dy: number; delay: number };

export interface Macro {
  /** How often the events play when the macro runs once (binding mode "repeat"). */
  repeat: number;
  events: MacroEvent[];
}

/** How a key bound to a macro runs it: keymap entry [9, mode, slot, 0]. */
export enum MacroMode {
  /** Play the macro `repeat` times per press. */
  Repeat = 0,
  /** Loop until the key is pressed again. */
  Toggle = 1,
  /** Loop while the key is held. */
  Hold = 2,
}

export const MACRO_ENTRY_TYPE = 9;
export const KEY_USAGE_MIN = 0x04;
export const KEY_USAGE_MAX = 0xef;
const BUTTON_BASE = 0xf0;
export const MOUSE_BUTTONS = ['Left', 'Right', 'Middle', 'Back', 'Forward'] as const;
const MOVE = 0xf9;
export const MAX_DELAY = 0xffff;
export const MAX_MOVE_DELAY = 0xff;
const HEADER = 2;
const TERMINATOR = 4;
/** Bytes left for events. */
export const MACRO_CAPACITY = MACRO_BYTES - HEADER - TERMINATOR;

export function eventSize(event: MacroEvent): number {
  if (event.kind === 'move') return 4;
  return event.delay >= 1 && event.delay <= 127 ? 2 : 4;
}

export const macroSize = (macro: Macro): number => macro.events.reduce((size, event) => size + eventSize(event), 0);

export function encodeMacro(macro: Macro): Uint8Array {
  const blob = new Uint8Array(MACRO_BYTES);
  if (macroSize(macro) > MACRO_CAPACITY)
    throw new RangeError(`the macro needs ${macroSize(macro) - MACRO_CAPACITY} bytes more than a slot holds`);
  blob[0] = macro.repeat & 0xff;
  blob[1] = (macro.repeat >> 8) & 0xff;
  let o = HEADER;
  for (const event of macro.events) {
    if (event.kind === 'move') {
      blob.set([MOVE, event.delay & 0xff, event.dx & 0xff, event.dy & 0xff], o);
      o += 4;
      continue;
    }
    const code = event.kind === 'key' ? event.usage : BUTTON_BASE + event.button;
    if (event.kind === 'key' && (code < KEY_USAGE_MIN || code > KEY_USAGE_MAX))
      throw new RangeError(`key usage 0x${code.toString(16)} cannot be recorded`);
    if (event.kind === 'button' && (event.button < 0 || event.button >= MOUSE_BUTTONS.length))
      throw new RangeError(`no mouse button ${event.button}`);
    const pressed = event.pressed ? 0x80 : 0;
    if (event.delay >= 1 && event.delay <= 127) {
      blob.set([code, pressed | event.delay], o);
      o += 2;
    } else {
      blob.set([code, pressed, event.delay & 0xff, (event.delay >> 8) & 0xff], o);
      o += 4;
    }
  }
  return blob;
}

/** Stops at the terminator, the end of the slot, or the first byte that is no event (an unwritten slot reads as zeros or 0xFF). */
export function decodeMacro(blob: Uint8Array): Macro {
  const repeat = blob[0] | (blob[1] << 8);
  const events: MacroEvent[] = [];
  let i = HEADER;
  while (i + 1 < blob.length) {
    const code = blob[i];
    if (code === MOVE) {
      if (i + 3 >= blob.length) break;
      events.push({ kind: 'move', delay: blob[i + 1], dx: (blob[i + 2] << 24) >> 24, dy: (blob[i + 3] << 24) >> 24 });
      i += 4;
      continue;
    }
    const isKey = code >= KEY_USAGE_MIN && code <= KEY_USAGE_MAX;
    const isButton = code >= BUTTON_BASE && code < BUTTON_BASE + MOUSE_BUTTONS.length;
    if (!isKey && !isButton) break;
    const pressed = (blob[i + 1] & 0x80) !== 0;
    let delay = blob[i + 1] & 0x7f;
    if (delay) i += 2;
    else {
      if (i + 3 >= blob.length) break;
      delay = blob[i + 2] | (blob[i + 3] << 8);
      i += 4;
    }
    events.push(isKey ? { kind: 'key', usage: code, pressed, delay } : { kind: 'button', button: code - BUTTON_BASE, pressed, delay });
  }
  // An unwritten slot reads as zeros and an erased one as 0xFF throughout; both mean "play once". An empty macro
  // Lodestone wrote has its terminator at byte 2, so its repeat count survives.
  const blank = events.length === 0 && (repeat === 0 || (repeat === 0xffff && blob[2] === 0xff));
  return { repeat: blank ? 1 : repeat, events };
}
