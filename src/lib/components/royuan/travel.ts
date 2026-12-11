import { isMatrixKey, type LayoutKey } from '../../device/layout';
import { common } from '../he/travel';
import { MODE_RAPID_TRIGGER, SLOTS, SWITCH, slotOf, type PerformanceColumn, type SlotWrite, type SwitchTable } from '../../protocol/royuan';
import type { TravelUnit } from '../../state/appearance';

export function switchSlot(key: LayoutKey): number | undefined {
  const slot = slotOf(key.row, key.col);
  return isMatrixKey(key) && slot >= 0 && slot < SLOTS ? slot : undefined;
}

export const kindOf = (mode: number): number => mode & (MODE_RAPID_TRIGGER - 1);
export const rapidOf = (mode: number): boolean => (mode & MODE_RAPID_TRIGGER) !== 0;

export const isPlain = (table: SwitchTable, slot: number): boolean => kindOf(table[SWITCH.MODE][slot]) === 0;

export const toCounts = (mm: number, unitMm: number): number => Math.round(mm / unitMm);
export const toTenths = (counts: number, unitMm: number): number => Number((counts * unitMm * 10).toFixed(4));
export const fromTenths = (tenths: number, unitMm: number): number => Math.round(tenths / 10 / unitMm);
export const toDisplay = (counts: number, unitMm: number, fullTravel: number, unit: TravelUnit): number =>
  unit === 'percent' ? (counts * unitMm * 100) / fullTravel : counts * unitMm;
export const formatDepth = (counts: number, unitMm: number, fullTravel: number, unit: TravelUnit): string =>
  toDisplay(counts, unitMm, fullTravel, unit).toFixed(unit === 'percent' || unitMm >= 0.01 ? 2 : 3);
export function fromDisplay(
  value: number,
  unitMm: number,
  fullTravel: number,
  unit: TravelUnit,
  min: number,
  max: number,
): number | undefined {
  if (!Number.isFinite(value)) return undefined;
  return Math.min(max, Math.max(min, toCounts(unit === 'percent' ? (value * fullTravel) / 100 : value, unitMm)));
}

export type DepthColumn = typeof SWITCH.ACTUATION | typeof SWITCH.RT_PRESS | typeof SWITCH.RT_RELEASE | typeof SWITCH.BOTTOM_DEAD_ZONE;
export type SwitchEdit =
  | { column: DepthColumn; value: number; linked?: boolean }
  | { rapid: boolean }
  | { link: true }
  | { preset: { rapid: boolean; actuation: number; press?: number; release?: number } };

function sensitivity(counts: number): number {
  // A factory value of zero is clamped by the apply step; present its effective minimum.
  return Math.max(1, counts);
}

export function summarize(table: SwitchTable, slots: readonly number[]) {
  const field = (column: DepthColumn) =>
    common(
      slots.map((s) => {
        const v = table[column][s];
        return column === SWITCH.RT_PRESS || column === SWITCH.RT_RELEASE ? sensitivity(v) : v;
      }),
    );
  return {
    rapid: common(slots.map((s) => rapidOf(table[SWITCH.MODE][s]))),
    actuation: field(SWITCH.ACTUATION),
    press: field(SWITCH.RT_PRESS),
    release: field(SWITCH.RT_RELEASE),
    deadZone: field(SWITCH.BOTTOM_DEAD_ZONE),
    linked: slots.length > 0 && slots.every((s) => sensitivity(table[SWITCH.RT_PRESS][s]) === sensitivity(table[SWITCH.RT_RELEASE][s])),
  };
}

/** Plan only changed values, never touching unknown release settings or advanced keys. */
export function planWrites(table: SwitchTable, slots: readonly number[], edit: SwitchEdit): SlotWrite[] {
  const writes: SlotWrite[] = [];
  const put = (column: PerformanceColumn, slot: number, value: number) => {
    if (table[column][slot] !== value) writes.push({ column, slot, value });
  };
  for (const slot of new Set(slots)) {
    if (slot < 0 || slot >= SLOTS || !isPlain(table, slot)) continue;
    if ('rapid' in edit) {
      const mode = table[SWITCH.MODE][slot];
      put(SWITCH.MODE, slot, edit.rapid ? mode | MODE_RAPID_TRIGGER : mode & ~MODE_RAPID_TRIGGER);
    } else if ('link' in edit) {
      put(SWITCH.RT_RELEASE, slot, sensitivity(table[SWITCH.RT_PRESS][slot]));
    } else if ('preset' in edit) {
      const { rapid, actuation, press, release } = edit.preset;
      const mode = table[SWITCH.MODE][slot];
      put(SWITCH.MODE, slot, rapid ? mode | MODE_RAPID_TRIGGER : mode & ~MODE_RAPID_TRIGGER);
      put(SWITCH.ACTUATION, slot, actuation);
      if (rapid && press !== undefined) put(SWITCH.RT_PRESS, slot, sensitivity(press));
      if (rapid && release !== undefined) put(SWITCH.RT_RELEASE, slot, sensitivity(release));
    } else {
      put(edit.column, slot, edit.value);
      if (edit.linked && (edit.column === SWITCH.RT_PRESS || edit.column === SWITCH.RT_RELEASE)) {
        put(edit.column === SWITCH.RT_PRESS ? SWITCH.RT_RELEASE : SWITCH.RT_PRESS, slot, edit.value);
      }
    }
  }
  return writes;
}

