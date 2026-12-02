/**
 * Pure helpers for the Hall-effect panels: unit formatting, per-key summaries, the firmware's trigger
 * state machine (for drawing live thresholds) and calibration checks.
 * Firmware references: analog_matrix.c update_key_config(), action_rapid_trigger.c, action_regular_trigger.c.
 */
import {
  AdvancedMode,
  BasicMode,
  FULL_TRAVEL,
  MAX_ACTUATION,
  PROFILE_NAME_MAX_WRITE,
  resolveKeyConfig,
  type KeyConfig,
  type MatrixPos,
  type Profile,
  type ResolvedKeyConfig,
} from '../../protocol/analog';

/** Firmware travel resolution: one 0.1 mm step is TRAVEL_SCALE raw travel units. */
export const TRAVEL_SCALE = 6;
/** Rapid-trigger releases are suppressed this deep (0.1 mm), so a bottomed-out key does not chatter. */
const BOTTOM_DEAD_ZONE = 38;
/** CONTINUOUS_RAPID_TRIGGER_TOP_DEAD_ZONE in action_rapid_trigger.c (0.1 mm). */
const CONTINUOUS_TOP_DEAD_ZONE = 1;
/** Regular deactuation sits this far (0.1 mm) above the actuation point. */
const REGULAR_HYSTERESIS = 3;

export const MIN_ACTUATION = 1;
export { MAX_ACTUATION };
export const MIN_SENSITIVITY = 1;
/**
 * The 6-bit field stores up to 6.3 mm, but update_key_config multiplies it by TRAVEL_SCALE into a
 * uint8_t, which wraps above 4.2 mm; 4.0 mm (the full travel) is the useful maximum.
 */
export const MAX_SENSITIVITY_UI = FULL_TRAVEL;

/** 0.1 mm units to a "2.0" string. */
export const mm = (units: number): string => (units / 10).toFixed(1);

export const MODE_LABEL: Record<BasicMode, string> = {
  [BasicMode.Global]: 'Global',
  [BasicMode.Regular]: 'Regular',
  [BasicMode.Rapid]: 'Rapid Trigger',
  [BasicMode.RapidContinuous]: 'Continuous RT',
};

export const MODE_SHORT: Record<BasicMode, string> = {
  [BasicMode.Global]: '',
  [BasicMode.Regular]: '',
  [BasicMode.Rapid]: 'RT',
  [BasicMode.RapidContinuous]: 'CRT',
};

export const ADVANCED_LABEL: Record<AdvancedMode, string> = {
  [AdvancedMode.None]: '',
  [AdvancedMode.Dks]: 'DKS',
  [AdvancedMode.Gamepad]: 'Pad',
  [AdvancedMode.Toggle]: 'Tgl',
};

export const isRapid = (mode: BasicMode): boolean => mode === BasicMode.Rapid || mode === BasicMode.RapidContinuous;

/** Whether a key stores any basic setting of its own instead of following the profile's global one. */
export const overridesGlobal = (k: KeyConfig): boolean =>
  k.mode !== BasicMode.Global || k.actuation !== 0 || k.rtPress !== 0 || k.rtRelease !== 0;

/** Single value shared by every item, or undefined when they differ (or there are none). */
export function common<T>(values: readonly T[]): T | undefined {
  if (values.length === 0) return undefined;
  return values.every((v) => v === values[0]) ? values[0] : undefined;
}

export type TravelField = 'mode' | 'actuation' | 'rtPress' | 'rtRelease';
const FIELDS: TravelField[] = ['mode', 'actuation', 'rtPress', 'rtRelease'];

export interface SelectionSummary {
  count: number;
  /** Keys with a stored basic override. */
  overridden: number;
  /** Effective values when all keys agree, else undefined (mixed). */
  mode?: BasicMode;
  actuation?: number;
  rtPress?: number;
  rtRelease?: number;
  /** Fields every selected key leaves at 0, i.e. takes from the global setting. */
  inherits: Record<TravelField, boolean>;
  /** Every key releases with the same sensitivity it presses with. */
  linked: boolean;
}

