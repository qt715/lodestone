import { describe, expect, test } from 'bun:test';
import { VIA_DEMO_DEFINITION } from '../device/fixtures/split-via';
import { DEMO_DEFINITION } from '../device/layout';
import { HidError } from '../hid/transport';
import { MockKeyboard } from '../mock/keyboard';
import { installRgb } from '../mock/rgb';
import { KeychronRgbApi, MatrixRgbApi, MatrixValue, viaMenu, type HSV } from './rgb';

class RgbDemo extends MockKeyboard {
  readonly sent: Uint8Array[] = [];
  readonly rebootMatrix = installRgb(this);
  constructor(definition = DEMO_DEFINITION) {
    super(definition);
  }
  protected override write(report: Uint8Array): Promise<void> {
    this.sent.push(report);
    return super.write(report);
  }
}

describe('VIA matrix lighting', () => {
  test('flushes only one changed value ID at a time for fork EEPROM persistence', async () => {
    const demo = new RgbDemo();
    const api = new MatrixRgbApi(demo);
    await Promise.all([
      api.set(MatrixValue.Effect, 1),
      api.set(MatrixValue.Brightness, 150),
      api.set(MatrixValue.Brightness, 200),
      api.set(MatrixValue.Color, 32, 128),
      api.save(),
    ]);
    expect(demo.sent.map((report) => [...report.subarray(0, 5)])).toEqual([
      [7, 3, 2, 1, 0],
      [9, 3, 0, 0, 0],
      [7, 3, 1, 150, 0],
      [7, 3, 1, 200, 0],
      [9, 3, 0, 0, 0],
      [7, 3, 4, 32, 128],
      [9, 3, 0, 0, 0],
    ]);
    demo.rebootMatrix();
    expect(await api.read()).toMatchObject({ effect: 1, brightness: 200, color: [32, 128, 255] });
    await api.set(MatrixValue.Effect, 0);
    expect((await api.read()).effect).toBe(0);
  });

  test('a VIA save with two dirty IDs leaves their EEPROM values unchanged', async () => {
    const demo = new RgbDemo();
    const api = new MatrixRgbApi(demo);
    await api.set(MatrixValue.Color, 61, 102);
    await api.save();
    const saved = await api.read();

    await demo.request([7, 3, 4, 180, 122]);
    await demo.request([7, 3, 1, 180]);
    await demo.request([9, 3]);
    expect(await api.read()).toMatchObject({ brightness: 180, color: [180, 122, 255] });

    await api.set(MatrixValue.Speed, 42);
    await api.save();
    demo.rebootMatrix();
    expect(await api.read()).toEqual({ ...saved, speed: 42 });
  });
});

test('custom menu commands preserve addressing bytes and save each changed channel', async () => {
  const demo = new MockKeyboard(VIA_DEMO_DEFINITION);
  const saved: number[] = [];
  const reports: number[][] = [];
  demo.on(8, (d) => {
    reports.push([...d.subarray(0, 6)]);
    d.set(d[1] === 0 && d[3] === 9 ? [0x52, 0x23] : [211], d[1] === 0 ? 4 : 3);
    return d;
  });
  demo.on(7, (d) => {
    reports.push([...d.subarray(0, 6)]);
    return d;
  });
  demo.on(9, (d) => {
    saved.push(d[1]);
    return d;
  });
  const api = viaMenu(demo);
  expect([...(await api.get(0, 6, 9)).subarray(0, 2)]).toEqual([0x52, 0x23]);
  expect((await api.get(5, 1))[0]).toBe(211);
  await Promise.all([api.set(0, 6, 9, 0x7e, 0x03), api.set(5, 1, 172), api.save()]);
  expect(reports).toEqual([
    [8, 0, 6, 9, 0, 0],
    [8, 5, 1, 0, 0, 0],
    [7, 0, 6, 9, 0x7e, 0x03],
    [7, 5, 1, 172, 0, 0],
  ]);
  expect(saved).toEqual([0, 5]);
});

