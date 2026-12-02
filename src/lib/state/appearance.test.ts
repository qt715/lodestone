import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import {
  DEFAULTS,
  STORAGE_KEY,
  accentForeground,
  exportAppearance,
  formatTravel,
  importAppearance,
  loadAppearance,
  rootState,
  saveAppearance,
  type AppearanceSettings,
} from './appearance';

function memoryStorage(initial?: string) {
  const map = new Map<string, string>(initial === undefined ? [] : [[STORAGE_KEY, initial]]);
  return {
    getItem: (key: string) => map.get(key) ?? null,
    setItem: (key: string, value: string) => void map.set(key, value),
  };
}

const custom: AppearanceSettings = {
  theme: 'ember',
  mode: 'light',
  accent: '#12a594',
  font: 'mono',
  density: 'compact',
  radius: 'round',
  keycap: 'flat',
  travelUnit: 'percent',
  motion: 'reduce',
  sidebar: 'rail',
};

describe('appearance store', () => {
  test('defaults to the Vercel theme following the OS scheme', () => {
    expect(loadAppearance(memoryStorage())).toEqual({ ...DEFAULTS });
    expect(DEFAULTS.theme).toBe('vercel');
    expect(DEFAULTS.mode).toBe('system');
    expect(rootState(DEFAULTS, false).data.scheme).toBe('light');
    expect(rootState(DEFAULTS, true).data.scheme).toBe('dark');
  });

  test('persists every setting through storage', () => {
    const storage = memoryStorage();
    saveAppearance(storage, custom);
    expect(loadAppearance(storage)).toEqual(custom);
  });

  test('invalid stored JSON falls back to defaults', () => {
    expect(loadAppearance(memoryStorage('{not json'))).toEqual({ ...DEFAULTS });
    expect(loadAppearance(memoryStorage('[1,2]'))).toEqual({ ...DEFAULTS });
    expect(loadAppearance(memoryStorage('null'))).toEqual({ ...DEFAULTS });
  });

  test('a stored entry keeps its valid settings and drops the invalid ones', () => {
    const stored = JSON.stringify({ theme: 'midnight', density: 'huge', accent: 'red', radius: 'sharp', extra: 1 });
    expect(loadAppearance(memoryStorage(stored))).toEqual({ ...DEFAULTS, theme: 'midnight', radius: 'sharp' });
  });
});

describe('appearance import', () => {
  test('round-trips an export', () => {
    expect(importAppearance(exportAppearance(custom))).toEqual(custom);
  });

  test('fills absent settings with defaults', () => {
    expect(importAppearance('{"theme":"contrast","accent":null}')).toEqual({ ...DEFAULTS, theme: 'contrast' });
  });

  test('rejects files that are not an appearance', () => {
    expect(() => importAppearance('{oops')).toThrow('not valid JSON');
    expect(() => importAppearance('[]')).toThrow('expected a JSON object');
    expect(() => importAppearance('{"layout":"ansi"}')).toThrow('unknown setting layout');
    expect(() => importAppearance('{"theme":"solarized"}')).toThrow('theme must be one of');
    expect(() => importAppearance('{"accent":"#fff"}')).toThrow('accent must be');
    expect(() => importAppearance('{"travelUnit":"inch"}')).toThrow('travelUnit must be one of');
  });
});

describe('root state', () => {
  test('custom accents get a readable foreground', () => {
    expect(accentForeground('#ffb224')).toBe('#0a0a0a');
    expect(accentForeground('#0072f5')).toBe('#fafafa');
    expect(rootState(DEFAULTS, true).style).toEqual({ '--accent': null, '--accent-fg': null });
  });

  test('the pre-paint script in index.html applies the same state as the store', () => {
    const html = readFileSync(new URL('../../../index.html', import.meta.url), 'utf8');
    const script = html.match(/<script>([\s\S]*?)<\/script>/)?.[1];
    expect(script).toBeDefined();
    const run = new Function('document', 'localStorage', 'window', 'matchMedia', script!);

    const cases: [string | null, boolean][] = [
      [null, true],
      [null, false],
      ['{broken', false],
      [JSON.stringify(custom), true],
      [JSON.stringify({ ...custom, mode: 'system', accent: '#FFB224' }), false],
      [JSON.stringify({ theme: 'nope', keycap: 'flat', sidebar: 7 }), true],
    ];
    for (const [stored, systemDark] of cases) {
      const dataset: Record<string, string> = {};
      const style: Record<string, string> = {};
      const root = { dataset, style: { setProperty: (k: string, v: string) => (style[k] = v) } };
      const matchMedia = () => ({ matches: systemDark });
      run({ documentElement: root }, { getItem: () => stored }, { matchMedia }, matchMedia);

      const expected = rootState(loadAppearance(memoryStorage(stored ?? undefined)), systemDark);
      expect(dataset).toEqual(expected.data);
      const set = Object.entries(expected.style).filter((entry): entry is [string, string] => entry[1] !== null);
      expect(style).toEqual(Object.fromEntries(set));
    }
  });
});

test('travel formats in millimetres or percent of full travel', () => {
  expect(formatTravel(12, 'mm')).toBe('1.2 mm');
  expect(formatTravel(40, 'mm')).toBe('4.0 mm');
  expect(formatTravel(12, 'percent')).toBe('30%');
  expect(formatTravel(1, 'percent')).toBe('3%');
});
