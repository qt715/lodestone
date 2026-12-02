import { describe, expect, test } from 'bun:test';
import { parseKle } from '../../device/layout';
import { qmkKeycodes } from '../../keycodes/generated';
import { indexByKeycode, isModifierCode, keycodesForCode, keysForCode, PressGesture, PRESS_WINDOW_MS, tapKeycode } from './physical';

const nameOf = new Map(qmkKeycodes.map(([code, name]) => [code, name]));
const names = (code: string) => keycodesForCode(code).map((kc) => nameOf.get(kc));

describe('keycodesForCode', () => {
  test.each([
    ['KeyA', 'KC_A'],
    ['KeyZ', 'KC_Z'],
    ['Digit1', 'KC_1'],
    ['Digit9', 'KC_9'],
    ['Digit0', 'KC_0'],
    ['F1', 'KC_F1'],
    ['F12', 'KC_F12'],
    ['F13', 'KC_F13'],
    ['F24', 'KC_F24'],
    ['Escape', 'KC_ESCAPE'],
    ['Backquote', 'KC_GRAVE'],
    ['Quote', 'KC_QUOTE'],
    ['Space', 'KC_SPACE'],
    ['CapsLock', 'KC_CAPS_LOCK'],
    ['IntlBackslash', 'KC_NONUS_BACKSLASH'],
    ['ContextMenu', 'KC_APPLICATION'],
    ['PrintScreen', 'KC_PRINT_SCREEN'],
    ['Insert', 'KC_INSERT'],
    ['PageDown', 'KC_PAGE_DOWN'],
    ['ArrowUp', 'KC_UP'],
    ['ArrowLeft', 'KC_LEFT'],
    ['NumLock', 'KC_NUM_LOCK'],
    ['Numpad0', 'KC_KP_0'],
    ['Numpad1', 'KC_KP_1'],
    ['Numpad9', 'KC_KP_9'],
    ['NumpadEnter', 'KC_KP_ENTER'],
    ['NumpadDecimal', 'KC_KP_DOT'],
    ['NumpadAdd', 'KC_KP_PLUS'],
    ['ControlLeft', 'KC_LEFT_CTRL'],
    ['ShiftRight', 'KC_RIGHT_SHIFT'],
    ['AltRight', 'KC_RIGHT_ALT'],
    ['MetaLeft', 'KC_LEFT_GUI'],
    ['OSRight', 'KC_RIGHT_GUI'],
    ['AudioVolumeUp', 'KC_AUDIO_VOL_UP'],
    ['MediaPlayPause', 'KC_MEDIA_PLAY_PAUSE'],
  ])('%s types %s', (code, name) => {
    expect(names(code)).toEqual([name]);
  });

  test('Backslash also stands for the ISO #~ key, which the OS reports the same way', () => {
    expect(names('Backslash')).toEqual(['KC_BACKSLASH', 'KC_NONUS_HASH']);
  });

  test('unknown codes and object prototype names map to nothing', () => {
    for (const code of ['', 'Fn', 'F25', 'F0', 'KeyAA', 'constructor', 'toString', '__proto__']) expect(keycodesForCode(code)).toEqual([]);
  });

  test('modifier detection', () => {
    expect(isModifierCode('ShiftLeft')).toBe(true);
    expect(isModifierCode('KeyA')).toBe(false);
    expect(isModifierCode('hasOwnProperty')).toBe(false);
  });
});

test('tapKeycode looks through modded keys, mod-taps and layer-taps', () => {
  expect(tapKeycode(0x0004)).toBe(0x04);
  expect(tapKeycode(0x0104)).toBe(0x04); // LCTL(KC_A)
  expect(tapKeycode(0x2204)).toBe(0x04); // MT(MOD_LSFT, KC_A)
  expect(tapKeycode(0x412c)).toBe(0x2c); // LT(1, KC_SPC)
  expect(tapKeycode(0x5221)).toBeUndefined(); // MO(1)
});

test('a press selects every key typing that keycode, layer-taps included', () => {
  // Split board: two thumb keys both type Space (one through LT), plus an A and a MO(1).
  const keys = parseKle([['0,0', '0,1', '0,2', '0,3']]);
  const codes: Record<string, number> = { '0,0': 0x04, '0,1': 0x2c, '0,2': 0x412c, '0,3': 0x5221 };
  const index = indexByKeycode(keys, (key) => codes[`${key.row},${key.col}`]);
  expect(keysForCode(index, 'Space')).toEqual(['0,1', '0,2']);
  expect(keysForCode(index, 'KeyA')).toEqual(['0,0']);
  expect(keysForCode(index, 'KeyB')).toEqual([]);
  expect([...index.keys()].sort()).toEqual([0x04, 0x2c]);
});

describe('PressGesture', () => {
  const later = PRESS_WINDOW_MS + 1;

  test('quick presses build up, a pause starts over', () => {
    const g = new PressGesture();
    expect(g.press('KeyW', 0, false)).toBe('replace');
    g.release('KeyW');
    expect(g.press('KeyA', 100, false)).toBe('add');
    g.release('KeyA');
    expect(g.press('KeyS', 100 + later, false)).toBe('replace');
  });

  test('a key still held keeps the selection building however long it takes', () => {
    const g = new PressGesture();
    g.press('KeyW', 0, false);
    expect(g.press('KeyD', 5000, false)).toBe('add');
  });

  test('Shift held adds after a pause and never selects Shift itself', () => {
    const g = new PressGesture();
    g.press('KeyW', 0, false);
    g.release('KeyW');
    g.modifierDown('ShiftLeft');
    expect(g.press('KeyD', later, true)).toBe('add');
    g.release('KeyD');
    expect(g.modifierUp('ShiftLeft', later + 50)).toBeUndefined();
  });

  test('a modifier tapped alone selects itself', () => {
    const g = new PressGesture();
    g.modifierDown('ControlLeft');
    expect(g.modifierUp('ControlLeft', 80)).toBe('replace');
  });

  test('modifier chords, clicks and focus loss cancel a pending tap', () => {
    const g = new PressGesture();
    g.modifierDown('ControlLeft');
    g.modifierDown('ShiftLeft');
    expect(g.modifierUp('ShiftLeft', 10)).toBeUndefined();
    expect(g.modifierUp('ControlLeft', 20)).toBeUndefined();

    g.modifierDown('ShiftLeft');
    g.cancel();
    expect(g.modifierUp('ShiftLeft', 30)).toBeUndefined();

    g.press('KeyW', 0, false);
    g.reset();
    expect(g.press('KeyA', 10 + later, false)).toBe('replace');
  });
});