export function summarize(profile: Profile, keys: readonly MatrixPos[]): SelectionSummary {
  const configs = keys.map(({ row, col }) => profile.keys[row][col]);
  const resolved = configs.map((k) => resolveKeyConfig(profile, k));
  const inherits = Object.fromEntries(FIELDS.map((f) => [f, configs.length > 0 && configs.every((k) => k[f] === 0)])) as Record<
    TravelField,
    boolean
  >;
  return {
    count: keys.length,
    overridden: configs.filter(overridesGlobal).length,
    mode: common(resolved.map((r) => r.mode)),
    actuation: common(resolved.map((r) => r.actuation)),
    rtPress: common(resolved.map((r) => r.rtPress)),
    rtRelease: common(resolved.map((r) => r.rtRelease)),
    inherits,
    linked: resolved.every((r) => r.rtRelease === r.rtPress),
  };
}

/** Stored basic fields to change; absent fields keep each key's (or the global) stored value. */
export type TravelPatch = Partial<Pick<KeyConfig, TravelField>>;

export interface TravelWrite {
  mode: BasicMode;
  actuation: number;
  rtPress: number;
  rtRelease: number;
  keys: MatrixPos[];
}

/**
 * SET_TRAVEL writes all four fields to every key in its mask, so changing one field on keys that
 * differ in the others takes one write per distinct resulting configuration. A function patch is
 * evaluated per key with its effective settings (e.g. "release = this key's press").
 */
export function planKeyWrites(
  profile: Profile,
  keys: readonly MatrixPos[],
  patch: TravelPatch | ((resolved: ResolvedKeyConfig) => TravelPatch),
): TravelWrite[] {
  const groups = new Map<string, TravelWrite>();
  for (const pos of keys) {
    const stored = profile.keys[pos.row][pos.col];
    const k = { ...stored, ...(typeof patch === 'function' ? patch(resolveKeyConfig(profile, stored)) : patch) };
    const id = `${k.mode},${k.actuation},${k.rtPress},${k.rtRelease}`;
    const group = groups.get(id);
    if (group) group.keys.push(pos);
    else groups.set(id, { mode: k.mode, actuation: k.actuation, rtPress: k.rtPress, rtRelease: k.rtRelease, keys: [pos] });
  }
  return [...groups.values()];
}

/** Patch that makes keys follow the global setting again. */
export const USE_GLOBAL: TravelPatch = { mode: BasicMode.Global, actuation: 0, rtPress: 0, rtRelease: 0 };

/**
 * Patch for a press-sensitivity change. While linked, release must follow: the global setting
 * expresses that as release 0, but a key's release 0 means "use the global release", so keys store
 * the value itself.
 */
export function pressPatch(scope: 'global' | 'keys', value: number, linked: boolean): TravelPatch {
  if (!linked) return { rtPress: value };
  return { rtPress: value, rtRelease: scope === 'global' ? 0 : value };
}

export interface GlobalSetting {
  mode: BasicMode;
  actuation: number;
  rtPress: number;
  /** Resolved: the stored 0 shows as the press sensitivity it falls back to. */
  rtRelease: number;
  linked: boolean;
}

export function globalSetting(profile: Profile): GlobalSetting {
  const g = profile.global;
  return {
    mode: g.mode,
    actuation: g.actuation,
    rtPress: g.rtPress,
    rtRelease: g.rtRelease || g.rtPress,
    linked: g.rtRelease === 0 || g.rtRelease === g.rtPress,
  };
}

export const clampUnits = (v: number, min: number, max: number): number => Math.min(max, Math.max(min, Math.round(v)));

