/**
 * Geometry, keyboard stepping and unit conversion for the vertical travel tracks. A track draws the
 * switch's real travel: 0 (key at rest) at the top, `span` (bottomed out) at the bottom, so moving
 * a handle down means pressing deeper. Values are in 0.1 mm units (fractional on finer boards).
 */
import { FULL_TRAVEL } from '../../protocol/analog';
import type { TravelUnit } from '../../state/appearance';

/** Arrow and page steps in 0.1 mm for standard 0.1 mm resolution boards. */
export const STEP = 1;
export const PAGE_STEP = 10;

function quantize(raw: number, step: number): number {
  return Number((Math.round(raw / step) * step).toFixed(4));
}

/** Pixels from the top of a `height` px track to `units` of travel. */
export const unitsToY = (units: number, height: number, span = FULL_TRAVEL): number => (Math.min(span, Math.max(0, units)) / span) * height;

/** Travel at `y` px from the top of a `height` px track, clamped to [min, max] and rounded to `step`. */
export function yToUnits(y: number, height: number, min: number, max: number, span = FULL_TRAVEL, step = STEP): number {
  const raw = height > 0 ? (y / height) * span : min;
  return Math.min(max, Math.max(min, quantize(raw, step)));
}

/**
 * Value after a key press on a vertical track, or undefined for keys the track ignores. Keys move the
 * handle the way they point: Down/PageDown go deeper, Up/PageUp shallower, Home is the shallowest
 * allowed value and End the deepest. Right/Left mirror Down/Up for users who expect horizontal sliders.
 */
export function stepFor(key: string, value: number, min: number, max: number, step = STEP): number | undefined {
  const page = step >= 1 ? PAGE_STEP : 1;
  const delta: Record<string, number> = {
    ArrowDown: step,
    ArrowRight: step,
    ArrowUp: -step,
    ArrowLeft: -step,
    PageDown: page,
    PageUp: -page,
  };
  let next: number;
  if (key === 'Home') next = min;
  else if (key === 'End') next = max;
  else if (key in delta) next = quantize(value + delta[key], step);
  else return undefined;
  return Math.min(max, Math.max(min, next));
}

/** One step in the display unit: the numeric fields' `step`. */
export const displayStep = (unit: TravelUnit, span = FULL_TRAVEL, step = STEP): number =>
  unit === 'percent' ? Number(((step / span) * 100).toFixed(2)) : Number((step / 10).toFixed(4));

/** A number typed in the display unit back to 0.1 mm units, clamped; undefined for non-numbers. */
export function fromDisplay(
  value: number,
  unit: TravelUnit,
  min: number,
  max: number,
  span = FULL_TRAVEL,
  step = STEP,
): number | undefined {
  if (!Number.isFinite(value)) return undefined;
  const units = unit === 'percent' ? (value / 100) * span : value * 10;
  return Math.min(max, Math.max(min, quantize(units, step)));
}

/** Text for a numeric field in the display unit: "1.2", "0.67", or "30". */
export function toDisplayText(units: number, unit: TravelUnit, span = FULL_TRAVEL, step = STEP): string {
  if (unit === 'mm') {
    const decimals = step < 0.1 ? 3 : step < 1 ? 2 : 1;
    return (units / 10).toFixed(decimals);
  }
  const pct = (units / span) * 100;
  return Number.isInteger(pct) ? String(pct) : pct.toFixed(1);
}

/** Formatted distance with unit suffix, matching the precision of `step`. */
export function formatTravelValue(units: number, unit: TravelUnit, span = FULL_TRAVEL, step = STEP): string {
  const text = toDisplayText(units, unit, span, step);
  return unit === 'percent' ? `${text}%` : `${text} mm`;
}

export interface RulerTick {
  units: number;
  /** Whole millimetre (labelled); half millimetre ticks are `mid`; the rest are 0.1 mm ticks. */
  kind: 'major' | 'mid' | 'minor';
  label?: string;
}

/** Ruler ticks every 0.1 mm across the full travel, labelled each millimetre (and at the bottom end). */
export function rulerTicks(unit: TravelUnit, span = FULL_TRAVEL): RulerTick[] {
  const count = Math.floor(span);
  return Array.from({ length: count + 1 }, (_, units) => {
    const endLabel = units === count && span % 10 !== 0 && span % 10 >= 5;
    if (units % 10 === 0 || endLabel) {
      const pct = (units / span) * 100;
      const pctLabel = Number.isInteger(pct) ? `${pct}` : `${Math.round(pct)}`;
      const mmLabel = units % 10 === 0 ? `${units / 10}` : (units / 10).toFixed(1);
      return { units, kind: 'major', label: unit === 'percent' ? pctLabel : mmLabel };
    }
    return { units, kind: units % 5 === 0 ? 'mid' : 'minor' };
  });
}
