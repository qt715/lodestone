import { describe, expect, test } from 'bun:test';
import { findRoyuanBoard } from '../device/royuan';
import { MockRoyuan } from '../mock/royuan';
import { keycodeLabel, TRANSPARENT } from '../keycodes';
import { decodeMacro, encodeMacro, MacroMode, type Macro } from './royuan-macros';
import {
  decodeDksAction,
  decodeLight,
  decodeOptions,
  encodeDksAction,
  encodeReportRate,
  entryAt,
  KeyKind,
  optionsPacket,
  pictureAnnouncePacket,
  picturePixels,
  lightPacket,
  MODE_RAPID_TRIGGER,
  packet,
  parseTravel,
  REPORT_RATES,
  RoyuanApi,
  slotOf,
  SWITCH,
  switchSlotPacket,
  type LightState,
} from './royuan';
import { RoyuanKeycodes, VENDOR_FUNCTIONS } from './royuan-keys';
import { RoyuanKeymap } from './royuan-keymap';

const bytes = (hex: string) => Array.from(hex.split(' '), (b) => parseInt(b, 16));
const head = (b: Uint8Array, n: number) => Array.from(b.subarray(0, n));
const model = findRoyuanBoard(3793)!;

describe('packets match what the NJ98-CP V4S accepted', () => {
  test('keymap slot write (Bit7 checksum)', () => {
    const b = packet(0x0a, [0, 0x54, 0, 0, 1, 0]);
    b.set([0, 0, 0x68, 0], 8);
    expect(head(b, 12)).toEqual(bytes('0a 00 54 00 00 01 00 a0 00 00 68 00'));
  });

  test('lighting write (Bit8 checksum), speed inverted on the wire', () => {
    const state: LightState = { mode: 4, speed: 2, brightness: 3, option: 0, fixed: false, r: 0xb4, g: 0xb4, b: 0xb4 };
    expect(head(lightPacket(state, model.light), 9)).toEqual(bytes('07 04 02 03 08 b4 b4 b4 cb'));
    expect(decodeLight(Uint8Array.from(bytes('87 04 00 02 18 10 20 30')), model.light)).toEqual({
      mode: 4,
      speed: 4,
      brightness: 2,
      option: 1,
      fixed: false,
      r: 0x10,
      g: 0x20,
      b: 0x30,
    });
  });

  test('switch slot write puts the travel little-endian at byte 8', () => {
    expect(head(switchSlotPacket(SWITCH.ACTUATION, 9, 150, true), 10)).toEqual(bytes('65 00 00 09 01 00 00 90 96 00'));
    // One-byte columns leave byte 9 alone.
    expect(head(switchSlotPacket(SWITCH.MODE, 9, MODE_RAPID_TRIGGER, false), 10)).toEqual(bytes('65 07 00 09 00 00 00 8a 80 00'));
  });

  test('travel stream reports', () => {
    expect(parseTravel(5, Uint8Array.from(bytes('1b 66 01 22')))).toEqual({ slot: 0x22, travel: 0x166 });
    expect(parseTravel(1, Uint8Array.from(bytes('1b 66 01 22')))).toBeUndefined();
  });
});