describe('Keychron 0xA8 lighting', () => {
  test('maps holes to FF and only updates targeted LEDs, across a 9-color chunk boundary', async () => {
    const demo = new RgbDemo();
    const api = new KeychronRgbApi(demo);
    expect(await api.ledCount()).toBe(84);
    const row = await api.ledIndices(5, 16);
    expect([...row]).toEqual([74, 75, 76, 255, 255, 255, 77, 255, 255, 78, 79, 80, 81, 82, 83, 255]);
    expect([...demo.sent[1].subarray(0, 6)]).toEqual([0xa8, 6, 5, 0xff, 0xff, 0]);
    const before = await api.colors(84);
    expect(before[58]).toEqual([0, 255, 255]);
    expect(before[70]).toEqual([170, 255, 255]);
    const color: HSV = [33, 121, 202];
    const edits = new Map(Array.from({ length: 10 }, (_, i) => [i + 65, color] as const));
    edits.set(83, color);
    const at = demo.sent.length;
    await api.setColors(edits);
    await api.save();
    expect(demo.sent.slice(at).map((r) => [...r.subarray(0, 7)])).toEqual([
      [0xa8, 10, 65, 9, 33, 121, 202],
      [0xa8, 10, 74, 1, 33, 121, 202],
      [0xa8, 10, 83, 1, 33, 121, 202],
      [0xa8, 2, 0, 0, 0, 0, 0],
    ]);
    const after = await api.colors(84);
    expect(after).toEqual(before.map((hsv, index) => edits.get(index) ?? hsv));
  });

  test('rejects an invalid LED anywhere in a batch before writing any colors', async () => {
    const demo = new RgbDemo();
    const api = new KeychronRgbApi(demo);
    const count = await api.ledCount();
    const color: HSV = [17, 60, 113];
    await expect(
      api.setColors(
        new Map([
          [0, color],
          [count, color],
        ]),
      ),
    ).rejects.toThrow(HidError);
    expect(demo.sent.some((report) => report[1] === 0x0a)).toBe(false);
  });

  test('mixed regions use 28 write / 29 read bytes and duration is a LE u32', async () => {
    const demo = new RgbDemo();
    const api = new KeychronRgbApi(demo);
    const { regionCount, effectsPerRegion } = await api.mixedInfo();
    const edits = new Map(Array.from({ length: 32 }, (_, i) => [i + 6, 1] as const));
    await api.setRegions(edits);
    expect(demo.sent.slice(1).map((r) => [...r.subarray(0, 4)])).toEqual([
      [0xa8, 13, 6, 28],
      [0xa8, 13, 34, 4],
    ]);
    const regions = await api.regions(84);
    expect(regions.slice(5, 39)).toEqual([0, ...Array(32).fill(1), 0]);
    const mixed = { effect: 1, hue: 42, saturation: 177, speed: 123, duration: 0x01020304 };
    await api.setMixedEffect(regionCount - 1, effectsPerRegion - 1, mixed);
    expect([...demo.sent.at(-1)!.subarray(0, 13)]).toEqual([0xa8, 15, 1, 4, 1, 1, 42, 177, 123, 4, 3, 2, 1]);
    const list = await api.mixedEffects(1, effectsPerRegion);
    expect(list[0]).toMatchObject({ effect: 2, duration: 5000 });
    expect(list[4]).toEqual(mixed);
    await expect(api.setRegions(new Map([[0, regionCount]]))).rejects.toThrow('rejected');
  });

  test('rejects mixed-effect writes outside the device-reported regions and slots', async () => {
    const demo = new RgbDemo();
    const api = new KeychronRgbApi(demo);
    const { regionCount, effectsPerRegion } = await api.mixedInfo();
    const effect = { effect: 1, hue: 42, saturation: 177, speed: 123, duration: 5000 };
    await expect(api.setMixedEffect(regionCount, 0, effect)).rejects.toThrow(HidError);
    await expect(api.setMixedEffect(0, effectsPerRegion, effect)).rejects.toThrow(HidError);
    expect(demo.sent.some((report) => report[1] === 0x0f)).toBe(false);
  });

  test('indicator enable bits are inverted and firmware enforces minimum value', async () => {
    const demo = new RgbDemo();
    const api = new KeychronRgbApi(demo);
    expect(await api.indicators()).toEqual({ supported: 2, disabled: 0, color: [255, 0, 255] });
    await api.setIndicators({ supported: 2, disabled: 2, color: [200, 180, 100] });
    expect([...demo.sent.at(-1)!.subarray(0, 6)]).toEqual([0xa8, 4, 2, 200, 180, 128]);
    expect(await api.indicators()).toEqual({ supported: 2, disabled: 2, color: [200, 180, 128] });
  });

  test('streamLiveFrame sets no_reply on intermediate chunks and awaits one ACK on the last chunk', async () => {
    const demo = new RgbDemo();
    const api = new KeychronRgbApi(demo);
    let repliesSent = 0;
    const frame = new Uint8Array(20 * 3);
    for (let i = 0; i < frame.length; i++) frame[i] = i & 0xff;
    demo.on(0xad, (pkt) => {
      if ((pkt[3] & 1) !== 0) return;
      repliesSent += 1;
      const rep = new Uint8Array(32);
      rep[0] = 0xad;
      rep[1] = 0;
      return rep;
    });
    await api.streamLiveFrame(frame);
    expect(repliesSent).toBe(1);
    expect(demo.sent.map((r) => [...r.subarray(0, 4)])).toEqual([
      [0xad, 0, 9, 1],
      [0xad, 9, 9, 1],
      [0xad, 18, 2, 0],
    ]);
    expect([...demo.sent[2].subarray(4, 10)]).toEqual([...frame.subarray(18 * 3, 20 * 3)]);
  });
});
