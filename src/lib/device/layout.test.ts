import { expect, test } from 'bun:test';
import { BUNDLED_DEFINITIONS, bounds, findDefinition, keyId, layoutKeys, loadDefinition, parseKle } from './layout';

test('every bundled definition maps each drawn key to a unique in-range matrix position', () => {
  for (const d of BUNDLED_DEFINITIONS) {
    const ids = new Set(d.keys.map((k) => `${k.row},${k.col}`));
    expect(ids.size).toBe(d.keys.length);
    for (const k of d.keys) {
      expect(k.row).toBeLessThan(d.rows);
      expect(k.col).toBeLessThan(d.cols);
    }
  }
});

test('knob keys carry their encoder index', () => {
  const q1 = findDefinition(0x3434, 0x0b10)!;
  expect(q1.keys.find((k) => k.encoder === 0)).toMatchObject({ row: 0, col: 14 });
});

test('rotation clusters follow kle-serial: rx/ry reset the cursor and new rows return to rx', () => {
  // A 2-key thumb cluster rotated 25° around (5, 3), the shape of an ErgoDox-style split.
  const keys = parseKle([['0,0'], [{ r: 25, rx: 5, ry: 3, y: -1 }, '1,0', '1,1'], ['2,0']]);
  expect(keys.map(({ row, col, x, y, r, rx, ry }) => ({ row, col, x, y, r, rx, ry }))).toEqual([
    { row: 0, col: 0, x: 0, y: 0, r: 0, rx: 0, ry: 0 },
    { row: 1, col: 0, x: 5, y: 2, r: 25, rx: 5, ry: 3 },
    { row: 1, col: 1, x: 6, y: 2, r: 25, rx: 5, ry: 3 },
    { row: 2, col: 0, x: 5, y: 3, r: 25, rx: 5, ry: 3 },
  ]);
});

test('bounding box includes rotated corners', () => {
  const { minX, minY, width, height } = bounds(parseKle([[{ r: 90, rx: 0, ry: 0 }, '0,0']]));
  // A 1u key rotated 90° clockwise about the origin spans x -1..0, y 0..1.
  expect(minX).toBeCloseTo(-1);
  expect(minY).toBeCloseTo(0);
  expect(width).toBeCloseTo(1);
  expect(height).toBeCloseTo(1);
});

test('layout options: default choice drawn, other choices moved onto it like VIA does', () => {
  // Group 0: choice 0 is a 2u backspace at x=13, choice 1 two 1u keys drawn off-board at x=16.
  const all = parseKle([['0,0', { x: 12, w: 2 }, '0,13\n\n\n0,0', { x: 1 }, '0,13\n\n\n0,1', '0,14\n\n\n0,1']]);
  expect(layoutKeys(all).map((k) => [k.col, k.x])).toEqual([
    [0, 0],
    [13, 13],
  ]);
  expect(layoutKeys(all, [1]).map((k) => [k.col, k.x])).toEqual([
    [0, 0],
    [13, 13],
    [14, 14],
  ]);
});

test('knobs without a switch get an encoder id, knobs with one keep their matrix id', () => {
  const keys = parseKle([['\n\n\n\n\n\n\n\n\ne1', '2,3\n\n\n\n\n\n\n\n\ne0']]);
  expect(keys.map(keyId)).toEqual(['e1', '2,3']);
});

test('rejects JSON that is not a VIA definition', () => {
  expect(() => loadDefinition({ name: 'x' } as never, 'imported')).toThrow('not a VIA keyboard definition');
});
