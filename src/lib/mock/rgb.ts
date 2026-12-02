import { ID_UNHANDLED } from '../hid/transport';
import { KC } from '../protocol/keychron';
import { MatrixValue, MIXED_MODE, PER_KEY_EFFECTS, RGB, VIA_CHANNEL, VIA_RGB, type HSV } from '../protocol/rgb';
import type { MockKeyboard } from './keyboard';

// g_led_config scans from low to high matrix position for all three K2 HE variants.
const ansiColors = ['ryyyyyyyyyyyyyyy', 'bbbbbbbbbbbbbyy', 'ybbbbbbbbbbbbby', 'ybbbbbbbbbbbry', 'ybbbbbbbbbbyyy', 'yyybyyyyyy'];
const isoColors = ['ryyyyyyyyyyyyyyy', 'bbbbbbbbbbbbbyy', 'ybbbbbbbbbbbbry', 'ybbbbbbbbbbbby', 'ybbbbbbbbbbbyyy', 'yyybyyyyyy'];
const jisColors = ['ryyyyyyyyyyyyyyy', 'bbbbbbbbbbbbbbyy', 'ybbbbbbbbbbbbry', 'ybbbbbbbbbbbby', 'ybbbbbbbbbbbyy', 'yyyybyyyyyyy'];
const hues: Record<string, number> = { r: 0, y: 43, b: 170 };

