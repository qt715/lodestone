import { expect, test } from 'bun:test';
import { decodeMacro, encodeMacro, type Macro } from '../../../protocol/royuan-macros';
import { isKeyboardUsage, KeyRecording, sameMacro, usageOfCode } from './recording';

test('DOM physical codes map to the correct HID usages instead of QMK media aliases', () => {
  for (const [code, usage] of Object.entries({
    KeyA: 0x04,
    KeyZ: 0x1d,
    Digit1: 0x1e,
    Digit0: 0x27,
    BracketRight: 0x30,
    IntlBackslash: 0x64,
    Backquote: 0x35,
    F1: 0x3a,
    F12: 0x45,
    F13: 0x68,
    F24: 0x73,
    ArrowUp: 0x52,
    PageDown: 0x4e,
    Home: 0x4a,
    NumpadEnter: 0x58,
    Numpad1: 0x59,
    Numpad0: 0x62,
    NumpadDecimal: 0x63,
    ControlLeft: 0xe0,
    ControlRight: 0xe4,
    ShiftRight: 0xe5,
    AltRight: 0xe6,
    MetaRight: 0xe7,
  })) {
    expect(usageOfCode(code)).toBe(usage);
    expect(isKeyboardUsage(usage)).toBe(true);
  }
  expect(usageOfCode('MediaPlayPause')).toBeUndefined();
  expect(usageOfCode('Unidentified')).toBeUndefined();
  expect([0, 1, 0xa5, 0xa8, 0xd1, 0xe8, 0xef, 0xf0].filter(isKeyboardUsage)).toEqual([]);
});

test('recording preserves overlapping keys and attaches elapsed waits to the previous event', () => {
  const recorder = new KeyRecording();
  recorder.record('ShiftLeft', true, false, 100);
  recorder.record('KeyA', true, false, 120);
  recorder.record('KeyA', true, true, 125);
  recorder.record('KeyA', true, false, 126); // duplicate down without repeat flag
  recorder.record('Unidentified', true, false, 150);
  recorder.record('KeyB', false, false, 160); // key held before recording started
  recorder.record('KeyA', false, false, 190);
  const events = recorder.finish(205); // Stop clicked while Shift is still held
  expect(events).toEqual([
    { kind: 'key', usage: 0xe1, pressed: true, delay: 20 },
    { kind: 'key', usage: 0x04, pressed: true, delay: 70 },
    { kind: 'key', usage: 0x04, pressed: false, delay: 15 },
    { kind: 'key', usage: 0xe1, pressed: false, delay: 0 },
  ]);
});

test('fixed delay replaces both held and idle times, including the last release', () => {
  const recorder = new KeyRecording(0);
  recorder.record('NumpadEnter', true, false, 100);
  recorder.record('NumpadEnter', false, false, 300);
  expect(recorder.finish(800)).toEqual([
    { kind: 'key', usage: 0x58, pressed: true, delay: 0 },
    { kind: 'key', usage: 0x58, pressed: false, delay: 0 },
  ]);
});

test('long gaps saturate at the 16-bit delay limit and encode without wrapping', () => {
  const recorder = new KeyRecording();
  recorder.record('Escape', true, false, 5);
  recorder.record('Escape', false, false, 100_000);
  const original = { repeat: 65535, events: recorder.finish(100_005) };
  expect(original.events[0].delay).toBe(65535);
  expect(sameMacro(decodeMacro(encodeMacro(original)), original)).toBe(true);
});

test('confirmation compares all event fields regardless of object field order', () => {
  const macro: Macro = {
    repeat: 5,
    events: [
      { kind: 'button', pressed: false, button: 3, delay: 800 },
      { kind: 'move', dx: -127, dy: 127, delay: 255 },
    ],
  };
  expect(sameMacro(macro, decodeMacro(encodeMacro(macro)))).toBe(true);
  expect(sameMacro(macro, { ...macro, repeat: 6 })).toBe(false);
  expect(sameMacro(macro, { ...macro, events: [macro.events[0], { kind: 'move', dx: -126, dy: 127, delay: 255 }] })).toBe(false);
  expect(sameMacro(macro, { ...macro, events: [...macro.events].reverse() })).toBe(false);
});
