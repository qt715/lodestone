import { describe, expect, test } from 'bun:test';
import { picturePixels } from '../../../protocol/royuan';
import { pictureRect, pictureStorageKey, quantizePicture } from './picture';

describe('picture fitting', () => {
  test('fit centers the whole image and leaves room for the background', () => {
    expect(pictureRect(200, 200, 160, 80, 'fit')).toEqual({ x: 40, y: 0, width: 80, height: 80 });
    expect(pictureRect(400, 100, 160, 80, 'fit')).toEqual({ x: 0, y: 20, width: 160, height: 40 });
  });

  test('fill can pan to either edge of the crop without exposing the background', () => {
    expect(pictureRect(200, 200, 160, 80, 'fill')).toEqual({ x: 0, y: -40, width: 160, height: 160 });
    expect(pictureRect(200, 200, 160, 80, 'fill', 50, 100)).toEqual({ x: 0, y: -80, width: 160, height: 160 });
    expect(pictureRect(400, 100, 160, 80, 'fill', 0, 50)).toEqual({ x: -0, y: 0, width: 320, height: 80 });
    expect(pictureRect(400, 100, 160, 80, 'fill', 100, 50)).toEqual({ x: -160, y: 0, width: 320, height: 80 });
  });

  test('stretch maps the source to the whole screen without a crop', () => {
    expect(pictureRect(10, 30, 160, 80, 'stretch', 0, 100)).toEqual({ x: 0, y: 0, width: 160, height: 80 });
  });
});

test('the quantized preview has exactly the RGB565 colors that will be uploaded', () => {
  const rgba = new Uint8ClampedArray([7, 7, 15, 255, 248, 252, 128, 255, 0, 0, 255, 255, 72, 128, 240, 255]);
  const wire = picturePixels(rgba, 2, 2);
  quantizePicture(rgba);
  expect([...rgba]).toEqual([0, 4, 8, 255, 255, 255, 132, 255, 0, 0, 255, 255, 74, 130, 247, 255]);
  expect(picturePixels(rgba, 2, 2)).toEqual(wire);
});

test('picture cache isolates slots, device IDs and demo pictures', () => {
  expect(
    new Set([
      pictureStorageKey(3793, 0, false),
      pictureStorageKey(3793, 1, false),
      pictureStorageKey(3794, 0, false),
      pictureStorageKey(3793, 0, true),
    ]).size,
  ).toBe(4);
});
