import { describe, expect, test } from 'bun:test';
import { DEMO_DEFINITION } from '../device/layout';
import { MockKeyboard } from '../mock/keyboard';
import { installMisc } from '../mock/misc';
import { decodeDfuInfo, MiscApi } from './misc';

function demo() {
  const keyboard = new MockKeyboard(DEMO_DEFINITION);
  installMisc(keyboard);
  return keyboard;
}

describe('Keychron 0xA7 settings', () => {
  test('reports the K2 HE feature byte and decodes DFU TLV data', async () => {
    const keyboard = demo();
    expect([...(await keyboard.request([0xa7, 1])).subarray(0, 6)]).toEqual([0xa7, 1, 0, 2, 0, 0xd3]);
    expect(await new MiscApi(keyboard).dfu()).toEqual({ chip: 'STM32F401', bootloader: 1 });
    expect(() => decodeDfuInfo(Uint8Array.of(0xa7, 2, 0, 1, 10, 0x41))).toThrow('invalid DFU');
  });

  test('writes both 16-bit wireless timers without clobbering on validation failure', async () => {
    const keyboard = demo();
    const api = new MiscApi(keyboard);
    expect(await api.wireless()).toEqual({ backlight: 600, sleep: 7200 });
    await api.setWireless({ backlight: 0x0102, sleep: 0x0304 });
    expect([...(await keyboard.request([0xa7, 0x0b])).subarray(0, 7)]).toEqual([0xa7, 0x0b, 0, 2, 1, 4, 3]);
    expect((await keyboard.request([0xa7, 0x0c, 4, 0, 60, 0]))[2]).toBe(1);
    expect(await api.wireless()).toEqual({ backlight: 0x0102, sleep: 0x0304 });
    await expect(api.setWireless({ backlight: 65536, sleep: 60 })).rejects.toThrow('Backlight timeout');
  });

  test('adaptive NKRO rejects writes and absent controls stay unhandled', async () => {
    const keyboard = demo();
    const api = new MiscApi(keyboard);
    expect(await api.nkro()).toEqual({ enabled: false, configurable: false, adaptive: true });
    await expect(api.setNkro(true)).rejects.toThrow('rejected');
    await expect(api.reportRate()).rejects.toThrow('unsupported');
    await expect(api.debounce()).rejects.toThrow('unsupported');
    expect([...(await keyboard.request([0xa7, 0x11])).subarray(0, 2)]).toEqual([0xff, 0]);
  });
});
