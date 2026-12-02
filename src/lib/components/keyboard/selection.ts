import { keyId, type LayoutKey } from '../../device/layout';
import { keyCenter } from './geometry';
import { tapKeycode } from './physical';

/** Base-layer QMK keycode of a key, when known. */
export type KeycodeOf = (key: LayoutKey) => number | undefined;

/** How a set of keys combines with the current selection. */
export type Combine = 'replace' | 'add' | 'toggle' | 'subtract';

export function combine(selected: ReadonlySet<string>, ids: Iterable<string>, how: Combine): Set<string> {
  if (how === 'replace') return new Set(ids);
  const next = new Set(selected);
  for (const id of ids) {
    if (how === 'add' || (how === 'toggle' && !next.has(id))) next.add(id);
    else next.delete(id);
  }
  return next;
}

export const selectAll = (keys: readonly LayoutKey[]): Set<string> => new Set(keys.map(keyId));

export const selectNone = (): Set<string> => new Set();

export function invert(keys: readonly LayoutKey[], selected: ReadonlySet<string>): Set<string> {
  return new Set(keys.map(keyId).filter((id) => !selected.has(id)));
}

/** Keys wired to one matrix row. */
export function byMatrixRow(keys: readonly LayoutKey[], row: number): Set<string> {
  return new Set(keys.filter((key) => key.row === row).map(keyId));
}

/**
 * Keys grouped into the rows a person sees, top to bottom: a key joins the row above when its
 * centre is less than half a unit lower than that row's first key (rotated clusters included).
 */
export function visualRows(keys: readonly LayoutKey[]): Set<string>[] {
  const sorted = keys.map((key) => ({ id: keyId(key), y: keyCenter(key)[1] })).sort((a, b) => a.y - b.y);
  const rows: { y: number; ids: Set<string> }[] = [];
  for (const { id, y } of sorted) {
    const last = rows.at(-1);
    if (last && y - last.y < 0.5) last.ids.add(id);
    else rows.push({ y, ids: new Set([id]) });
  }
  return rows.map((row) => row.ids);
}

/** Keys whose tap keycode (see {@link tapKeycode}) passes `test`. */
export function byKeycode(keys: readonly LayoutKey[], keycodeOf: KeycodeOf, test: (keycode: number) => boolean): Set<string> {
  const out = new Set<string>();
  for (const key of keys) {
    const code = keycodeOf(key);
    const tap = code === undefined ? undefined : tapKeycode(code);
    if (tap !== undefined && test(tap)) out.add(keyId(key));
  }
  return out;
}

const KC_A = 0x04;
const KC_Z = 0x1d;
const WASD = [0x1a, 0x04, 0x16, 0x07];
const ARROWS = [0x4f, 0x50, 0x51, 0x52];

export const letters = (keys: readonly LayoutKey[], keycodeOf: KeycodeOf): Set<string> =>
  byKeycode(keys, keycodeOf, (kc) => kc >= KC_A && kc <= KC_Z);

export const wasd = (keys: readonly LayoutKey[], keycodeOf: KeycodeOf): Set<string> =>
  byKeycode(keys, keycodeOf, (kc) => WASD.includes(kc));

export const arrows = (keys: readonly LayoutKey[], keycodeOf: KeycodeOf): Set<string> =>
  byKeycode(keys, keycodeOf, (kc) => ARROWS.includes(kc));
