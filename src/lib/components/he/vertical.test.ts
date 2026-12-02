import { describe, expect, test } from 'bun:test';
import { FULL_TRAVEL } from '../../protocol/analog';
import { fromDisplay, rulerTicks, stepFor, toDisplayText, unitsToY, yToUnits } from './vertical';

describe('track geometry', () => {
  test('0 mm is the top and the full travel the bottom', () => {
    expect(unitsToY(0, 240)).toBe(0);
    expect(unitsToY(FULL_TRAVEL, 240)).toBe(240);
    expect(unitsToY(12, 240)).toBe(72);
  });

  test('pixels map back to whole 0.1 mm steps within the handle limits', () => {
    expect(yToUnits(72, 240, 1, 39)).toBe(12);
    expect(yToUnits(74.9, 240, 1, 39)).toBe(12);
    expect(yToUnits(75.1, 240, 1, 39)).toBe(13);
    // Dragging past either end stops at the limits, not at 0 or 4.0 mm.
    expect(yToUnits(-30, 240, 1, 39)).toBe(1);
    expect(yToUnits(400, 240, 1, 39)).toBe(39);
  });

  test('value → pixel → value round-trips every step', () => {
    for (let u = 1; u <= 39; u++) expect(yToUnits(unitsToY(u, 233), 233, 1, 39)).toBe(u);
  });
});

describe('keyboard steps', () => {
  test('keys move the handle the way they point: down is deeper', () => {
    expect(stepFor('ArrowDown', 20, 1, 39)).toBe(21);
    expect(stepFor('ArrowUp', 20, 1, 39)).toBe(19);
    expect(stepFor('PageDown', 20, 1, 39)).toBe(30);
    expect(stepFor('PageUp', 20, 1, 39)).toBe(10);
    expect(stepFor('Home', 20, 1, 39)).toBe(1);
    expect(stepFor('End', 20, 1, 39)).toBe(39);
  });

  test('steps stop at the limits and other keys are ignored', () => {
    expect(stepFor('PageDown', 35, 1, 39)).toBe(39);
    expect(stepFor('ArrowUp', 1, 1, 39)).toBe(1);
    expect(stepFor('Enter', 20, 1, 39)).toBeUndefined();
  });
});

describe('display units', () => {
  test('millimetres', () => {
    expect(toDisplayText(12, 'mm')).toBe('1.2');
    expect(fromDisplay(1.2, 'mm', 1, 39)).toBe(12);
    expect(fromDisplay(0.04, 'mm', 1, 39)).toBe(1);
    expect(fromDisplay(9, 'mm', 1, 39)).toBe(39);
  });

  test('percent of the full travel', () => {
    expect(toDisplayText(12, 'percent')).toBe('30');
    expect(toDisplayText(1, 'percent')).toBe('2.5');
    expect(fromDisplay(30, 'percent', 1, 39)).toBe(12);
    expect(fromDisplay(2.5, 'percent', 1, 39)).toBe(1);
    expect(fromDisplay(100, 'percent', 1, 40)).toBe(40);
  });

  test('non-numbers are rejected', () => {
    expect(fromDisplay(Number.NaN, 'mm', 1, 39)).toBeUndefined();
  });

  test('ruler labels each millimetre in the chosen unit', () => {
    const labels = (unit: 'mm' | 'percent') => rulerTicks(unit).flatMap((t) => (t.label === undefined ? [] : [[t.units, t.label]]));
    expect(labels('mm')).toEqual([
      [0, '0'],
      [10, '1'],
      [20, '2'],
      [30, '3'],
      [40, '4'],
    ]);
    expect(labels('percent').map(([, l]) => l)).toEqual(['0', '25', '50', '75', '100']);
    expect(rulerTicks('mm')).toHaveLength(FULL_TRAVEL + 1);
  });
});
