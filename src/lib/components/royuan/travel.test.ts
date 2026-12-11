import { expect, test } from 'bun:test';
import { MODE_RAPID_TRIGGER, PERFORMANCE_COLUMNS, SLOTS, SWITCH, type SwitchTable } from '../../protocol/royuan';
import {
  formatDepth,
  fromDisplay,
  mergeCalibrationProgress,
  patchTable,
  planWrites,
  RapidGuides,
  StreamGapDetector,
  summarize,
  toCounts,
} from './travel';

function fixture(): SwitchTable {
  const table = Object.fromEntries(PERFORMANCE_COLUMNS.map((column) => [column, new Uint16Array(SLOTS)])) as SwitchTable;
  table[SWITCH.ACTUATION].fill(200);
  table[SWITCH.RELEASE].fill(280);
  table[SWITCH.MODE][2] = 3 | MODE_RAPID_TRIGGER;
  return table;
}

test('hundredth millimetre edits round trip through millimetre and percent display', () => {
  expect(toCounts(3.3, 0.01)).toBe(330);
  expect(formatDepth(109, 0.01, 3.7, 'mm')).toBe('1.09');
  expect(fromDisplay(1.095, 0.01, 3.7, 'mm', 10, 330)).toBe(110);
  for (const count of [10, 109, 330]) {
    const pct = Number(formatDepth(count, 0.01, 3.7, 'percent'));
    expect(fromDisplay(pct, 0.01, 3.7, 'percent', 10, 330)).toBe(count);
  }
  expect(fromDisplay(7.1, 0.01, 3.7, 'mm', 10, 330)).toBe(330);
  expect(fromDisplay(NaN, 0.01, 3.7, 'mm', 10, 330)).toBeUndefined();
});

test('actuation and mode edits skip advanced keys and preserve all untouched columns', () => {
  const table = fixture();
  const writes = planWrites(table, [0, 2, 0, 4], { column: SWITCH.ACTUATION, value: 123 });
  const changed = patchTable(table, writes);
  expect(changed[SWITCH.ACTUATION][0]).toBe(123);
  expect(changed[SWITCH.ACTUATION][4]).toBe(123);
  expect(changed[SWITCH.ACTUATION][2]).toBe(200);
  expect(changed[SWITCH.ACTUATION][1]).toBe(200);
  expect(table[SWITCH.ACTUATION][0]).toBe(200);
  expect(changed[SWITCH.RELEASE][0]).toBe(280);
  const rt = patchTable(changed, planWrites(changed, [0, 2, 4], { rapid: true }));
  expect(rt[SWITCH.MODE][0]).toBe(MODE_RAPID_TRIGGER);
  expect(rt[SWITCH.MODE][2]).toBe(3 | MODE_RAPID_TRIGGER);
  const regular = patchTable(rt, planWrites(rt, [0, 2], { rapid: false }));
  expect(regular[SWITCH.MODE][0]).toBe(0);
  expect(regular[SWITCH.MODE][2]).toBe(3 | MODE_RAPID_TRIGGER);
});

test('linking copies each key’s press sensitivity without flattening other values', () => {
  const table = fixture();
  table[SWITCH.RT_PRESS][0] = 55;
  table[SWITCH.RT_PRESS][1] = 12;
  const linked = patchTable(table, planWrites(table, [0, 1], { link: true }));
  expect(linked[SWITCH.RT_RELEASE][0]).toBe(55);
  expect(linked[SWITCH.RT_RELEASE][1]).toBe(12);
  expect(summarize(linked, [0, 1])).toMatchObject({ press: undefined, release: undefined, linked: true });
  expect(summarize(linked, [3])).toMatchObject({ press: 1, release: 1 });
  const next = patchTable(linked, planWrites(linked, [0], { column: SWITCH.RT_RELEASE, value: 18, linked: true }));
  expect(next[SWITCH.RT_PRESS][0]).toBe(18);
  expect(next[SWITCH.RT_RELEASE][0]).toBe(18);
  expect(next[SWITCH.RT_PRESS][1]).toBe(12);
});

test('rapid sensitivity guides follow observed turning points and stay inside travel', () => {
  const guides = new RapidGuides();
  expect(guides.step(0, 10, 20, 370)).toEqual({ press: 10, release: undefined });
  expect(guides.step(100, 10, 20, 370)).toEqual({ press: 10, release: 80 });
  expect(guides.step(80, 10, 20, 370)).toEqual({ press: 90, release: 80 });
  expect(guides.step(90, 10, 20, 370)).toEqual({ press: 90, release: 70 });
  expect(guides.step(370, 10, 20, 370)).toEqual({ press: 90, release: 350 });
});

