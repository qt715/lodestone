import type { HSV } from '../../protocol/rgb';

export function hsvCss([h, s, v]: HSV): string {
  const value = v / 255;
  const lightness = value * (1 - s / 510);
  const saturation = lightness === 0 || lightness === 1 ? 0 : (value - lightness) / Math.min(lightness, 1 - lightness);
  return `hsl(${(h * 360) / 255} ${saturation * 100}% ${lightness * 100}%)`;
}
