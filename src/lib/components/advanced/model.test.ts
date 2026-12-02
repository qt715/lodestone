import { describe, expect, test } from 'bun:test';
import { DEMO_DEFINITION } from '../../device/layout';
import { createMockKeyboard } from '../../mock';
import { AdvancedMode, AnalogApi, SocdType, type DksAction, type MatrixPos } from '../../protocol/analog';
import {
  DKS_CYCLE,
  DksAct,
  curveOutline,
  dksHoldSpans,
  dksSlotFor,
  freeSocdSlot,
  gamepadTarget,
  isDksKeycode,
  moveCurvePoint,
  newDks,
  nextDksAct,
  normalizeDksTravel,
  socdPairs,
} from './model';

const def = DEMO_DEFINITION;

async function setup() {
  const kb = createMockKeyboard(def);
  const api = new AnalogApi(kb, def.rows, def.cols);
  const info = await api.getProfilesInfo();
  const read = (i = 0) => api.getProfile(i, info);
  return { api, read };
}

const W: MatrixPos = { row: 2, col: 2 };
const A: MatrixPos = { row: 3, col: 1 };
const S: MatrixPos = { row: 3, col: 2 };
const D: MatrixPos = { row: 3, col: 3 };

describe('DKS slot allocation against the re-read profile', () => {
  test('new keys take the first slot no key references; a DKS key keeps its slot', async () => {
    const { api, read } = await setup();
    let p = await read();
    expect(dksSlotFor(p, W)).toBe(0);
    await api.setDks(0, W, 0, newDks());
    p = await read();
    expect(dksSlotFor(p, W)).toBe(0);
    expect(dksSlotFor(p, A)).toBe(1);
    await api.setDks(0, A, dksSlotFor(p, A)!, newDks());
    p = await read();
    expect(p.keys[A.row][A.col]).toMatchObject({ advanced: AdvancedMode.Dks, advancedData: 1 });
    expect(dksSlotFor(p, S)).toBe(2);
  });

  test('clearing a key or switching it to another mode frees its slot', async () => {
    const { api, read } = await setup();
    await api.setDks(0, W, 0, newDks());
    await api.setDks(0, A, 1, newDks());
    await api.setDks(0, S, 2, newDks());
    await api.clearAdvanced(0, W);
    await api.setToggle(0, A);
    const p = await read();
    // Slot data stays in the profile but nothing points at it any more.
    expect(p.dks[0].shallowAct).toBe(15);
    expect(dksSlotFor(p, D)).toBe(0);
    expect(dksSlotFor(p, S)).toBe(2);
  });

  test('a full profile has no free slot, while bound keys keep theirs', async () => {
    const { api, read } = await setup();
    let p = await read();
    const keys = def.keys.slice(0, p.dks.length);
    for (const [i, k] of keys.entries()) await api.setDks(0, k, i, newDks());
    p = await read();
    const other = def.keys[p.dks.length];
    expect(dksSlotFor(p, other)).toBeNull();
    expect(dksSlotFor(p, keys[5])).toBe(5);
  });
});

test('DKS keycodes are limited to what report_action sends', () => {
  expect(isDksKeycode(0x04)).toBe(true); // KC_A
  expect(isDksKeycode(0xa4)).toBe(true); // KC_EXSEL
  expect(isDksKeycode(0xa5)).toBe(false); // system/consumer keys
  expect(isDksKeycode(0xe0)).toBe(true);
  expect(isDksKeycode(0xe7)).toBe(true);
  expect(isDksKeycode(0x01)).toBe(false); // KC_TRNS
  expect(isDksKeycode(0x7e00)).toBe(false);
  expect(isDksKeycode(0x0204)).toBe(false); // S(KC_A): modded keycodes are not basic
});

describe('DKS actions', () => {
  test('cycle steps both ways and recovers from values the cycle does not contain', () => {
    expect(DKS_CYCLE.map((a) => nextDksAct(a))).toEqual([DksAct.Press, DksAct.Tap, DksAct.RePress, DksAct.Release, DksAct.None]);
    expect(nextDksAct(DksAct.None, -1)).toBe(DksAct.Release);
    expect(nextDksAct(0b011)).toBe(DksAct.Press);
  });

  test('hold spans follow press/release semantics; tap and re-press end released', () => {
    const a = (shallowAct: number, deepAct: number, deepDeact: number, shallowDeact: number): DksAction => ({
      shallowAct,
      deepAct,
      deepDeact,
      shallowDeact,
    });
    expect(dksHoldSpans(a(DksAct.Press, 0, DksAct.Release, 0))).toEqual({
      before: [false, true, true, false],
      after: [true, true, false, false],
    });
    expect(dksHoldSpans(a(DksAct.Press, DksAct.Tap, 0, 0)).after).toEqual([true, false, false, false]);
    // Held to the end still lets go when the key comes fully up.
    expect(dksHoldSpans(a(DksAct.Press, 0, 0, 0))).toEqual({ before: [false, true, true, true], after: [true, true, true, false] });
    expect(dksHoldSpans(a(0, DksAct.Press, DksAct.RePress, 0)).after).toEqual([false, true, false, false]);
  });
});

