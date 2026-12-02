/**
 * Appearance settings: the plain data, its validation and how it maps onto `<html>`.
 * The reactive store lives in appearance.svelte.ts; index.html carries a copy of {@link rootState}
 * as an inline script so the first paint already has the right theme (appearance.test.ts keeps the two in step).
 */

export const THEMES = ['vercel', 'midnight', 'ember', 'contrast'] as const;
export const MODES = ['system', 'light', 'dark'] as const;
export const FONTS = ['geist', 'system', 'mono'] as const;
export const DENSITIES = ['comfortable', 'compact'] as const;
export const RADII = ['default', 'sharp', 'round'] as const;
export const KEYCAPS = ['sculpted', 'flat'] as const;
export const TRAVEL_UNITS = ['mm', 'percent'] as const;
export const MOTIONS = ['system', 'reduce', 'full'] as const;
export const SIDEBARS = ['icons', 'labels', 'rail'] as const;

export type Theme = (typeof THEMES)[number];
export type Mode = (typeof MODES)[number];
export type Font = (typeof FONTS)[number];
export type Density = (typeof DENSITIES)[number];
export type Radius = (typeof RADII)[number];
export type Keycap = (typeof KEYCAPS)[number];
export type TravelUnit = (typeof TRAVEL_UNITS)[number];
export type Motion = (typeof MOTIONS)[number];
export type Sidebar = (typeof SIDEBARS)[number];
export type Scheme = 'light' | 'dark';

export interface AppearanceSettings {
  theme: Theme;
  mode: Mode;
  /** `#rrggbb`, or null for the theme's own accent. */
  accent: string | null;
  font: Font;
  density: Density;
  radius: Radius;
  keycap: Keycap;
  travelUnit: TravelUnit;
  motion: Motion;
  sidebar: Sidebar;
}

export const DEFAULTS: Readonly<AppearanceSettings> = Object.freeze({
  theme: 'vercel',
  mode: 'system',
  accent: null,
  font: 'geist',
  density: 'comfortable',
  radius: 'default',
  keycap: 'sculpted',
  travelUnit: 'mm',
  motion: 'system',
  sidebar: 'icons',
});

export const STORAGE_KEY = 'lodestone.appearance';

/** Allowed values per enumerated setting; `accent` is checked separately. */
const CHOICES: { [K in Exclude<keyof AppearanceSettings, 'accent'>]: readonly AppearanceSettings[K][] } = {
  theme: THEMES,
  mode: MODES,
  font: FONTS,
  density: DENSITIES,
  radius: RADII,
  keycap: KEYCAPS,
  travelUnit: TRAVEL_UNITS,
  motion: MOTIONS,
  sidebar: SIDEBARS,
};

const HEX = /^#[0-9a-f]{6}$/i;

/** Accent swatches from the Geist palette (step 700 of each scale). */
export const ACCENTS: readonly { name: string; value: string }[] = [
  { name: 'Blue', value: '#0072f5' },
  { name: 'Purple', value: '#8e4ec6' },
  { name: 'Pink', value: '#ea3e83' },
  { name: 'Red', value: '#e5484d' },
  { name: 'Orange', value: '#f56e14' },
  { name: 'Amber', value: '#ffb224' },
  { name: 'Green', value: '#45a557' },
  { name: 'Teal', value: '#12a594' },
];

/**
 * Lenient read of stored settings: anything missing or unrecognised falls back to its default,
 * so an older or hand-edited entry never locks the app into a broken look.
 */
export function parseAppearance(value: unknown): AppearanceSettings {
  const out: AppearanceSettings = { ...DEFAULTS };
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return out;
  const record = value as Record<string, unknown>;
  for (const key of Object.keys(CHOICES) as (keyof typeof CHOICES)[]) {
    const v = record[key];
    if ((CHOICES[key] as readonly unknown[]).includes(v)) (out as unknown as Record<string, unknown>)[key] = v;
  }
  if (typeof record.accent === 'string' && HEX.test(record.accent)) out.accent = record.accent.toLowerCase();
  return out;
}

/**
 * Strict read of an imported appearance file: rejects what is not ours instead of silently resetting it.
 * Keys it does not know are an error; keys it knows but that are absent keep their defaults.
 */
