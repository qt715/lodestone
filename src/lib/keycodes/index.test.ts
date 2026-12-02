import { expect, test } from 'bun:test';
import { DEMO_DEFINITION } from '../device/layout';
import { decodeComposite, keycodeLabel, parseKeycode } from './index';

test('layer functions use the fork’s QMK bases and argument masks', () => {
  for (const [label, code] of [
    ['TO(31)', 0x521f],
    ['MO(1)', 0x5221],
    ['DF(7)', 0x5247],
    ['TG(4)', 0x5264],
    ['OSL(3)', 0x5283],
    ['TT(7)', 0x52c7],
    ['PDF(2)', 0x52e2],
    ['LT1(Space)', 0x412c],
    ['LM15(RALT)', 0x51f4],
  ] as const) {
    expect(keycodeLabel(code)).toBe(label);
    expect(parseKeycode(label)).toBe(code);
  }
  expect(parseKeycode('LT(1, KC_SPC)')).toBe(0x412c);
  expect(parseKeycode('LT(16, KC_SPC)')).toBeUndefined();
  expect(parseKeycode('MO(32)')).toBeUndefined();
  expect(decodeComposite(0x5300)).toBeUndefined();
});

test('mod-tap, one-shot and modified keys preserve the QMK right-side bit', () => {
  expect(decodeComposite(0x3304)).toEqual({ kind: 'MT', mods: 0x13, key: 0x04 });
  expect(keycodeLabel(0x3304)).toBe('MT(RCTL+RSFT,A)');
  expect(parseKeycode('MT(MOD_RCTL | MOD_RSFT, KC_A)')).toBe(0x3304);
  expect(parseKeycode('LCTL_T(KC_ESC)')).toBe(0x2129);
  expect(parseKeycode('OSM(MOD_RGUI)')).toBe(0x52b8);
  expect(keycodeLabel(0x52b8)).toBe('OSM(RGUI)');
  expect(parseKeycode('LCTL(LSFT(KC_C))')).toBe(0x0306);
  expect(keycodeLabel(0x0306)).toBe('LCTL+LSFT(C)');
  expect(parseKeycode('MT(MOD_LCTL | MOD_RALT, KC_C)')).toBeUndefined();
  expect(parseKeycode('LT(2, LCTL(KC_X))')).toBeUndefined();
});

test('fork aliases and the VIA definition resolve to the same code as their keycaps', () => {
  const custom = DEMO_DEFINITION.customKeycodes;
  expect(parseKeycode('kc_esc')).toBe(0x29);
  expect(keycodeLabel(0x29)).toBe('Esc');
  expect(parseKeycode('UG_NEXT')).toBe(0x7821);
  expect(parseKeycode('RGB_MOD')).toBe(0x7821);
  expect(parseKeycode('QK_MACRO_15')).toBe(0x770f);
  expect(keycodeLabel(0x770f)).toBe('M15');
  expect(parseKeycode('Mission Control on macOS', custom)).toBe(0x7e04);
  expect(keycodeLabel(0x7e04, custom)).toBe('MCtl');
  expect(keycodeLabel(0xffff)).toBe('0xFFFF');
});