describe('RoyuanApi against the simulated board', () => {
  test('identify, profile and sleep timers', async () => {
    const api = new RoyuanApi(new MockRoyuan());
    expect(await api.identify()).toEqual({ deviceId: 3793, firmware: 0x0411 });
    await api.setProfile(2);
    expect(await api.getProfile()).toBe(2);
    const timers = { bluetooth: 300, wireless: 600, deepBluetooth: 0, deepWireless: 17400 };
    await api.setSleep(timers);
    expect(await api.getSleep()).toEqual(timers);
  });

  test('switch writes: few slots one by one, many as whole columns, one commit at the end', async () => {
    const board = new MockRoyuan();
    const api = new RoyuanApi(board);
    const table = await api.readSwitches();
    board.sent.length = 0;
    await api.writeSwitches(table, [
      { column: SWITCH.ACTUATION, slot: 9, value: 120 },
      { column: SWITCH.MODE, slot: 9, value: MODE_RAPID_TRIGGER },
    ]);
    expect(board.sent.map((r) => [r[0], r[1], r[2], r[3], r[4]])).toEqual([
      [0x65, SWITCH.ACTUATION, 0, 9, 0],
      [0x65, SWITCH.MODE, 0, 9, 1],
    ]);

    board.sent.length = 0;
    const all = Array.from({ length: 100 }, (_, slot) => ({ column: SWITCH.RT_PRESS, slot, value: 5 }));
    await api.writeSwitches(table, all);
    expect(board.sent.map((r) => [r[1], r[2], r[3], r[4]])).toEqual(
      [0, 1, 2, 3, 4].map((page) => [SWITCH.RT_PRESS, 1, page, page === 4 ? 1 : 0]),
    );
    const after = await api.readSwitches();
    expect(after[SWITCH.ACTUATION][9]).toBe(120);
    expect(after[SWITCH.MODE][9]).toBe(MODE_RAPID_TRIGGER);
    expect(after[SWITCH.RT_PRESS][99]).toBe(5);
    expect(after[SWITCH.RT_PRESS][100]).toBe(0);
    // Untouched columns keep the factory values.
    expect(after[SWITCH.RELEASE][9]).toBe(280);
  });
});

describe('keymap entries', () => {
  test('standard keys map onto QMK keycodes and back', () => {
    const k = new RoyuanKeycodes();
    expect(k.toKeycode([0, 0, 0x04, 0], 'base')).toBe(0x04);
    expect(k.toKeycode([3, 0, 0xe9, 0], 'base')).toBe(0xa9);
    expect(k.toKeycode([3, 0, 0x92, 1], 'base')).toBe(0xb2);
    expect(k.toKeycode([1, 0, 240, 0], 'base')).toBe(0xd1);
    expect(k.toEntry(0xb2, 'base')).toEqual([3, 0, 0x92, 1]);
    expect(k.toEntry(0xda, 'fn')).toEqual([1, 0, 245, 255]);
  });

  test('an empty slot is "no key" on the base layer and falls through on Fn', () => {
    const k = new RoyuanKeycodes();
    expect(k.toKeycode([0, 0, 0, 0], 'base')).toBe(0);
    expect(k.toKeycode([0, 0, 0, 0], 'fn')).toBe(TRANSPARENT);
    expect(k.toEntry(TRANSPARENT, 'base')).toBeUndefined();
    expect(k.toEntry(0, 'fn')).toBeUndefined();
    // QMK-only composites have no RongYuan entry.
    expect(k.toEntry(0x0204, 'base')).toBeUndefined();
  });

  test('vendor functions keep their keycode; unknown ones are learned in a stable order', () => {
    const fromFactory = new RoyuanKeycodes(model.factoryKeymap);
    const fn = fromFactory.toKeycode([10, 1, 0, 0], 'base');
    expect(keycodeLabel(fn, fromFactory.customKeycodes)).toBe('Fn');
    const link = fromFactory.toKeycode([14, 0, 5, 0], 'fn');
    expect(link).toBeGreaterThanOrEqual(0x7e00 + VENDOR_FUNCTIONS.length);
    expect(fromFactory.toEntry(link, 'fn')).toEqual([14, 0, 5, 0]);
    // A second session gets the same codes before reading anything from the board.
    expect(new RoyuanKeycodes(model.factoryKeymap).toKeycode([14, 0, 5, 0], 'fn')).toBe(link);
  });
});

