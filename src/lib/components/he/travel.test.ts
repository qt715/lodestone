import { describe, expect, test } from 'bun:test';
import { AdvancedMode, BasicMode, emptyDks, type KeyConfig, type Profile, type ResolvedKeyConfig } from '../../protocol/analog';
import {
  TRAVEL_SCALE,
  TriggerModel,
  USE_GLOBAL,
  clampName,
  globalSetting,
  isCalibrationOutlier,
  isDone,
  planKeyWrites,
  pressPatch,
  summarize,
  thresholds,
  type TravelWrite,
} from './travel';

const blank = (over: Partial<KeyConfig> = {}): KeyConfig => ({
  mode: 0,
  actuation: 0,
  rtPress: 0,
  rtRelease: 0,
  advanced: AdvancedMode.None,
  advancedData: 0,
  ...over,
});

function profile(global: Partial<KeyConfig>, keys: Record<string, Partial<KeyConfig>> = {}): Profile {
  return {
    global: blank(global),
    keys: Array.from({ length: 2 }, (_, r) => Array.from({ length: 4 }, (_, c) => blank(keys[`${r},${c}`]))),
    dks: [emptyDks()],
    socd: [],
    name: '',
    crc16: 0,
  };
}

describe('summarize', () => {
  const p = profile(
    { mode: BasicMode.Rapid, actuation: 20, rtPress: 4, rtRelease: 0 },
    { '0,1': { actuation: 12 }, '0,2': { mode: BasicMode.Regular, actuation: 12 } },
  );

  test('reports effective values, mixed fields and inheritance', () => {
    const s = summarize(p, [
      { row: 0, col: 1 },
      { row: 0, col: 2 },
    ]);
    expect(s.overridden).toBe(2);
    expect(s.actuation).toBe(12);
    expect(s.mode).toBeUndefined();
    expect(s.inherits).toEqual({ mode: false, actuation: false, rtPress: true, rtRelease: true });
    // Global release 0 falls back to the global press for both keys.
    expect(s.rtRelease).toBe(4);
    expect(s.linked).toBe(true);
  });

  test('keys following the global setting are not overridden', () => {
    const s = summarize(p, [{ row: 1, col: 0 }]);
    expect(s.overridden).toBe(0);
    expect(s.mode).toBe(BasicMode.Rapid);
    expect(s.inherits.mode).toBe(true);
  });
});

describe('planKeyWrites', () => {
  const p = profile(
    { mode: BasicMode.Regular, actuation: 20, rtPress: 4 },
    {
      '0,0': { mode: BasicMode.Rapid, rtPress: 2, rtRelease: 3 },
      '0,1': { mode: BasicMode.Rapid, rtPress: 2, rtRelease: 3 },
      '1,3': { actuation: 30 },
    },
  );
  const sort = (w: TravelWrite[]) =>
    w.map((g) => ({ ...g, keys: g.keys.map((k) => `${k.row},${k.col}`).sort() })).sort((a, b) => a.keys[0].localeCompare(b.keys[0]));

  test('changing one field keeps each key’s other stored fields, one write per distinct result', () => {
    const writes = planKeyWrites(
      p,
      [
        { row: 0, col: 0 },
        { row: 0, col: 1 },
        { row: 1, col: 3 },
        { row: 1, col: 0 },
      ],
      { actuation: 15 },
    );
    expect(sort(writes)).toEqual([
      { mode: BasicMode.Rapid, actuation: 15, rtPress: 2, rtRelease: 3, keys: ['0,0', '0,1'] },
      { mode: BasicMode.Global, actuation: 15, rtPress: 0, rtRelease: 0, keys: ['1,0', '1,3'] },
    ]);
  });

  test('USE_GLOBAL clears every basic field in one write', () => {
    const writes = planKeyWrites(
      p,
      [
        { row: 0, col: 0 },
        { row: 1, col: 3 },
      ],
      USE_GLOBAL,
    );
    expect(writes).toHaveLength(1);
    expect(writes[0]).toMatchObject({ mode: 0, actuation: 0, rtPress: 0, rtRelease: 0 });
  });

  test('function patches see each key’s effective press (linking release on mixed keys)', () => {
    const writes = planKeyWrites(
      p,
      [
        { row: 0, col: 0 },
        { row: 1, col: 0 },
      ],
      (r) => ({ rtRelease: r.rtPress }),
    );
    expect(sort(writes).map((w) => w.rtRelease)).toEqual([2, 4]);
  });
});

