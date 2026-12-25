import keychron from './definitions/keychron';
import nj98Rust from './definitions/keydous_nj98cp_v4s_rust.json';
import type { Category } from '../keycodes';

/** One physical key, positioned in key units (1u = one standard keycap). */
export interface LayoutKey {
  /** Matrix position; -1/-1 for an encoder drawn without a switch (knob without push). */
  row: number;
  col: number;
  /** Top-left corner before rotation. */
  x: number;
  y: number;
  w: number;
  h: number;
  /** Rotation in degrees around (rx, ry), for ergonomic/split layouts. */
  r: number;
  rx: number;
  ry: number;
  /** KLE keycap colour from the VIA definition (alphas light, modifiers darker). */
  color: string;
  /** Rotary encoder index when this key is a knob (VIA label slot 9, `e<n>`). */
  encoder?: number;
  /** Layout option this key belongs to: [group, choice] (VIA label slot 3). */
  option?: readonly [group: number, choice: number];
}

/** Whether a key is a switch in the matrix (encoder-only knobs are not). */
export const isMatrixKey = (key: LayoutKey): boolean => key.row >= 0;

/**
 * Stable id used for selections: `"row,col"` for matrix keys, `"e<n>"` for encoder-only knobs.
 * Knobs that also press a switch keep their matrix id.
 */
export const keyId = (key: { row: number; col: number; encoder?: number }): string =>
  key.row < 0 && key.encoder !== undefined ? `e${key.encoder}` : `${key.row},${key.col}`;

export interface CustomKeycode {
  name: string;
  title: string;
  shortName: string;
  /** Picker tab; firmware-specific keycodes default to the keyboard's own tab. */
  category?: Category;
}

/** VIA layout option: a plain name is a toggle; [name, ...choices] is a dropdown. */
export type LayoutLabel = string | readonly string[];

export interface KeyboardDefinition {
  name: string;
  vendorId: number;
  productId: number;
  rows: number;
  cols: number;
  /** Keys of the selected layout options (the defaults unless produced by {@link selectLayout}). */
  keys: LayoutKey[];
  /** Every key of every layout option, as drawn in the KLE source. */
  allKeys: LayoutKey[];
  layoutLabels: LayoutLabel[];
  /** Bounding box of the drawn layout in key units (after rotation). */
  minX: number;
  minY: number;
  width: number;
  height: number;
  /** Firmware-specific keycodes, in QK_KB order starting at 0x7E00. */
  customKeycodes: CustomKeycode[];
  /** Where the definition came from: shipped with the app, or imported by the user. */
  source: 'bundled' | 'imported';
  /** The raw VIA definition (menus, keycodes) for panels that need more than the layout. */
  via: ViaDefinition;
}

/** VIA keyboard definition (v3 JSON as used by usevia.app; the fields this app reads). */
export interface ViaDefinition {
  name: string;
  vendorId: string;
  productId: string;
  matrix: { rows: number; cols: number };
  layouts: { keymap: unknown[][]; labels?: LayoutLabel[] };
  menus?: unknown[];
  keycodes?: string[];
  customKeycodes?: CustomKeycode[];
}

type KleProps = { x?: number; y?: number; w?: number; h?: number; c?: string; r?: number; rx?: number; ry?: number };

export interface Bounds {
  minX: number;
  minY: number;
  width: number;
  height: number;
}

/** Corners of a key after rotation, for the bounding box. */
function corners(k: LayoutKey): [number, number][] {
  const rad = (k.r * Math.PI) / 180;
  const [cos, sin] = [Math.cos(rad), Math.sin(rad)];
  return [
    [k.x, k.y],
    [k.x + k.w, k.y],
    [k.x, k.y + k.h],
    [k.x + k.w, k.y + k.h],
  ].map(([px, py]) => {
    const [dx, dy] = [px - k.rx, py - k.ry];
    return [k.rx + dx * cos - dy * sin, k.ry + dx * sin + dy * cos] as [number, number];
  });
}

export function bounds(keys: readonly LayoutKey[]): Bounds {
  const points = keys.flatMap(corners);
  const minX = Math.min(...points.map((p) => p[0]));
  const minY = Math.min(...points.map((p) => p[1]));
  return { minX, minY, width: Math.max(...points.map((p) => p[0])) - minX, height: Math.max(...points.map((p) => p[1])) - minY };
}

/**
 * KLE parser covering what VIA definitions use, following kle-serial's semantics: rotation
 * clusters (r/rx/ry reset the cursor to the rotation origin), and each new row returning to rx.
 * Secondary rectangles (x2/y2/w2/h2, ISO Enter) are drawn as the primary rectangle only.
 * Returns every key including all layout options; decorative keys without a matrix position or
 * encoder (logos, labels) are skipped.
 */
