import { expect, test } from 'bun:test';
import { keyId, parseKle, type LayoutKey } from '../../device/layout';
import { keyAt, keyCenter, keysInRect, rectFrom, rectHitsKey } from './geometry';

const key = (over: Partial<LayoutKey> = {}): LayoutKey => ({
  row: 0,
  col: 0,
  x: 0,
  y: 0,
  w: 1,
  h: 1,
  r: 0,
  rx: 0,
  ry: 0,
  color: '',
  ...over,
});

test('marquee over a plain key: overlap hits, the gap between caps does not', () => {
  const k = key({ x: 2, y: 1 });
  expect(rectHitsKey(rectFrom([2.8, 1.8], [3.5, 2.5]), k)).toBe(true);
  expect(rectHitsKey(rectFrom([3.0, 0], [3.02, 4]), k)).toBe(false);
  expect(rectHitsKey(rectFrom([0, 0], [2.02, 4]), k)).toBe(false);
});

test('marquee over a rotated key follows the drawn cap, not its bounding box', () => {
  // A 1u cap turned 45° around its centre is a diamond reaching from x ≈ -0.16 to 1.16.
  const diamond = key({ r: 45, rx: 0.5, ry: 0.5 });
  expect(rectHitsKey(rectFrom([0, 0], [0.12, 0.12]), diamond)).toBe(false);
  expect(rectHitsKey(rectFrom([-0.2, 0.45], [-0.1, 0.55]), diamond)).toBe(true);
  expect(rectHitsKey(rectFrom([0.4, 0.4], [0.6, 0.6]), diamond)).toBe(true);
});

test('a box around a rotated split thumb cluster selects just that cluster', () => {
  // Left half: two finger keys; thumb keys turned 25° around (5, 3), like an ErgoDox.
  const keys = parseKle([
    ['0,0', '0,1'],
    [{ r: 25, rx: 5, ry: 3, y: -1 }, '1,0', '1,1'],
  ]);
  const thumbs = keys.filter((k) => k.r).map(keyCenter);
  const xs = thumbs.map(([x]) => x);
  const ys = thumbs.map(([, y]) => y);
  const hits = keysInRect(keys, rectFrom([Math.min(...xs), Math.min(...ys)], [Math.max(...xs), Math.max(...ys)])).map(keyId);
  expect(hits).toEqual(['1,0', '1,1']);
  expect(keysInRect(keys, rectFrom([0, 0], [2, 1])).map(keyId)).toEqual(['0,0', '0,1']);
});

test('keyAt finds the rotated cap under a point and nothing in the gaps', () => {
  const keys = parseKle([[{ r: 30, rx: 0, ry: 0 }, '0,0', '0,1']]);
  for (const k of keys) expect(keyAt(keys, keyCenter(k))).toBe(k);
  // (1, 0) is the shared edge of the unrotated keys; rotated, it lies in the gap between the caps.
  const rad = (30 * Math.PI) / 180;
  expect(keyAt(keys, [Math.cos(rad), Math.sin(rad)])).toBeUndefined();
  expect(keyAt(keys, [-1, -1])).toBeUndefined();
});