describe('DKS travel ordering', () => {
  const base = { shallowAct: 15, shallowDeact: 12, deepAct: 36, deepDeact: 33 };

  test('moving a point pushes the others so the firmware state machine stays reachable', () => {
    expect(normalizeDksTravel({ ...base, shallowAct: 37 }, 'shallowAct')).toEqual({
      shallowAct: 37,
      shallowDeact: 12,
      deepAct: 38,
      deepDeact: 33,
    });
    expect(normalizeDksTravel({ ...base, deepAct: 10 }, 'deepAct')).toEqual({ shallowAct: 9, shallowDeact: 8, deepAct: 10, deepDeact: 9 });
    expect(normalizeDksTravel({ ...base, shallowDeact: 20 }, 'shallowDeact')).toEqual({
      shallowAct: 21,
      shallowDeact: 20,
      deepAct: 36,
      deepDeact: 33,
    });
    expect(normalizeDksTravel({ ...base, deepDeact: 39 }, 'deepDeact')).toEqual({
      shallowAct: 15,
      shallowDeact: 12,
      deepAct: 40,
      deepDeact: 39,
    });
  });

  test('shallow press never goes below 2: at 1 the release check (travel < act - 1) could never pass', () => {
    const r = normalizeDksTravel({ ...base, shallowAct: 0 }, 'shallowAct');
    expect(r.shallowAct).toBe(2);
    expect(r.shallowDeact).toBe(1);
    const low = normalizeDksTravel({ ...base, deepDeact: 1 }, 'deepDeact');
    expect(low).toEqual({ shallowAct: 15, shallowDeact: 1, deepAct: 36, deepDeact: 1 });
  });

  test('extremes stay ordered for every point', () => {
    for (const ev of ['shallowAct', 'deepAct', 'deepDeact', 'shallowDeact'] as const) {
      for (const v of [-5, 0, 1, 2, 20, 39, 40, 99]) {
        const r = normalizeDksTravel({ ...base, [ev]: v }, ev);
        expect(r.shallowDeact).toBeGreaterThanOrEqual(1);
        expect(r.shallowAct).toBeGreaterThanOrEqual(2);
        expect(r.shallowDeact).toBeLessThan(r.shallowAct);
        expect(r.shallowAct).toBeLessThan(r.deepAct);
        expect(r.deepAct).toBeLessThanOrEqual(40);
        expect(r.deepDeact).toBeGreaterThanOrEqual(r.shallowDeact);
        expect(r.deepDeact).toBeLessThan(r.deepAct);
      }
    }
  });
});

test('SOCD slots: pairs list the used slots, the first free one is reused after removal', async () => {
  const { api, read } = await setup();
  expect(freeSocdSlot(await read())).toBe(0);
  await api.setSocd(0, 0, A, D, SocdType.LastKeystroke);
  await api.setSocd(0, 1, W, S, SocdType.Neutral);
  let p = await read();
  expect(socdPairs(p)).toEqual([
    { slot: 0, key1: A, key2: D, type: SocdType.LastKeystroke },
    { slot: 1, key1: W, key2: S, type: SocdType.Neutral },
  ]);
  expect(freeSocdSlot(p)).toBe(2);
  await api.setSocd(0, 0, A, D, SocdType.None);
  p = await read();
  expect(freeSocdSlot(p)).toBe(0);
  expect(socdPairs(p).map((s) => s.slot)).toEqual([1]);
});

describe('gamepad targets', () => {
  test('XInput names follow xinput_buttons_map and drop what XInput cannot report', () => {
    expect(gamepadTarget(13, true).label).toBe('A');
    expect(gamepadTarget(13 + 6, true).label).toBe('Back');
    expect(gamepadTarget(13 + 10, true).label).toBe('D-pad up');
    expect(gamepadTarget(13 + 15, true).inactive).toBe(true);
    expect(gamepadTarget(4, true).label).toBe('Left trigger');
    expect(gamepadTarget(10, true).inactive).toBe(true); // RZ is not part of the XInput report
    expect(gamepadTarget(10, false).inactive).toBe(false);
  });

  test('buttons above JOYSTICK_BUTTON_COUNT are flagged in both modes', () => {
    expect(gamepadTarget(13 + 15, false)).toMatchObject({ label: 'Button 16', inactive: false });
    expect(gamepadTarget(13 + 16, false).inactive).toBe(true);
    expect(gamepadTarget(13 + 16, true).inactive).toBe(true);
  });
});

describe('analog curve', () => {
  const linear = [
    { x: 0, y: 0 },
    { x: 10, y: 31 },
    { x: 30, y: 95 },
    { x: 40, y: 127 },
  ];

  test('points cannot pass their neighbours or leave the ranges', () => {
    expect(moveCurvePoint(linear, 1, 35, 200)[1]).toEqual({ x: 30, y: 127 });
    expect(moveCurvePoint(linear, 2, 2, -4)[2]).toEqual({ x: 10, y: 0 });
    expect(moveCurvePoint(linear, 0, -3, 10.6)[0]).toEqual({ x: 0, y: 11 });
    expect(moveCurvePoint(linear, 3, 55, 100)[3]).toEqual({ x: 40, y: 100 });
  });

  test('outline is 0 before the first point and flat after the last, like travel_to_joystick_axis', () => {
    const pts = [
      { x: 5, y: 20 },
      { x: 10, y: 40 },
      { x: 20, y: 90 },
      { x: 30, y: 110 },
    ];
    expect(curveOutline(pts)).toEqual([{ x: 0, y: 0 }, { x: 5, y: 0 }, ...pts, { x: 40, y: 110 }]);
  });

  test('the mock firmware takes a curve and gives it back', async () => {
    const { api } = await setup();
    const next = moveCurvePoint(linear, 1, 6, 70);
    await api.setCurve(next);
    expect(await api.getCurve()).toEqual(next);
  });
});