export function parseKle(rows: unknown[][]): LayoutKey[] {
  const keys: LayoutKey[] = [];
  const cur = { x: 0, y: 0, w: 1, h: 1, r: 0, rx: 0, ry: 0, color: '#cccccc' };
  const cluster = { x: 0, y: 0 };
  for (const row of rows) {
    for (const item of row) {
      if (typeof item === 'object' && item !== null) {
        const p = item as KleProps;
        if (p.r !== undefined) cur.r = p.r;
        if (p.rx !== undefined) {
          cur.rx = cluster.x = p.rx;
          cur.x = cluster.x;
          cur.y = cluster.y;
        }
        if (p.ry !== undefined) {
          cur.ry = cluster.y = p.ry;
          cur.x = cluster.x;
          cur.y = cluster.y;
        }
        cur.x += p.x ?? 0;
        cur.y += p.y ?? 0;
        cur.w = p.w ?? cur.w;
        cur.h = p.h ?? cur.h;
        cur.color = p.c ?? cur.color;
        continue;
      }
      const labels = String(item).split('\n');
      const [row, col] = labels[0].split(',').map((s) => Number(s.trim()));
      const encoder = /^e(\d+)$/.exec(labels[9] ?? '')?.[1];
      const option = labels[3] ? labels[3].split(',').map(Number) : undefined;
      const matrix = Number.isInteger(row) && Number.isInteger(col);
      if (matrix || encoder !== undefined) {
        keys.push({
          row: matrix ? row : -1,
          col: matrix ? col : -1,
          x: cur.x,
          y: cur.y,
          w: cur.w,
          h: cur.h,
          r: cur.r,
          rx: cur.rx,
          ry: cur.ry,
          color: cur.color,
          ...(encoder !== undefined && { encoder: Number(encoder) }),
          ...(option && option.length === 2 && option.every(Number.isInteger) && { option: [option[0], option[1]] as const }),
        });
      }
      cur.x += cur.w;
      cur.w = 1;
      cur.h = 1;
    }
    cur.y += 1;
    cur.x = cur.rx;
  }
  return keys;
}

/**
 * Keys for the chosen layout options (`options[group]` = choice, missing groups = 0). Like VIA,
 * a non-default choice is moved so its top-left lines up with choice 0's, because KLE sources
 * draw the alternatives off to the side of the board.
 */
export function layoutKeys(allKeys: readonly LayoutKey[], options: readonly number[] = []): LayoutKey[] {
  const groups = new Map<number, Map<number, LayoutKey[]>>();
  for (const k of allKeys) {
    if (!k.option) continue;
    const [g, c] = k.option;
    const choices = groups.get(g) ?? new Map<number, LayoutKey[]>();
    choices.set(c, [...(choices.get(c) ?? []), k]);
    groups.set(g, choices);
  }
  const shift = new Map<LayoutKey, [number, number]>();
  for (const [g, choices] of groups) {
    const chosen = options[g] ?? 0;
    const base = choices.get(0);
    const pick = choices.get(chosen);
    if (!base || !pick || chosen === 0) continue;
    const [bx, by] = [Math.min(...base.map((k) => k.x)), Math.min(...base.map((k) => k.y))];
    const [px, py] = [Math.min(...pick.map((k) => k.x)), Math.min(...pick.map((k) => k.y))];
    for (const k of pick) shift.set(k, [bx - px, by - py]);
  }
  return allKeys
    .filter((k) => !k.option || k.option[1] === (options[k.option[0]] ?? 0))
    .map((k) => {
      const d = shift.get(k);
      return d ? { ...k, x: k.x + d[0], y: k.y + d[1], rx: k.rx + d[0], ry: k.ry + d[1] } : k;
    });
}

/** The definition redrawn for the chosen layout options (see {@link layoutKeys}). */
export function selectLayout(definition: KeyboardDefinition, options: readonly number[]): KeyboardDefinition {
  const keys = layoutKeys(definition.allKeys, options);
  return { ...definition, keys, ...bounds(keys) };
}

export function loadDefinition(def: ViaDefinition, source: KeyboardDefinition['source']): KeyboardDefinition {
  if (!def?.layouts?.keymap || !def.matrix || def.vendorId === undefined || def.productId === undefined) {
    throw new Error('not a VIA keyboard definition (needs vendorId, productId, matrix and layouts.keymap)');
  }
  const allKeys = parseKle(def.layouts.keymap);
  const keys = layoutKeys(allKeys);
  return {
    name: def.name,
    vendorId: Number(def.vendorId),
    productId: Number(def.productId),
    rows: def.matrix.rows,
    cols: def.matrix.cols,
    keys,
    allKeys,
    layoutLabels: def.layouts.labels ?? [],
    ...bounds(keys),
    customKeycodes: def.customKeycodes ?? [],
    source,
    via: def,
  };
}

/** Definitions shipped with the app. */
export const BUNDLED_DEFINITIONS: KeyboardDefinition[] = [...keychron, nj98Rust].map((d) =>
  loadDefinition(d as unknown as ViaDefinition, 'bundled'),
);

/** Imported definitions win over bundled ones, so a user can fix or replace a shipped layout. */
export function findDefinition(
  vendorId: number,
  productId: number,
  imported: readonly KeyboardDefinition[] = [],
): KeyboardDefinition | undefined {
  const match = (d: KeyboardDefinition) => d.vendorId === vendorId && d.productId === productId;
  return imported.find(match) ?? BUNDLED_DEFINITIONS.find(match);
}

/** The keyboard the demo (mock firmware) simulates: Keychron K2 HE ANSI. */
export const DEMO_DEFINITION: KeyboardDefinition = findDefinition(0x3434, 0x0e20)!;
