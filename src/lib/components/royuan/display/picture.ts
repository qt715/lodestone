export type FitMode = 'fit' | 'fill' | 'stretch';

/** Destination rectangle in screen pixels; position is 0 (start) to 100 (end) of the cropped area. */
export function pictureRect(
  sourceWidth: number,
  sourceHeight: number,
  width: number,
  height: number,
  mode: FitMode,
  positionX = 50,
  positionY = 50,
): { x: number; y: number; width: number; height: number } {
  if (mode === 'stretch') return { x: 0, y: 0, width, height };
  const scale = (mode === 'fit' ? Math.min : Math.max)(width / sourceWidth, height / sourceHeight);
  const w = sourceWidth * scale;
  const h = sourceHeight * scale;
  return {
    x: (width - w) * (mode === 'fit' ? 0.5 : positionX / 100),
    y: (height - h) * (mode === 'fit' ? 0.5 : positionY / 100),
    width: w,
    height: h,
  };
}

/** Expand the same 5:6:5 bits the wire encoder keeps back to 8-bit channels for the canvas. */
export function quantizePicture(rgba: Uint8ClampedArray): void {
  for (let i = 0; i < rgba.length; i += 4) {
    const r = rgba[i] >> 3;
    const g = rgba[i + 1] >> 2;
    const b = rgba[i + 2] >> 3;
    rgba[i] = (r << 3) | (r >> 2);
    rgba[i + 1] = (g << 2) | (g >> 4);
    rgba[i + 2] = (b << 3) | (b >> 2);
  }
}

export function pictureStorageKey(deviceId: number, slot: number, demo: boolean): string {
  return `lodestone.royuan.${demo ? 'demo.' : ''}${deviceId}.picture.${slot}`;
}