export function importAppearance(text: string): AppearanceSettings {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    throw new Error('not valid JSON');
  }
  if (typeof value !== 'object' || value === null || Array.isArray(value)) throw new Error('expected a JSON object');
  const record = value as Record<string, unknown>;
  const known = new Set<string>([...Object.keys(CHOICES), 'accent']);
  const unknown = Object.keys(record).filter((k) => !known.has(k));
  if (unknown.length) throw new Error(`unknown setting${unknown.length > 1 ? 's' : ''} ${unknown.join(', ')}`);
  for (const key of Object.keys(CHOICES) as (keyof typeof CHOICES)[]) {
    if (key in record && !(CHOICES[key] as readonly unknown[]).includes(record[key])) {
      throw new Error(`${key} must be one of ${CHOICES[key].join(', ')}`);
    }
  }
  if ('accent' in record && record.accent !== null && !(typeof record.accent === 'string' && HEX.test(record.accent))) {
    throw new Error('accent must be a #rrggbb colour or null');
  }
  return parseAppearance(record);
}

export function exportAppearance(settings: AppearanceSettings): string {
  return JSON.stringify(settings, null, 2) + '\n';
}

export function loadAppearance(storage: Pick<Storage, 'getItem'> | undefined): AppearanceSettings {
  const raw = storage?.getItem(STORAGE_KEY);
  if (!raw) return { ...DEFAULTS };
  try {
    return parseAppearance(JSON.parse(raw));
  } catch {
    return { ...DEFAULTS };
  }
}

export function saveAppearance(storage: Pick<Storage, 'setItem'> | undefined, settings: AppearanceSettings): void {
  storage?.setItem(STORAGE_KEY, JSON.stringify(settings));
}

/** Text colour for `hex`: near-white as Geist uses on its accents, near-black when white would not hold 3:1. */
export function accentForeground(hex: string): string {
  const channel = (i: number) => {
    const c = parseInt(hex.slice(1 + i * 2, 3 + i * 2), 16) / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  };
  const l = 0.2126 * channel(0) + 0.7152 * channel(1) + 0.0722 * channel(2);
  // #fafafa has luminance ~0.955.
  return 1.005 / (l + 0.05) >= 3 ? '#fafafa' : '#0a0a0a';
}

export interface RootState {
  /** Set as `data-*` attributes on `<html>`. */
  data: Record<string, string>;
  /** Custom properties set inline on `<html>`; a null value removes it. */
  style: Record<string, string | null>;
}

/** What `<html>` carries for these settings, given the OS colour-scheme preference. */
export function rootState(s: AppearanceSettings, systemDark: boolean): RootState {
  return {
    data: {
      theme: s.theme,
      scheme: s.mode === 'system' ? (systemDark ? 'dark' : 'light') : s.mode,
      font: s.font,
      density: s.density,
      radius: s.radius,
      keycap: s.keycap,
      motion: s.motion,
      sidebar: s.sidebar,
    },
    style: {
      '--accent': s.accent,
      '--accent-fg': s.accent && accentForeground(s.accent),
    },
  };
}

export function applyRootState(root: HTMLElement, state: RootState): void {
  for (const [key, value] of Object.entries(state.data)) root.dataset[key] = value;
  for (const [prop, value] of Object.entries(state.style)) {
    if (value === null) root.style.removeProperty(prop);
    else root.style.setProperty(prop, value);
  }
}

/** Full travel of the Hall-effect switches, in the protocol's 0.1 mm units (FULL_TRAVEL in protocol/analog.ts). */
const FULL_TRAVEL_TENTHS = 40;

/** A travel distance (0.1 mm units) as the number shown to the user: millimetres or percent of full travel. */
export function toDisplayTravel(tenths: number, unit: TravelUnit): number {
  return unit === 'mm' ? Math.round(tenths) / 10 : Math.round((tenths / FULL_TRAVEL_TENTHS) * 100);
}

export function travelUnitSuffix(unit: TravelUnit): string {
  return unit === 'mm' ? 'mm' : '%';
}

/** '1.2 mm' or '30%'. */
export function formatTravel(tenths: number, unit: TravelUnit): string {
  const n = toDisplayTravel(tenths, unit);
  return unit === 'mm' ? `${n.toFixed(1)} mm` : `${n}%`;
}