describe('RoyuanKeymap', () => {
  const setup = () => {
    const board = new MockRoyuan();
    const keycodes = new RoyuanKeycodes(model.factoryKeymap);
    return { board, keymap: new RoyuanKeymap(new RoyuanApi(board), model, keycodes, 0) };
  };
  const cells = model.definition.rows * model.definition.cols;
  const at = (map: Uint16Array, layer: number, row: number, col: number) => map[layer * cells + row * model.definition.cols + col];

  test('reads both layers in VIA order with the knob as encoder 0', async () => {
    const { keymap } = setup();
    const map = await keymap.getKeymap();
    expect(at(map, 0, 0, 0)).toBe(0x29); // Esc
    expect(at(map, 0, 3, 1)).toBe(0x04); // A
    expect(at(map, 1, 0, 1)).toBe(0x3a); // Fn layer F1 stays F1
    expect(at(map, 1, 3, 1)).toBe(TRANSPARENT);
    expect(await keymap.getEncoder(0, 0, false)).toBe(0xaa);
    expect(await keymap.getEncoder(0, 0, true)).toBe(0xa9);
    expect(at(map, 0, 2, 19)).toBe(0xa8); // knob press: mute
  });

  test('writes keys and knob turns to their slots, then restores the factory keymap', async () => {
    const { board, keymap } = setup();
    await keymap.getKeymap();
    await keymap.setKeycode(0, 3, 1, 0x05);
    await keymap.setEncoder(1, 0, true, 0xab);
    expect(Array.from(board.layer('base').subarray(slotOf(3, 1) * 4, slotOf(3, 1) * 4 + 4))).toEqual([0, 0, 0x05, 0]);
    expect(Array.from(board.layer('fn').subarray(115 * 4, 116 * 4))).toEqual([3, 0, 0xb5, 0]);
    await expect(keymap.setKeycode(1, 3, 1, 0)).rejects.toThrow('cannot be stored on the Fn layer');

    board.sent.length = 0;
    await keymap.resetKeymap();
    expect(board.sent.length).toBe(2);
    expect(board.layer('base')).toEqual(model.factoryKeymap!.base);
    expect(board.layer('fn')).toEqual(model.factoryKeymap!.fn);
  });
});

describe('advanced keys', () => {
  test('dynamic keystroke actions round-trip through the 2-bit cells', () => {
    // K tapped at the first point and L at the second: the bytes the board accepted.
    expect(encodeDksAction({ start: 0, end: 0 })).toBe(1);
    expect(encodeDksAction({ start: 1, end: 1 })).toBe(4);
    for (let start = 0; start < 4; start++)
      for (let end = start; end < 4; end++) expect(decodeDksAction(encodeDksAction({ start, end }))).toEqual({ start, end });
    expect(decodeDksAction(0)).toEqual({ start: null, end: 0 });
    // A hold from the first point to the full release: 3, 3, 2, 0.
    expect(encodeDksAction({ start: 0, end: 3 })).toBe(0b10_11_11);
  });

  test('key settings commit on the last packet; DKS actions carry four bytes', async () => {
    const board = new MockRoyuan();
    const api = new RoyuanApi(board);
    board.sent.length = 0;
    await api.writeKeySettings(
      [
        { column: SWITCH.DKS_START, slot: 51, value: 100 },
        { column: SWITCH.MODE, slot: 51, value: KeyKind.DynamicKeystroke },
      ],
      [{ slot: 51, actions: [1, 4, 0, 0] }],
    );
    expect(board.sent.filter((r) => r[0] === 0x65).map((r) => [r[1], r[3], r[4]])).toEqual([
      [SWITCH.DKS_ACTIONS, 51, 0],
      [SWITCH.DKS_START, 51, 0],
      [SWITCH.MODE, 51, 1],
    ]);
    expect((await api.readDksActions()).map((block) => block[51])).toEqual([1, 4, 0, 0]);
    expect((await api.readColumn(SWITCH.DKS_START))[51]).toBe(100);
    await api.writeKey(0, 'base', 51, [0, 0, 0x0f, 0], 1);
    expect(entryAt(await api.readLayer(0, 'base', 1), 51)).toEqual([0, 0, 0x0f, 0]);
    expect(entryAt(await api.readLayer(0, 'base'), 51)).toEqual([0, 0, 0x0e, 0]);
  });
});