test('rapid sensitivity guides ignore reversals smaller than the sensitivity step', () => {
  const guides = new RapidGuides();
  expect(guides.step(0, 35, 35, 370)).toEqual({ press: 35, release: undefined });
  expect(guides.step(350, 35, 35, 370)).toEqual({ press: 35, release: 315 });
  // One-sample bottom hop to 370 and back to 350 (20 < 35) must not drop the press guide to the floor.
  expect(guides.step(370, 35, 35, 370)).toEqual({ press: 35, release: 335 });
  expect(guides.step(350, 35, 35, 370)).toEqual({ press: 35, release: 335 });
  expect(guides.step(340, 35, 35, 370)).toEqual({ press: 35, release: 335 });
  // Lifting by the full 35-count release step confirms the upstroke and anchors press at the new trough.
  expect(guides.step(335, 35, 35, 370)).toEqual({ press: 370, release: 335 });
  expect(guides.step(200, 35, 35, 370)).toEqual({ press: 235, release: 335 });
  // Small downward wiggle during release (20 < 35) does not move the release guide.
  expect(guides.step(220, 35, 35, 370)).toEqual({ press: 235, release: 335 });
  // Pressing by the full 35-count press step confirms the next downstroke.
  expect(guides.step(235, 35, 35, 370)).toEqual({ press: 235, release: 200 });
});

test('stream gap detector flags skipped-report jumps after silence without flagging normal holds or releases', () => {
  const normal = new StreamGapDetector();
  // Normal press from idle after long silence (small initial jump) and smooth descent.
  expect(normal.step(0, 0, 0.01)).toBe(false);
  expect(normal.step(500, 30, 0.01)).toBe(false);
  expect(normal.step(501, 80, 0.01)).toBe(false);
  expect(normal.step(505, 350, 0.01)).toBe(false);
  // Normal hold for 100 ms then smooth release.
  expect(normal.step(605, 345, 0.01)).toBe(false);
  expect(normal.step(606, 320, 0.01)).toBe(false);
  expect(normal.step(618, 0, 0.01)).toBe(false);

  // Pattern 1: >=20 ms silence, stale reading, then 0 arrives 0.1 ms later.
  const stalePair = new StreamGapDetector();
  expect(stalePair.step(700, 348, 0.01)).toBe(false);
  expect(stalePair.step(765.5, 349, 0.01)).toBe(false);
  expect(stalePair.step(765.6, 0, 0.01)).toBe(true);

  // Pattern 2: >=20 ms silence followed directly by a >=1 mm jump.
  const directJump = new StreamGapDetector();
  expect(directJump.step(800, 346, 0.01)).toBe(false);
  expect(directJump.step(855.2, 0, 0.01)).toBe(true);
});
test('preset edit batches mode, actuation, and sensitivities while skipping advanced keys', () => {
  const table = fixture();
  const rapidWrites = planWrites(table, [0, 2, 4], {
    preset: { rapid: true, actuation: 67, press: 35, release: 40 },
  });
  const afterRapid = patchTable(table, rapidWrites);
  expect(afterRapid[SWITCH.MODE][0]).toBe(MODE_RAPID_TRIGGER);
  expect(afterRapid[SWITCH.ACTUATION][0]).toBe(67);
  expect(afterRapid[SWITCH.RT_PRESS][0]).toBe(35);
  expect(afterRapid[SWITCH.RT_RELEASE][0]).toBe(40);
  // Slot 2 is an advanced key and must be skipped.
  expect(afterRapid[SWITCH.ACTUATION][2]).toBe(200);
  expect(afterRapid[SWITCH.MODE][2]).toBe(3 | MODE_RAPID_TRIGGER);

  const regularWrites = planWrites(afterRapid, [0, 4], {
    preset: { rapid: false, actuation: 200 },
  });
  const afterRegular = patchTable(afterRapid, regularWrites);
  expect(afterRegular[SWITCH.MODE][0]).toBe(0);
  expect(afterRegular[SWITCH.ACTUATION][0]).toBe(200);
});
test('calibration progress latches peak live travel after keys are released', () => {
  const empty = new Uint16Array(SLOTS);
  const first = new Uint16Array(SLOTS);
  first[21] = 240;
  first[27] = 340;
  const afterFirst = mergeCalibrationProgress(empty, first);
  expect(afterFirst[21]).toBe(240);
  expect(afterFirst[27]).toBe(340);

  // Keys released back to zero must not clear latched peaks, and a no-op poll keeps the same array reference.
  const released = new Uint16Array(SLOTS);
  expect(mergeCalibrationProgress(afterFirst, released)).toBe(afterFirst);

  // Pressing deeper updates only the slot that exceeded its prior peak.
  const deeper = new Uint16Array(SLOTS);
  deeper[21] = 355;
  deeper[27] = 120;
  const afterDeeper = mergeCalibrationProgress(afterFirst, deeper);
  expect(afterDeeper[21]).toBe(355);
  expect(afterDeeper[27]).toBe(340);
});
