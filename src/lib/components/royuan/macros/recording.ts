import { MAX_DELAY, type Macro, type MacroEvent } from '../../../protocol/royuan-macros';

type KeyEvent = Extract<MacroEvent, { kind: 'key' }>;

/** Only the QMK basic and modifier ranges share HID keyboard usage numbers. */
export const isKeyboardUsage = (code: number): boolean =>
  Number.isInteger(code) && ((code >= 0x04 && code <= 0xa4) || (code >= 0xe0 && code <= 0xe7));

const usages = new Map<string, number>([
  ['Enter', 0x28],
  ['Escape', 0x29],
  ['Backspace', 0x2a],
  ['Tab', 0x2b],
  ['Space', 0x2c],
  ['Minus', 0x2d],
  ['Equal', 0x2e],
  ['BracketLeft', 0x2f],
  ['BracketRight', 0x30],
  ['Backslash', 0x31],
  ['Semicolon', 0x33],
  ['Quote', 0x34],
  ['Backquote', 0x35],
  ['Comma', 0x36],
  ['Period', 0x37],
  ['Slash', 0x38],
  ['CapsLock', 0x39],
  ['PrintScreen', 0x46],
  ['ScrollLock', 0x47],
  ['Pause', 0x48],
  ['Insert', 0x49],
  ['Home', 0x4a],
  ['PageUp', 0x4b],
  ['Delete', 0x4c],
  ['End', 0x4d],
  ['PageDown', 0x4e],
  ['ArrowRight', 0x4f],
  ['ArrowLeft', 0x50],
  ['ArrowDown', 0x51],
  ['ArrowUp', 0x52],
  ['NumLock', 0x53],
  ['NumpadDivide', 0x54],
  ['NumpadMultiply', 0x55],
  ['NumpadSubtract', 0x56],
  ['NumpadAdd', 0x57],
  ['NumpadEnter', 0x58],
  ['Numpad0', 0x62],
  ['NumpadDecimal', 0x63],
  ['IntlBackslash', 0x64],
  ['ContextMenu', 0x65],
  ['NumpadEqual', 0x67],
  ['NumpadComma', 0x85],
  ['IntlRo', 0x87],
  ['KanaMode', 0x88],
  ['IntlYen', 0x89],
  ['Convert', 0x8a],
  ['NonConvert', 0x8b],
  ['Lang1', 0x90],
  ['Lang2', 0x91],
  ['Lang3', 0x92],
  ['Lang4', 0x93],
  ['Lang5', 0x94],
  ['ControlLeft', 0xe0],
  ['ShiftLeft', 0xe1],
  ['AltLeft', 0xe2],
  ['MetaLeft', 0xe3],
  ['ControlRight', 0xe4],
  ['ShiftRight', 0xe5],
  ['AltRight', 0xe6],
  ['MetaRight', 0xe7],
  ['Digit0', 0x27],
]);
for (let i = 0; i < 26; i++) usages.set(`Key${String.fromCharCode(65 + i)}`, i + 0x04);
for (let i = 1; i <= 9; i++) {
  usages.set(`Digit${i}`, i + 0x1d);
  usages.set(`Numpad${i}`, i + 0x58);
}
for (let i = 1; i <= 24; i++) usages.set(`F${i}`, i <= 12 ? i + 0x39 : i + 0x5b);

export const usageOfCode = (code: string): number | undefined => usages.get(code);

export function clampInteger(value: number, min: number, max: number, previous: number): number {
  return Number.isFinite(value) ? Math.max(min, Math.min(max, Math.round(value))) : previous;
}

export function sameMacro(a: Macro, b: Macro): boolean {
  return (
    a.repeat === b.repeat &&
    a.events.length === b.events.length &&
    a.events.every((event, i) => {
      const other = b.events[i];
      if (event.delay !== other.delay) return false;
      if (event.kind === 'key') return other.kind === 'key' && event.usage === other.usage && event.pressed === other.pressed;
      if (event.kind === 'button') return other.kind === 'button' && event.button === other.button && event.pressed === other.pressed;
      return other.kind === 'move' && event.dx === other.dx && event.dy === other.dy;
    })
  );
}

export class KeyRecording {
  readonly events: KeyEvent[] = [];
  private readonly held = new Set<number>();
  private lastTime = 0;

  constructor(private readonly fixedDelay?: number) {}

  private append(usage: number, pressed: boolean, time: number) {
    const i = this.events.length - 1;
    // The wire format stores the wait AFTER an action, not before the next one.
    if (i >= 0 && this.fixedDelay === undefined) {
      const delay = clampInteger(time - this.lastTime, 0, MAX_DELAY, 0);
      this.events[i] = { ...this.events[i], delay };
    }
    this.events.push({ kind: 'key', usage, pressed, delay: this.fixedDelay ?? 0 });
    this.lastTime = time;
  }

  record(code: string, pressed: boolean, repeat: boolean, time: number): boolean {
    const usage = usageOfCode(code);
    if (usage === undefined || (pressed && repeat) || this.held.has(usage) === pressed) return false;
    if (pressed) this.held.add(usage);
    else this.held.delete(usage);
    this.append(usage, pressed, time);
    return true;
  }

  finish(time: number): KeyEvent[] {
    // A key can still be held when Stop is clicked or the window loses focus.
    for (const usage of this.held) this.append(usage, false, time);
    this.held.clear();
    return this.events;
  }
}