export function installRgb(kb: MockKeyboard, keychron = true): () => void {
  if (!keychron) {
    const values = new Map<number, Uint8Array>([
      [(VIA_CHANNEL.RgbMatrix << 8) | MatrixValue.Brightness, Uint8Array.of(180)],
      [(VIA_CHANNEL.RgbMatrix << 8) | MatrixValue.Effect, Uint8Array.of(2)],
      [(VIA_CHANNEL.RgbMatrix << 8) | MatrixValue.Speed, Uint8Array.of(127)],
      [(VIA_CHANNEL.RgbMatrix << 8) | MatrixValue.Color, Uint8Array.of(151, 225)],
      [(VIA_CHANNEL.Custom << 8) | 1, Uint8Array.of(1)],
      [(VIA_CHANNEL.Custom << 8) | 2, Uint8Array.of(0, 0x39)],
    ]);
    const saved = new Map(values);
    for (const command of [VIA_RGB.GET, VIA_RGB.SET, VIA_RGB.SAVE])
      kb.on(command, (report) => {
        const channel = report[1];
        const address = (channel << 8) | report[2];
        const bytes = values.get(address);
        if (command === VIA_RGB.SAVE) {
          let handled = false;
          for (const [id, value] of values)
            if (id >> 8 === channel) {
              saved.set(id, value);
              handled = true;
            }
          if (!handled) report[0] = ID_UNHANDLED;
        } else if (!bytes) report[0] = ID_UNHANDLED;
        else if (command === VIA_RGB.GET) report.set(bytes, 3);
        else values.set(address, report.slice(3, 3 + bytes.length));
        return report;
      });
    return () => {
      for (const [id, value] of saved) values.set(id, value);
    };
  }
  const { cols, rows, keys, name } = kb.definition;
  const matrix = new Uint8Array(rows * cols).fill(0xff);
  [...keys]
    .sort((a, b) => a.row - b.row || a.col - b.col)
    .forEach(({ row, col }, index) => {
      matrix[row * cols + col] = index;
    });
  const ledCount = keys.length;
  const defaults = name.includes('ISO') ? isoColors : name.includes('JIS') ? jisColors : ansiColors;
  const colors = new Uint8Array(ledCount * 3);
  let index = 0;
  for (const row of defaults) {
    for (const color of row) colors.set([hues[color], 255, 255], 3 * index++);
  }
  const regions = new Uint8Array(ledCount);
  for (const position of [2 * cols + 2, 3 * cols + 1, 3 * cols + 2, 3 * cols + 3]) regions[matrix[position]] = 1;
  const effectCount = 5;
  const effectSize = 8;
  const effectLists = [new Uint8Array(effectCount * effectSize), new Uint8Array(effectCount * effectSize)];
  effectLists[0].set([5, 0, 255, 127, 0x88, 0x13]);
  effectLists[1].set([2, 0, 255, 127, 0x88, 0x13]);
  const live = { mode: 5, enabled: true, brightness: 255, speed: 127, hue: 0, saturation: 255 };
  const saved = { ...live };
  let dirtyValues = 0;
  let type = 0;
  let indicatorDisabled = 0;
  let indicatorColor: HSV = [255, 0, 255];

  const via = (report: Uint8Array) => {
    if (report[1] !== VIA_RGB.CHANNEL) {
      report[0] = ID_UNHANDLED;
      return report;
    }
    if (report[0] === VIA_RGB.SAVE) {
      // The fork saves only a single dirty value ID, not all of them.
      switch (dirtyValues) {
        case 1 << MatrixValue.Brightness:
          saved.brightness = live.brightness;
          break;
        case 1 << MatrixValue.Effect:
          saved.mode = live.mode;
          saved.enabled = live.enabled;
          break;
        case 1 << MatrixValue.Speed:
          saved.speed = live.speed;
          break;
        case 1 << MatrixValue.Color:
          saved.hue = live.hue;
          saved.saturation = live.saturation;
          break;
      }
      dirtyValues = 0;
      return report;
    }
    const get = report[0] === VIA_RGB.GET;
    if (!get) dirtyValues |= 1 << report[2];
    switch (report[2]) {
      case MatrixValue.Brightness:
        if (get) report[3] = live.brightness;
        else live.brightness = report[3];
        break;
      case MatrixValue.Effect:
        if (get) report[3] = live.enabled ? live.mode : 0;
        else {
          live.enabled = report[3] !== 0;
          if (live.enabled) live.mode = Math.min(report[3], MIXED_MODE);
        }
        break;
      case MatrixValue.Speed:
        if (get) report[3] = live.speed;
        else live.speed = report[3];
        break;
      case MatrixValue.Color:
        if (get) report.set([live.hue, live.saturation], 3);
        else {
          live.hue = report[3];
          live.saturation = report[4];
        }
        break;
    }
    return report;
  };
  for (const cmd of [VIA_RGB.GET, VIA_RGB.SET, VIA_RGB.SAVE]) kb.on(cmd, via);

  kb.on(KC.KEYCHRON_RGB, (report) => {
    const { 1: cmd, 2: a, 3: b, 4: c } = report;
    let status = 0;
    switch (cmd) {
      case RGB.VERSION:
        report.set([1, 0], 3);
        break;
      case RGB.SAVE:
        break;
      case RGB.INDICATORS_GET:
        report.set([2, indicatorDisabled, ...indicatorColor], 3);
        break;
      case RGB.INDICATORS_SET:
        indicatorDisabled = a;
        indicatorColor = [b, c, Math.max(128, report[5])];
        break;
      case RGB.LED_COUNT:
        report[3] = ledCount;
        break;
      case RGB.LED_INDEX: {
        if (a > rows) {
          status = 1;
          break;
        }
        const mask = b | (c << 8) | (report[5] << 16);
        for (let col = 0; col < cols; col++) report[3 + col] = mask & (1 << col) ? (matrix[a * cols + col] ?? 0xff) : 0xff;
        break;
      }
      case RGB.TYPE_GET:
        report[3] = type;
        break;
      case RGB.TYPE_SET:
        if (a >= PER_KEY_EFFECTS.length) status = 1;
        else type = a;
        break;
      case RGB.COLORS_GET:
      case RGB.COLORS_SET:
        if (b > 9 || a + b > ledCount) status = 1;
        else if (cmd === RGB.COLORS_GET) report.set(colors.subarray(3 * a, 3 * (a + b)), 3);
        else colors.set(report.subarray(4, 4 + 3 * b), 3 * a);
        break;
      case RGB.MIXED_INFO:
        report.set([effectLists.length, effectCount], 3);
        break;
      case RGB.REGIONS_GET:
      case RGB.REGIONS_SET: {
        const get = cmd === RGB.REGIONS_GET;
        const values = report.subarray(4, 4 + b);
        if (b > (get ? 29 : 28) || a + b > ledCount || (!get && values.some((r) => r >= effectLists.length))) status = 1;
        else if (get) report.set(regions.subarray(a, a + b), 3);
        else regions.set(values, a);
        break;
      }
      case RGB.EFFECTS_GET:
      case RGB.EFFECTS_SET: {
        const get = cmd === RGB.EFFECTS_GET;
        if (a >= effectLists.length || c > 3 || b + c > effectCount) {
          status = 1;
          break;
        }
        if (get) report.set(effectLists[a].subarray(b * effectSize, (b + c) * effectSize), 3);
        else {
          for (let i = 0; i < c; i++) if (report[5 + i * effectSize] >= MIXED_MODE) status = 1;
          if (!status) effectLists[a].set(report.subarray(5, 5 + c * effectSize), b * effectSize);
        }
        break;
      }
      default:
        report[0] = ID_UNHANDLED;
    }
    report[2] = status;
    return report;
  });

  // Reload the VIA matrix values from EEPROM without recreating the mock device.
  return () => {
    Object.assign(live, saved);
    dirtyValues = 0;
  };
}
