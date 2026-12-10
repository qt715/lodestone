/**
 * Actuation / rapid-trigger presets: a few built-in starting points plus the user's own, stored in
 * localStorage. Pure parts only; presets.svelte.ts holds the reactive store.
 */
import { BasicMode, MAX_ACTUATION } from '../../protocol/analog';
import { MAX_SENSITIVITY_UI, MIN_ACTUATION, MIN_SENSITIVITY, type TravelPatch } from './travel';

export type PresetMode = BasicMode.Regular | BasicMode.Rapid | BasicMode.RapidContinuous;

export interface TravelPreset {
  id: string;
  name: string;
  mode: PresetMode;
  /** 0.1 mm (may be fractional to 0.01 mm / 0.005 mm on finer boards). */
  actuation: number;
  rtPress: number;
  rtRelease: number;
  builtin?: boolean;
}

export const PRESET_NAME_MAX = 24;

export const BUILTIN_PRESETS: readonly TravelPreset[] = [
  { id: 'typing', name: 'Typing', mode: BasicMode.Regular, actuation: 20, rtPress: 3, rtRelease: 3, builtin: true },
  { id: 'gaming', name: 'Gaming', mode: BasicMode.Rapid, actuation: 12, rtPress: 3, rtRelease: 3, builtin: true },
  { id: 'competitive', name: 'Competitive', mode: BasicMode.Rapid, actuation: 4, rtPress: 1, rtRelease: 1, builtin: true },
];

const PRESET_MODES: readonly number[] = [BasicMode.Regular, BasicMode.Rapid, BasicMode.RapidContinuous];
const inRange = (v: unknown, min: number, max: number): v is number => typeof v === 'number' && Number.isFinite(v) && v >= min && v <= max;

/** Resolve a preset's mode against what the connected board offers: boards with only continuous RT apply Rapid presets as Continuous RT. */
export function resolvePresetMode(mode: PresetMode, supported: readonly BasicMode[]): PresetMode | undefined {
  if (supported.includes(mode)) return mode;
  if (mode === BasicMode.Rapid && supported.includes(BasicMode.RapidContinuous)) return BasicMode.RapidContinuous;
  return undefined;
}

/** A stored preset if `raw` is a valid one, else undefined. */
export function validatePreset(raw: unknown): TravelPreset | undefined {
  if (typeof raw !== 'object' || raw === null) return undefined;
  const p = raw as Record<string, unknown>;
  if (typeof p.id !== 'string' || p.id === '') return undefined;
  if (typeof p.name !== 'string') return undefined;
  const name = p.name.trim().slice(0, PRESET_NAME_MAX);
  if (name === '') return undefined;
  if (!PRESET_MODES.includes(p.mode as number)) return undefined;
  if (!inRange(p.actuation, MIN_ACTUATION, MAX_ACTUATION)) return undefined;
  // Finer boards can store 0.01 mm (0.1 tenth) sensitivity; Keychron clamps to its own minimum when applying.
  if (!inRange(p.rtPress, 0.05, MAX_SENSITIVITY_UI) || !inRange(p.rtRelease, 0.05, MAX_SENSITIVITY_UI)) return undefined;
  return { id: p.id, name, mode: p.mode as PresetMode, actuation: p.actuation, rtPress: p.rtPress, rtRelease: p.rtRelease };
}

/** User presets from stored JSON; malformed text or entries are dropped instead of failing the page. */
export function parsePresets(json: string | null): TravelPreset[] {
  if (!json) return [];
  let data: unknown;
  try {
    data = JSON.parse(json);
  } catch {
    return [];
  }
  if (!Array.isArray(data)) return [];
  const seen = new Set<string>();
  return data.flatMap((raw) => {
    const p = validatePreset(raw);
    if (!p || seen.has(p.id)) return [];
    seen.add(p.id);
    return [p];
  });
}

/**
 * Stored fields that apply a preset on Keychron (0.1 mm integer units). The global setting stores a linked release
 * as 0 ("same as press"); a key's 0 would mean "use the global value", so keys store every field. Regular presets
 * leave the rapid-trigger fields as they are, so switching back to rapid trigger later finds them unchanged.
 */
export function presetPatch(p: TravelPreset, scope: 'global' | 'keys'): TravelPatch {
  const actuation = Math.min(MAX_ACTUATION, Math.max(MIN_ACTUATION, Math.round(p.actuation)));
  if (p.mode === BasicMode.Regular) return { mode: p.mode, actuation };
  const rtPress = Math.min(MAX_SENSITIVITY_UI, Math.max(MIN_SENSITIVITY, Math.round(p.rtPress)));
  const rtReleaseVal = Math.min(MAX_SENSITIVITY_UI, Math.max(MIN_SENSITIVITY, Math.round(p.rtRelease)));
  const rtRelease = scope === 'global' && rtReleaseVal === rtPress ? 0 : rtReleaseVal;
  return { mode: p.mode, actuation, rtPress, rtRelease };
}

export interface EffectiveTravel {
  mode?: BasicMode;
  actuation?: number;
  rtPress?: number;
  rtRelease?: number;
}

const sameDepth = (a: number | undefined, b: number): boolean => a !== undefined && Math.abs(a - b) < 1e-4;

/** Whether the effective setting is exactly what the preset sets (RT values only count in rapid modes). */
export function presetMatches(p: TravelPreset, cur: EffectiveTravel, supported?: readonly BasicMode[]): boolean {
  const targetMode = supported ? resolvePresetMode(p.mode, supported) : p.mode;
  if (targetMode === undefined || cur.mode !== targetMode || !sameDepth(cur.actuation, p.actuation)) return false;
  return targetMode === BasicMode.Regular || (sameDepth(cur.rtPress, p.rtPress) && sameDepth(cur.rtRelease, p.rtRelease));
}

/** A preset from the current effective setting; undefined while any field is mixed or the mode is not a preset mode. */
export function presetFrom(id: string, name: string, cur: EffectiveTravel): TravelPreset | undefined {
  return validatePreset({ id, name, ...cur });
}
