import type { HSV } from '../../../protocol/rgb';
import type { LightState } from '../../../protocol/royuan';

type RGB = Pick<LightState, 'r' | 'g' | 'b'>;

export function rgbToHsv({ r, g, b }: RGB): HSV {
  const max = Math.max(r, g, b);
  const delta = max - Math.min(r, g, b);
  if (delta === 0) return [0, 0, max];
  const hue = max === r ? (g - b) / delta : max === g ? (b - r) / delta + 2 : (r - g) / delta + 4;
  return [Math.round((((hue + 6) % 6) * 255) / 6), Math.round((delta * 255) / max), max];
}

export function hsvToRgb([h, s, v]: HSV): RGB {
  const hue = ((h % 255) * 6) / 255;
  const sector = Math.floor(hue);
  const chroma = (v * s) / 255;
  const x = chroma * (1 - Math.abs((hue % 2) - 1));
  const low = Math.round(v - chroma);
  const mid = Math.round(x + v - chroma);
  switch (sector) {
    case 0:
      return { r: v, g: mid, b: low };
    case 1:
      return { r: mid, g: v, b: low };
    case 2:
      return { r: low, g: v, b: mid };
    case 3:
      return { r: low, g: mid, b: v };
    case 4:
      return { r: mid, g: low, b: v };
    default:
      return { r: v, g: low, b: mid };
  }
}
