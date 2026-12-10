import { describe, expect, test } from 'bun:test';
import { BasicMode } from '../../protocol/analog';
import {
  BUILTIN_PRESETS,
  parsePresets,
  presetFrom,
  presetMatches,
  presetPatch,
  resolvePresetMode,
  validatePreset,
  type TravelPreset,
} from './presets';

const gaming: TravelPreset = { id: 'g', name: 'Gaming', mode: BasicMode.Rapid, actuation: 12, rtPress: 3, rtRelease: 3 };

describe('preset validation', () => {
  test('built-in presets are valid', () => {
    for (const p of BUILTIN_PRESETS) expect(validatePreset(p)).toBeDefined();
  });

  test('accepts finer-resolution depths and rejects out-of-range or unknown-mode values', () => {
    expect(validatePreset({ ...gaming, actuation: 6.7, rtPress: 3.5, rtRelease: 3.5 })).toEqual({
      ...gaming,
      actuation: 6.7,
      rtPress: 3.5,
      rtRelease: 3.5,
    });
    expect(validatePreset({ ...gaming, actuation: 0 })).toBeUndefined();
    expect(validatePreset({ ...gaming, actuation: 40 })).toBeUndefined();
    expect(validatePreset({ ...gaming, rtPress: 0 })).toBeUndefined();
    expect(validatePreset({ ...gaming, rtPress: Number.NaN })).toBeUndefined();
    expect(validatePreset({ ...gaming, rtRelease: 41 })).toBeUndefined();
    expect(validatePreset({ ...gaming, mode: BasicMode.Global })).toBeUndefined();
    expect(validatePreset({ ...gaming, name: '   ' })).toBeUndefined();
    expect(validatePreset({ ...gaming, id: '' })).toBeUndefined();
    expect(validatePreset(null)).toBeUndefined();
  });

  test('trims names and drops unknown fields', () => {
    expect(validatePreset({ ...gaming, name: '  Mine  ', builtin: true, extra: 1 })).toEqual({ ...gaming, name: 'Mine' });
  });

  test('stored JSON keeps valid entries only, without duplicate ids', () => {
    const json = JSON.stringify([gaming, { ...gaming, actuation: 99 }, { ...gaming, name: 'Again' }, { ...gaming, id: 'h' }]);
    expect(parsePresets(json).map((p) => p.id)).toEqual(['g', 'h']);
    expect(parsePresets('{not json')).toEqual([]);
    expect(parsePresets('{"a":1}')).toEqual([]);
    expect(parsePresets(null)).toEqual([]);
  });

  test('saving needs a uniform setting', () => {
    expect(presetFrom('x', 'Now', { mode: BasicMode.Rapid, actuation: 12, rtPress: 3, rtRelease: 3 })).toBeDefined();
    expect(presetFrom('x', 'Now', { mode: BasicMode.Rapid, actuation: undefined, rtPress: 3, rtRelease: 3 })).toBeUndefined();
  });
});

describe('applying presets', () => {
  test('global setting stores a linked release as 0; keys store it and round to 0.1 mm for Keychron', () => {
    expect(presetPatch(gaming, 'global')).toEqual({ mode: BasicMode.Rapid, actuation: 12, rtPress: 3, rtRelease: 0 });
    expect(presetPatch(gaming, 'keys')).toEqual({ mode: BasicMode.Rapid, actuation: 12, rtPress: 3, rtRelease: 3 });
    expect(presetPatch({ ...gaming, rtRelease: 5 }, 'global').rtRelease).toBe(5);
    expect(presetPatch({ ...gaming, actuation: 6.7, rtPress: 3.5, rtRelease: 3.5 }, 'keys')).toEqual({
      mode: BasicMode.Rapid,
      actuation: 7,
      rtPress: 4,
      rtRelease: 4,
    });
  });

  test('regular presets keep the rapid-trigger values', () => {
    const typing = { ...gaming, mode: BasicMode.Regular as const, actuation: 20 };
    expect(presetPatch(typing, 'keys')).toEqual({ mode: BasicMode.Regular, actuation: 20 });
  });

  test('boards with only continuous RT resolve Rapid presets to Continuous RT', () => {
    const crtOnly = [BasicMode.Regular, BasicMode.RapidContinuous];
    expect(resolvePresetMode(BasicMode.Rapid, crtOnly)).toBe(BasicMode.RapidContinuous);
    expect(resolvePresetMode(BasicMode.RapidContinuous, [BasicMode.Regular, BasicMode.Rapid])).toBeUndefined();
    expect(presetMatches(gaming, { mode: BasicMode.RapidContinuous, actuation: 12, rtPress: 3, rtRelease: 3 }, crtOnly)).toBe(true);
  });

  test('matching ignores rapid-trigger values in regular mode', () => {
    const typing = { ...gaming, mode: BasicMode.Regular as const, actuation: 20 };
    expect(presetMatches(typing, { mode: BasicMode.Regular, actuation: 20, rtPress: 9, rtRelease: 9 })).toBe(true);
    expect(presetMatches(gaming, { mode: BasicMode.Rapid, actuation: 12, rtPress: 3, rtRelease: 4 })).toBe(false);
    expect(presetMatches(gaming, { mode: BasicMode.Rapid, actuation: 12, rtPress: 3, rtRelease: 3 })).toBe(true);
  });
});