describe('release linking', () => {
  test('global link stores release 0; keys store the value because their 0 means "global release"', () => {
    expect(pressPatch('global', 5, true)).toEqual({ rtPress: 5, rtRelease: 0 });
    expect(pressPatch('keys', 5, true)).toEqual({ rtPress: 5, rtRelease: 5 });
    expect(pressPatch('keys', 5, false)).toEqual({ rtPress: 5 });
  });

  test('globalSetting resolves a stored release of 0 to the press sensitivity', () => {
    const g = globalSetting(profile({ mode: BasicMode.Rapid, actuation: 20, rtPress: 6, rtRelease: 0 }));
    expect(g).toMatchObject({ rtRelease: 6, linked: true });
    expect(globalSetting(profile({ mode: BasicMode.Rapid, actuation: 20, rtPress: 6, rtRelease: 2 })).linked).toBe(false);
  });
});

describe('thresholds (for drawing)', () => {
  test('regular releases 0.3 mm above the actuation point', () => {
    expect(thresholds(BasicMode.Regular, 20)).toEqual({ release: 17 });
    expect(thresholds(BasicMode.Regular, 2)).toEqual({ release: 0 });
  });

  test('rapid trigger re-presses from the actuation point and resets where a regular key would release', () => {
    expect(thresholds(BasicMode.Rapid, 12)).toEqual({ release: 9, reset: 9, rapidFrom: 12, bottomDeadZone: 38 });
  });

  test('continuous rapid trigger runs until the 0.1 mm top dead zone', () => {
    expect(thresholds(BasicMode.RapidContinuous, 12)).toMatchObject({ reset: 1, rapidFrom: 1, topDeadZone: 1 });
    // Actuating within 0.3 mm leaves no room above for the dead zone: the firmware resets at the regular release point.
    expect(thresholds(BasicMode.RapidContinuous, 3)).toMatchObject({ reset: 0, topDeadZone: 0 });
  });
});

describe('TriggerModel (firmware state machine)', () => {
  const cfg = (mode: BasicMode, over: Partial<ResolvedKeyConfig> = {}): ResolvedKeyConfig => ({
    mode,
    actuation: 20,
    rtPress: 3,
    rtRelease: 2,
    ...over,
  });
  const run = (m: TriggerModel, mmTenths: number[]) => mmTenths.map((t) => m.step(t * TRAVEL_SCALE));

  test('regular: presses at actuation, releases 0.3 mm above it', () => {
    const s = run(new TriggerModel(cfg(BasicMode.Regular)), [19, 20, 18, 17, 16]);
    expect(s.map((x) => x.pressed)).toEqual([false, true, true, true, false]);
    expect(s[1].release).toBe(17);
  });

  test('rapid trigger: release after rising by the release sensitivity, re-press after falling by the press one', () => {
    const s = run(new TriggerModel(cfg(BasicMode.Rapid)), [25, 30, 29, 28, 29, 30, 31]);
    expect(s.map((x) => x.pressed)).toEqual([true, true, true, false, false, false, true]);
    expect(s[1].release).toBe(28);
    // Released at 2.8 mm: the next press point is 2.8 + 0.3.
    expect(s[3].press).toBe(31);
  });

  test('regular RT ends above the actuation point; continuous RT keeps re-pressing up to the top', () => {
    const path = [30, 10, 13];
    const rapid = run(new TriggerModel(cfg(BasicMode.Rapid)), path);
    const cont = run(new TriggerModel(cfg(BasicMode.RapidContinuous)), path);
    // At 1.0 mm (above actuation 2.0) both are released; only continuous re-presses at 1.3 mm.
    expect(rapid.map((x) => x.pressed)).toEqual([true, false, false]);
    expect(cont.map((x) => x.pressed)).toEqual([true, false, true]);
    expect(rapid[2].press).toBe(20);
  });

  test('both modes fully reset at the top', () => {
    const cont = run(new TriggerModel(cfg(BasicMode.RapidContinuous)), [30, 1, 5]);
    expect(cont.map((x) => x.pressed)).toEqual([true, false, false]);
    expect(cont[2].press).toBe(20);
  });
});

describe('profile names', () => {
  test('cut to 28 UTF-8 bytes without splitting characters', () => {
    expect(clampName('a'.repeat(40))).toHaveLength(28);
    const cut = clampName('é'.repeat(20));
    expect(new TextEncoder().encode(cut).length).toBe(28);
    expect(clampName('ab😀😀😀😀😀😀😀', 9)).toBe('ab😀');
  });
});

describe('calibration', () => {
  test('outliers are spans outside 600-1400', () => {
    expect(isCalibrationOutlier(3050, 2130)).toBe(false);
    expect(isCalibrationOutlier(3050, 2500)).toBe(true);
    expect(isCalibrationOutlier(3050, 1600)).toBe(true);
  });

  test('done bits come from the 24-bit row masks', () => {
    expect(isDone([0, 1 << 15], { row: 1, col: 15 })).toBe(true);
    expect(isDone([0, 1 << 15], { row: 1, col: 14 })).toBe(false);
    expect(isDone([], { row: 3, col: 0 })).toBe(false);
  });
});
