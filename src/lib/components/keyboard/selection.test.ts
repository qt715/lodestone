import { expect, test } from 'bun:test';
import { keyId, parseKle, type LayoutKey } from '../../device/layout';
import { arrows, byMatrixRow, combine, invert, letters, selectAll, visualRows, wasd } from './selection';

// Two rows of a split half and a thumb cluster turned 25° below them.
const keys = parseKle([
  ['0,0', '0,1', '0,2'],
  ['1,0', '1,1', '1,2'],
  [{ r: 25, rx: 3, ry: 3, y: -1 }, '2,0', '2,1'],
]);

test('combine: replace, add, toggle and subtract', () => {
  const base = new Set(['a', 'b']);
  expect([...combine(base, ['c'], 'replace')]).toEqual(['c']);
  expect([...combine(base, ['b', 'c'], 'add')].sort()).toEqual(['a', 'b', 'c']);
  expect([...combine(base, ['b', 'c'], 'toggle')].sort()).toEqual(['a', 'c']);
  expect([...combine(base, ['b', 'c'], 'subtract')]).toEqual(['a']);
  expect([...base]).toEqual(['a', 'b']);
});

test('all, invert and matrix rows', () => {
  expect(selectAll(keys).size).toBe(8);
  expect([...invert(keys, new Set(['0,0', '1,0', '2,0', '2,1']))].sort()).toEqual(['0,1', '0,2', '1,1', '1,2']);
  expect([...byMatrixRow(keys, 2)]).toEqual(['2,0', '2,1']);
});

test('visual rows run top to bottom and keep a rotated cluster together', () => {
  expect(visualRows(keys).map((row) => [...row].sort())).toEqual([
    ['0,0', '0,1', '0,2'],
    ['1,0', '1,1', '1,2'],
    ['2,0', '2,1'],
  ]);
});

test('keycode selections see through mod-taps and layer-taps', () => {
  const codes: Record<string, number> = {
    '0,0': 0x1a, // W
    '0,1': 0x2204, // MT(MOD_LSFT, KC_A)
    '0,2': 0x16, // S
    '1,0': 0x07, // D
    '1,1': 0x1e, // 1
    '1,2': 0x52, // Up
    '2,0': 0x412c, // LT(1, Space)
    '2,1': 0x5221, // MO(1)
  };
  const keycodeOf = (key: LayoutKey) => codes[keyId(key)];
  expect([...letters(keys, keycodeOf)].sort()).toEqual(['0,0', '0,1', '0,2', '1,0']);
  expect([...wasd(keys, keycodeOf)].sort()).toEqual(['0,0', '0,1', '0,2', '1,0']);
  expect([...arrows(keys, keycodeOf)]).toEqual(['1,2']);
});
