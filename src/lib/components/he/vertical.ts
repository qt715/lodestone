/**
 * Geometry, keyboard stepping and unit conversion for the vertical travel tracks. A track draws the
 * switch's real travel: 0 (key at rest) at the top, FULL_TRAVEL (bottomed out) at the bottom, so
 * moving a handle down means pressing deeper. Values are firmware units of 0.1 mm.
 */
import { FULL_TRAVEL } from '../../protocol/analog';
import type { TravelUnit } from '../../state/appearance';

/** Pixels from the top of a `height` px track to `units` of travel. */
export const unitsToY = (units: number, height: number, span = FULL_TRAVEL): number => (Math.min(span, Math.max(0, units)) / span) * height;

/** Travel at `y` px from the top of a `height` px track, clamped to [min, max] and rounded to 0.1 mm. */
export function yToUnits(y: number, height: number, min: number, max: number, span = FULL_TRAVEL): number {
  const raw = height > 0 ? (y / height) * span : min;
  return Math.min(max, Math.max(min, Math.round(raw)));
}

/** Arrow and page steps in 0.1 mm. */
export const STEP = 1;
export const PAGE_STEP = 10;

/**
 * Value after a key press on a vertical track, or undefined for keys the track ignores. Keys move the
 * handle the way they point: Down/PageDown go deeper, Up/PageUp shallower, Home is the shallowest
 * allowed value and End the deepest. Right/Left mirror Down/Up for users who expect horizontal sliders.
 */
export function stepFor(key: string, value: number, min: number, max: number): number | undefined {
  const delta: Record<string, number> = {
    ArrowDown: STEP,
    ArrowRight: STEP,
    ArrowUp: -STEP,
    ArrowLeft: -STEP,
    PageDown: PAGE_STEP,
    PageUp: -PAGE_STEP,
  };
  let next: number;
  if (key === 'Home') next = min;
  else if (key === 'End') next = max;
  else if (key in delta) next = value + delta[key];
  else return undefined;
  return Math.min(max, Math.max(min, next));
}

/** One 0.1 mm step in the display unit: the numeric fields' `step`. */
export const displayStep = (unit: TravelUnit): number => (unit === 'percent' ? 100 / FULL_TRAVEL : 0.1);

/** A number typed in the display unit back to 0.1 mm, clamped; undefined for non-numbers. */
export function fromDisplay(value: number, unit: TravelUnit, min: number, max: number): number | undefined {
  if (!Number.isFinite(value)) return undefined;
  const units = unit === 'percent' ? (value / 100) * FULL_TRAVEL : value * 10;
  return Math.min(max, Math.max(min, Math.round(units)));
}

/** Text for a numeric field in the display unit: "1.2" or "30" (percent keeps one decimal when it has one, e.g. 2.5). */
export function toDisplayText(units: number, unit: TravelUnit): string {
  if (unit === 'mm') return (units / 10).toFixed(1);
  const pct = (units / FULL_TRAVEL) * 100;
  return Number.isInteger(pct) ? String(pct) : pct.toFixed(1);
}

export interface RulerTick {
  units: number;
  /** Whole millimetre (labelled); half millimetre ticks are `mid`; the rest are 0.1 mm ticks. */
  kind: 'major' | 'mid' | 'minor';
  label?: string;
}

/** Ruler ticks every 0.1 mm across the full travel, labelled each millimetre (0–4 or 0–100 %). */
export function rulerTicks(unit: TravelUnit, span = FULL_TRAVEL): RulerTick[] {
  return Array.from({ length: span + 1 }, (_, units) => {
    if (units % 10 === 0) return { units, kind: 'major', label: unit === 'percent' ? `${(units / span) * 100}` : `${units / 10}` };
    return { units, kind: units % 5 === 0 ? 'mid' : 'minor' };
  });
}