describe('macros', () => {
  test('decodes the factory macros and round-trips both delay forms', async () => {
    const api = new RoyuanApi(new MockRoyuan());
    const abc = decodeMacro(await api.readMacro(0));
    expect(abc.repeat).toBe(5);
    expect(abc.events.slice(0, 2)).toEqual([
      { kind: 'key', usage: 0x04, pressed: true, delay: 30 },
      { kind: 'key', usage: 0x04, pressed: false, delay: 30 },
    ]);
    expect(abc.events).toHaveLength(8);
    const macro: Macro = {
      repeat: 300,
      events: [
        { kind: 'key', usage: 0xe1, pressed: true, delay: 0 },
        { kind: 'key', usage: 0x0b, pressed: true, delay: 1000 },
        { kind: 'button', button: 4, pressed: true, delay: 127 },
        { kind: 'move', dx: -5, dy: 12, delay: 8 },
      ],
    };
    expect(decodeMacro(encodeMacro(macro))).toEqual(macro);
  });

  test('a shorter macro leaves nothing of the longer one behind', async () => {
    const board = new MockRoyuan();
    const api = new RoyuanApi(board);
    const long: Macro = {
      repeat: 1,
      events: Array.from({ length: 60 }, (_, i) => ({ kind: 'key', usage: 0x04 + (i % 20), pressed: i % 2 === 0, delay: 500 })),
    };
    await api.writeMacro(3, encodeMacro(long));
    board.sent.length = 0;
    await api.writeMacro(3, encodeMacro({ repeat: 1, events: [{ kind: 'key', usage: 0x05, pressed: true, delay: 5 }] }));
    expect(board.sent.map((r) => [r[2], r[4]])).toEqual([0, 1, 2, 3, 4].map((page) => [page, page === 4 ? 1 : 0]));
    expect(decodeMacro(await api.readMacro(3)).events).toHaveLength(1);
  });

  test('a macro that does not fit is refused before anything is sent', () => {
    const events = Array.from({ length: 63 }, () => ({ kind: 'key' as const, usage: 0x04, pressed: true, delay: 1000 }));
    expect(() => encodeMacro({ repeat: 1, events })).toThrow(RangeError);
  });

  test('macro bindings are keycodes in every mode', () => {
    const k = new RoyuanKeycodes();
    const hold = k.toKeycode([9, MacroMode.Hold, 49, 0], 'base');
    expect(keycodeLabel(hold, k.customKeycodes)).toBe('M50 hold');
    expect(k.toEntry(hold, 'fn')).toEqual([9, MacroMode.Hold, 49, 0]);
  });
});

describe('display', () => {
  test('pixels go column by column as RGB565, high byte first', () => {
    // 2x1 image: red, then blue.
    expect(Array.from(picturePixels([255, 0, 0, 255, 0, 0, 255, 255], 2, 1))).toEqual([0xf8, 0x00, 0x00, 0x1f]);
    // 1x2 image: column order keeps top before bottom.
    expect(Array.from(picturePixels([0, 255, 0, 255, 255, 255, 255, 255], 1, 2))).toEqual([0x07, 0xe0, 0xff, 0xff]);
  });

  test('upload announces, waits for the display, then sends every page', async () => {
    const board = new MockRoyuan();
    const api = new RoyuanApi(board);
    const rgba = new Uint8Array(160 * 80 * 4).map((_, i) => i % 251);
    const pixels = picturePixels(rgba, 160, 80);
    const announce = pictureAnnouncePacket(2, pixels.length, 160, 80);
    expect(head(announce, 12)).toEqual([0xa5, 2, 1, 0, 0x00, 0x64, 0, 0xf3, 0, 0, 160, 80]);
    const progress: number[] = [];
    await api.uploadPicture(2, pixels, 160, 80, (done) => progress.push(done));
    expect(progress.at(-1)).toBe(458);
    expect(board.pictures.get(2)).toEqual({ width: 160, height: 80, pixels });
    expect(() => pictureAnnouncePacket(0, 0x10000, 160, 80)).toThrow();
  }, 10_000);
});

