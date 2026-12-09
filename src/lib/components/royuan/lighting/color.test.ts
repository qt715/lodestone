import { expect, test } from 'bun:test';
import { hsvToRgb, rgbToHsv } from './color';

test('HSV picker endpoints, primaries and grayscale use RGB bytes', () => {
  expect(hsvToRgb([0, 255, 255])).toEqual({ r: 255, g: 0, b: 0 });
  expect(hsvToRgb([255, 255, 255])).toEqual({ r: 255, g: 0, b: 0 });
  expect(hsvToRgb([85, 255, 255])).toEqual({ r: 0, g: 255, b: 0 });
  expect(hsvToRgb([170, 255, 255])).toEqual({ r: 0, g: 0, b: 255 });
  expect(hsvToRgb([72, 0, 100])).toEqual({ r: 100, g: 100, b: 100 });
  expect(hsvToRgb([72, 255, 0])).toEqual({ r: 0, g: 0, b: 0 });
  expect(rgbToHsv({ r: 0, g: 255, b: 0 })).toEqual([85, 255, 255]);
  expect(rgbToHsv({ r: 180, g: 180, b: 180 })).toEqual([0, 0, 180]);
});

test('RGB readback is representable in the 8-bit HSV picker with only quantization error', () => {
  for (const r of [0, 1, 64, 128, 254, 255]) {
    for (const g of [0, 10, 73, 150, 220, 255]) {
      for (const b of [0, 18, 99, 135, 240, 255]) {
        const roundtrip = hsvToRgb(rgbToHsv({ r, g, b }));
        expect(Math.max(Math.abs(r - roundtrip.r), Math.abs(g - roundtrip.g), Math.abs(b - roundtrip.b))).toBeLessThanOrEqual(4);
      }
    }
  }
});
