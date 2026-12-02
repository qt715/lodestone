import { describe, expect, test } from 'bun:test';
import { BasicMode } from '../../protocol/analog';
import { BUILTIN_PRESETS, parsePresets, presetFrom, presetMatches, presetPatch, validatePreset, type TravelPreset } from './presets';

const gaming: TravelPreset = { id: 'g', name: 'Gaming', mode: BasicMode.Rapid, actuation: 12, rtPress: 3, rtRelease: 3 };

describe('preset validation', () => {
  test('built-in presets are valid', () => {
    for (const p of BUILTIN_PRESETS) expect(validatePreset(p)).toBeDefined();
  });

  test('rejects out-of-range, non-integer and unknown-mode values', () => {
    expect(validatePreset({ ...gaming, actuation: 0 })).toBeUndefined();
    expect(validatePreset({ ...gaming, actuation: 40 })).toBeUndefined();
    expect(validatePreset({ ...gaming, rtPress: 1.5 })).toBeUndefined();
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
  test('global setting stores a linked release as 0; keys store it', () => {
    expect(presetPatch(gaming, 'global')).toEqual({ mode: BasicMode.Rapid, actuation: 12, rtPress: 3, rtRelease: 0 });
    expect(presetPatch(gaming, 'keys')).toEqual({ mode: BasicMode.Rapid, actuation: 12, rtPress: 3, rtRelease: 3 });
    expect(presetPatch({ ...gaming, rtRelease: 5 }, 'global').rtRelease).toBe(5);
  });

  test('regular presets keep the rapid-trigger values', () => {
    const typing = { ...gaming, mode: BasicMode.Regular as const, actuation: 20 };
    expect(presetPatch(typing, 'keys')).toEqual({ mode: BasicMode.Regular, actuation: 20 });
  });

  test('matching ignores rapid-trigger values in regular mode', () => {
    const typing = { ...gaming, mode: BasicMode.Regular as const, actuation: 20 };
    expect(presetMatches(typing, { mode: BasicMode.Regular, actuation: 20, rtPress: 9, rtRelease: 9 })).toBe(true);
    expect(presetMatches(gaming, { mode: BasicMode.Rapid, actuation: 12, rtPress: 3, rtRelease: 4 })).toBe(false);
    expect(presetMatches(gaming, { mode: BasicMode.Rapid, actuation: 12, rtPress: 3, rtRelease: 3 })).toBe(true);
  });
});