describe('dropped key settings', () => {
  class Dropping extends MockRoyuan {
    constructor(private drops: number) {
      super();
    }
    override async sendFeature(report: Uint8Array): Promise<void> {
      if (report[0] === 0x65 && this.drops > 0) {
        this.drops--;
        return;
      }
      return super.sendFeature(report);
    }
  }
  const write = (api: RoyuanApi) => api.writeKeySettings([{ column: SWITCH.MODE, slot: 9, value: KeyKind.Toggle }]);

  test('a batch the board dropped is sent again', async () => {
    const api = new RoyuanApi(new Dropping(1));
    await write(api);
    expect((await api.readColumn(SWITCH.MODE))[9]).toBe(KeyKind.Toggle);
  });

  test('a batch dropped twice is reported, not assumed', async () => {
    await expect(write(new RoyuanApi(new Dropping(2)))).rejects.toThrow('did not take');
  });
});
describe('input settings, calibration and reset', () => {
  test('report rate round-trips every supported rate and rejects unknown values', async () => {
    const api = new RoyuanApi(new MockRoyuan());
    expect(await api.getReportRate()).toBe(8000);
    for (const hz of REPORT_RATES) {
      await api.setReportRate(hz);
      expect(await api.getReportRate()).toBe(hz);
    }
    expect(() => encodeReportRate(3000)).toThrow('unsupported report rate');
  });

  test('debounce round-trips and clamps to 0..255 ms', async () => {
    const api = new RoyuanApi(new MockRoyuan());
    expect(await api.getDebounce()).toBe(0);
    await api.setDebounce(8);
    expect(await api.getDebounce()).toBe(8);
    await api.setDebounce(-3);
    expect(await api.getDebounce()).toBe(0);
  });

  test('options preserve untouched OS/profile/lock bytes across Bit7 checksum layout', async () => {
    const opts = {
      fnOs: 1,
      fnProfile: 2,
      antiMistouch: true,
      rtStability: 75,
      swapWasd: true,
      winLock: true,
      altTabLock: true,
      altF4Lock: true,
    };
    const pkt = optionsPacket(opts);
    expect(head(pkt, 10)).toEqual([0x09, 1, 2, 1, 3, 1, 1, pkt[7], 1, 1]);
    expect(decodeOptions(pkt)).toEqual(opts);

    const api = new RoyuanApi(new MockRoyuan());
    await api.setOptions(opts);
    expect(await api.getOptions()).toEqual(opts);
  });

  test('calibration commands and progress readback guard against echoed empty pages', async () => {
    class EchoCalibration extends MockRoyuan {
      override async receiveFeature(): Promise<Uint8Array> {
        const last = this.sent.at(-1);
        if (last && last[0] === 0xe5 && last[1] === SWITCH.CALIBRATION_PROGRESS) return last.slice();
        return super.receiveFeature();
      }
    }
    const echoApi = new RoyuanApi(new EchoCalibration());
    const empty = await echoApi.readCalibrationProgress();
    expect(Array.from(empty).every((v) => v === 0)).toBe(true);

    const board = new MockRoyuan();
    const api = new RoyuanApi(board);
    try {
      await api.setZeroCalibration(true);
      await api.setZeroCalibration(false);
      await api.setMaxCalibration(true);
      await new Promise((r) => setTimeout(r, 220));
      const progress = await api.readCalibrationProgress();
      expect(progress[0]).toBeGreaterThanOrEqual(300);
      await api.setMaxCalibration(false);
    } finally {
      await board.close();
    }
  });

  test('raw ADC reports resting readings on active slots and zero on unused slots', async () => {
    const api = new RoyuanApi(new MockRoyuan());
    const adc = await api.readRawAdc();
    expect(adc[0]).toBeGreaterThan(2000);
    expect(adc[127]).toBe(0);
  });

  test('factory reset restores defaults', async () => {
    const api = new RoyuanApi(new MockRoyuan());
    await api.setReportRate(500);
    await api.setDebounce(5);
    await api.setOptions({
      fnOs: 0,
      fnProfile: 0,
      antiMistouch: true,
      rtStability: 100,
      swapWasd: true,
      winLock: false,
      altTabLock: false,
      altF4Lock: false,
    });
    await api.factoryReset();
    expect(await api.getReportRate()).toBe(8000);
    expect(await api.getDebounce()).toBe(0);
    expect((await api.getOptions()).antiMistouch).toBe(false);
  });
});
