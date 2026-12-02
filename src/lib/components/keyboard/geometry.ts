import type { LayoutKey } from '../../device/layout';

/** A point in key units, in the layout's own coordinates (KLE x/y, not shifted by minX/minY). */
export type Point = readonly [x: number, y: number];

/** Axis-aligned rectangle in key units. */
export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** Space between neighbouring caps, in key units; each cap is drawn inset by half of it. */
export const KEY_GAP = 0.06;

/** The drawn cap's corners (clockwise from top-left), rotated around the key's rotation origin. */
export function keyCorners(key: LayoutKey, inset = KEY_GAP / 2): Point[] {
  const left = key.x + inset;
  const top = key.y + inset;
  const right = key.x + key.w - inset;
  const bottom = key.y + key.h - inset;
  const square: Point[] = [
    [left, top],
    [right, top],
    [right, bottom],
    [left, bottom],
  ];
  if (!key.r) return square;
  const rad = (key.r * Math.PI) / 180;
  const cos = Math.cos(rad);
  const sin = Math.sin(rad);
  return square.map(([x, y]) => {
    const dx = x - key.rx;
    const dy = y - key.ry;
    return [key.rx + dx * cos - dy * sin, key.ry + dx * sin + dy * cos] as const;
  });
}

export function keyCenter(key: LayoutKey): Point {
  const corners = keyCorners(key, 0);
  return [(corners[0][0] + corners[2][0]) / 2, (corners[0][1] + corners[2][1]) / 2];
}

/** Rectangle spanning two corner points given in any order. */
export function rectFrom(a: Point, b: Point): Rect {
  return { x: Math.min(a[0], b[0]), y: Math.min(a[1], b[1]), w: Math.abs(a[0] - b[0]), h: Math.abs(a[1] - b[1]) };
}

function project(points: readonly Point[], axis: Point): [number, number] {
  let min = Infinity;
  let max = -Infinity;
  for (const [x, y] of points) {
    const p = x * axis[0] + y * axis[1];
    if (p < min) min = p;
    if (p > max) max = p;
  }
  return [min, max];
}

/** Whether the rectangle overlaps the drawn cap (separating axis test; touching edges do not count). */
export function rectHitsKey(rect: Rect, key: LayoutKey): boolean {
  const cap = keyCorners(key);
  const box: Point[] = [
    [rect.x, rect.y],
    [rect.x + rect.w, rect.y],
    [rect.x + rect.w, rect.y + rect.h],
    [rect.x, rect.y + rect.h],
  ];
  const rad = (key.r * Math.PI) / 180;
  const axes: Point[] = [
    [1, 0],
    [0, 1],
    [Math.cos(rad), Math.sin(rad)],
    [-Math.sin(rad), Math.cos(rad)],
  ];
  return axes.every((axis) => {
    const [a0, a1] = project(box, axis);
    const [b0, b1] = project(cap, axis);
    return a0 < b1 && b0 < a1;
  });
}

/** Keys whose drawn cap overlaps the rectangle. */
export function keysInRect<K extends LayoutKey>(keys: readonly K[], rect: Rect): K[] {
  return keys.filter((key) => rectHitsKey(rect, key));
}

/** The key whose drawn cap contains the point, if any. */
export function keyAt<K extends LayoutKey>(keys: readonly K[], point: Point): K | undefined {
  const [px, py] = point;
  return keys.find((key) => {
    const rad = (-key.r * Math.PI) / 180;
    const dx = px - key.rx;
    const dy = py - key.ry;
    const x = key.r ? key.rx + dx * Math.cos(rad) - dy * Math.sin(rad) : px;
    const y = key.r ? key.ry + dx * Math.sin(rad) + dy * Math.cos(rad) : py;
    const inset = KEY_GAP / 2;
    return x >= key.x + inset && x <= key.x + key.w - inset && y >= key.y + inset && y <= key.y + key.h - inset;
  });
}