export interface TravelThresholds {
  /** Regular mode: the key releases once it rises above this (0.1 mm). */
  release: number;
  /** Rapid trigger: back above this depth the key leaves rapid trigger and needs the actuation point again. */
  reset?: number;
  /** Rapid trigger: re-presses happen from this depth down (the actuation point; the top dead zone for continuous). */
  rapidFrom?: number;
  /** Continuous RT: the band at the top that always releases (0..topDeadZone). */
  topDeadZone?: number;
  /** Rapid trigger: releases are ignored below this depth so a bottomed-out key does not chatter. */
  bottomDeadZone?: number;
}

/** Where the firmware's trigger state machine (see TriggerModel) changes state for a key's settings, for drawing. */
export function thresholds(mode: BasicMode | undefined, actuation: number): TravelThresholds {
  const release = Math.max(0, actuation - REGULAR_HYSTERESIS);
  if (mode === undefined || !isRapid(mode)) return { release };
  if (mode === BasicMode.RapidContinuous) {
    const top = Math.min(CONTINUOUS_TOP_DEAD_ZONE, release);
    return { release, reset: top, rapidFrom: top, topDeadZone: top, bottomDeadZone: BOTTOM_DEAD_ZONE };
  }
  return { release, reset: release, rapidFrom: actuation, bottomDeadZone: BOTTOM_DEAD_ZONE };
}

/** Cut a profile name to the bytes SET_PROFILE_NAME accepts without splitting a UTF-8 sequence. */
export function clampName(name: string, maxBytes = PROFILE_NAME_MAX_WRITE): string {
  const enc = new TextEncoder();
  let out = '';
  for (const ch of name) {
    if (enc.encode(out + ch).length > maxBytes) break;
    out += ch;
  }
  return out;
}

export const byteLength = (s: string): number => new TextEncoder().encode(s).length;

// ---- trigger model ---------------------------------------------------------------------------

enum TriggerState {
  RegularReleased,
  RegularPressed,
  RapidReleased,
  RapidPressed,
}

export interface TriggerSample {
  pressed: boolean;
  /** Travel (0.1 mm) at which the key would press next; undefined while pressed. */
  press?: number;
  /** Travel (0.1 mm) at which the key would release next; undefined while released. */
  release?: number;
}

/**
 * Replays the firmware's per-key trigger state machine over sampled travel so the live graph can draw
 * the thresholds that were in force. The firmware runs it every scan; fed with UI-rate samples it is
 * an approximation of the same thresholds, not a replacement for the reported pressed state.
 */
export class TriggerModel {
  private state = TriggerState.RegularReleased;
  private rapidActn = 0;
  private rapidDeactn = 0;
  private readonly actn: number;
  private readonly deactn: number;
  private readonly sens: number;
  private readonly sensRls: number;
  private readonly rapid: boolean;
  private readonly continuous: boolean;

  constructor(cfg: ResolvedKeyConfig) {
    this.actn = cfg.actuation * TRAVEL_SCALE;
    this.deactn = Math.max(0, cfg.actuation - REGULAR_HYSTERESIS) * TRAVEL_SCALE;
    this.sens = cfg.rtPress * TRAVEL_SCALE;
    this.sensRls = cfg.rtRelease * TRAVEL_SCALE;
    this.rapid = isRapid(cfg.mode);
    this.continuous = cfg.mode === BasicMode.RapidContinuous;
  }

  private get resetPt(): number {
    const top = CONTINUOUS_TOP_DEAD_ZONE * TRAVEL_SCALE;
    return this.continuous && top < this.deactn ? top : this.deactn;
  }

  /** Feed one raw travel sample (0.1 mm × TRAVEL_SCALE). */
  step(travel: number): TriggerSample {
    if (this.rapid) this.stepRapid(travel);
    else this.stepRegular(travel);
    return this.sample();
  }

  private stepRegular(travel: number): void {
    if (this.state === TriggerState.RegularPressed && (travel === 0 || travel < this.deactn)) this.state = TriggerState.RegularReleased;
    else if (this.state === TriggerState.RegularReleased && travel >= this.actn) this.state = TriggerState.RegularPressed;
  }