export function patchTable(table: SwitchTable, writes: readonly SlotWrite[]): SwitchTable {
  const next = { ...table };
  for (const { column, slot, value } of writes) {
    const c = column as PerformanceColumn;
    if (next[c] === table[c]) next[c] = table[c].slice();
    next[c][slot] = value;
  }
  return next;
}

/** Relative RT sensitivity guides, anchored at turning points confirmed by a reversal of at least
 * the press/release sensitivity. Small wiggles and bottom-out hops are ignored so the guides do
 * not jump during a hold. The stream does not report trigger state, so these remain distance guides
 * rather than a replay of the firmware. */
export class RapidGuides {
  private initialized = false;
  private low = 0;
  private high = 0;
  private direction = 0;

  step(travel: number, press: number, release: number, full: number): { press?: number; release?: number } {
    const pStep = sensitivity(press);
    const rStep = sensitivity(release);
    if (!this.initialized) {
      this.initialized = true;
      this.low = this.high = travel;
    } else if (this.direction > 0) {
      if (travel > this.high) this.high = travel;
      else if (this.high - travel >= rStep) {
        this.direction = -1;
        this.low = travel;
      }
    } else if (this.direction < 0) {
      if (travel < this.low) this.low = travel;
      else if (travel - this.low >= pStep) {
        this.direction = 1;
        this.high = travel;
      }
    } else if (travel > this.high) {
      this.high = travel;
      if (travel - this.low >= pStep) this.direction = 1;
    } else if (travel < this.low) {
      this.low = travel;
      if (this.high - travel >= rStep) this.direction = -1;
    }
    const p = this.low + pStep;
    const r = this.high - rStep;
    return { press: p <= full ? p : undefined, release: r >= 0 ? r : undefined };
  }
}

const GAP_SILENCE_MS = 20;
const GAP_PAIR_MS = 5;
const GAP_JUMP_MM = 1;

/** Flags travel reports that cross a firmware stream dropout: a >=1 mm jump after >=20 ms of
 * silence, including the firmware's stale-value-then-zero pair sent ~0.1 ms apart after silence.
 * Feed real HID reports only, not UI hold heartbeats. */
export class StreamGapDetector {
  private lastAt?: number;
  private lastCounts = 0;
  private lastDt = 0;

  step(at: number, counts: number, unitMm: number): boolean {
    if (this.lastAt === undefined) {
      this.lastAt = at;
      this.lastCounts = counts;
      return false;
    }
    const dt = at - this.lastAt;
    const jumpMm = Math.abs(counts - this.lastCounts) * unitMm;
    const gap = jumpMm >= GAP_JUMP_MM && (dt >= GAP_SILENCE_MS || (this.lastDt >= GAP_SILENCE_MS && dt < GAP_PAIR_MS));
    this.lastAt = at;
    this.lastCounts = counts;
    this.lastDt = dt;
    return gap;
  }
}
/**
 * Keep the highest observed travel per slot across calibration polls.
 * Column 254 reports live press travel that drops back to zero on key release rather than a cumulative table,
 * so callers must latch peaks. Returns `peak` unchanged when no slot increased to avoid redundant re-renders.
 */
export function mergeCalibrationProgress(peak: Uint16Array, sample: Uint16Array): Uint16Array {
  const len = Math.max(peak.length, sample.length);
  let changed = peak.length < len;
  if (!changed) {
    for (let i = 0; i < sample.length; i++) {
      if (sample[i] > peak[i]) {
        changed = true;
        break;
      }
    }
  }
  if (!changed) return peak;
  const out = new Uint16Array(len);
  out.set(peak);
  for (let i = 0; i < sample.length; i++) {
    if (sample[i] > out[i]) out[i] = sample[i];
  }
  return out;
}