  private stepRapid(travel: number): void {
    let update = 0;
    const canRelease = () => travel <= this.rapidDeactn && travel < BOTTOM_DEAD_ZONE * TRAVEL_SCALE - this.sensRls;
    switch (this.state) {
      case TriggerState.RegularReleased:
        if (travel >= this.actn) {
          this.state = TriggerState.RegularPressed;
          update = 1;
        }
        break;
      case TriggerState.RapidPressed:
        if (travel > FULL_TRAVEL * TRAVEL_SCALE) break;
      // falls through: a rapid press releases exactly like the first one
      case TriggerState.RegularPressed:
        if (travel <= this.resetPt) this.state = TriggerState.RegularReleased;
        else if (canRelease()) {
          this.state = TriggerState.RapidReleased;
          update = -1;
        } else if (travel > this.rapidActn) update = 1;
        break;
      case TriggerState.RapidReleased:
        if (travel <= this.resetPt) this.state = TriggerState.RegularReleased;
        else if (travel >= this.rapidActn && travel >= (this.continuous ? 0 : this.actn)) {
          this.state = TriggerState.RapidPressed;
          update = 1;
        } else if (travel < this.rapidDeactn) update = -1;
        break;
    }
    if (update > 0) {
      this.rapidDeactn = Math.max(0, travel - this.sensRls);
      this.rapidActn = travel;
    } else if (update < 0) {
      this.rapidDeactn = travel;
      this.rapidActn = travel + this.sens;
    }
  }

  private sample(): TriggerSample {
    const u = (raw: number) => raw / TRAVEL_SCALE;
    switch (this.state) {
      case TriggerState.RegularReleased:
        return { pressed: false, press: u(this.actn) };
      case TriggerState.RegularPressed:
        return { pressed: true, release: u(this.rapid ? Math.max(this.rapidDeactn, this.resetPt) : this.deactn) };
      case TriggerState.RapidPressed:
        return { pressed: true, release: u(Math.max(this.rapidDeactn, this.resetPt)) };
      case TriggerState.RapidReleased:
        return { pressed: false, press: u(Math.max(this.rapidActn, this.continuous ? 0 : this.actn)) };
    }
  }
}

// ---- calibration -----------------------------------------------------------------------------

/** zero − full ADC span outside this range points at a bad magnet, sensor or calibration pass. */
export const CALIBRATION_RANGE = { min: 600, max: 1400 } as const;

export const isCalibrationOutlier = (zero: number, full: number): boolean => {
  const span = zero - full;
  return span < CALIBRATION_RANGE.min || span > CALIBRATION_RANGE.max;
};

/** Whether a key is marked in the firmware's per-row calibration bitmasks. */
export const isDone = (doneRows: readonly number[], { row, col }: MatrixPos): boolean => ((doneRows[row] ?? 0) & (1 << col)) !== 0;

// ---- heatmap ---------------------------------------------------------------------------------

/**
 * Cap fill for a travel depth (0.1 mm): interpolates the --travel-0..3 ramp across the full travel and
 * fades it into the cap colour near the top so resting keys stay neutral.
 */
export function travelFill(travel: number): string | undefined {
  if (travel <= 0) return undefined;
  const t = Math.min(1, travel / FULL_TRAVEL) * 3;
  const i = Math.min(2, Math.floor(t));
  const between = Math.round((t - i) * 100);
  const strength = Math.round(30 + 70 * Math.min(1, travel / 8));
  return `color-mix(in oklab, color-mix(in oklab, var(--travel-${i + 1}) ${between}%, var(--travel-${i})) ${strength}%, var(--cap))`;
}

/** The --travel-0..3 ramp colour for a depth (0.1 mm), shallow (0) to deep (FULL_TRAVEL). */
export function depthColor(travel: number): string {
  const t = (Math.min(FULL_TRAVEL, Math.max(0, travel)) / FULL_TRAVEL) * 3;
  const i = Math.min(2, Math.floor(t));
  return `color-mix(in oklab, var(--travel-${i + 1}) ${Math.round((t - i) * 100)}%, var(--travel-${i}))`;
}
