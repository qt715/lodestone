import { HidError, hex, ID_UNHANDLED, type Transport } from '../hid/transport';
import { KC } from './keychron';

export const VIA_CHANNEL = { Custom: 0, Backlight: 1, RgbLight: 2, RgbMatrix: 3, Audio: 4, LedMatrix: 5 } as const;
export const VIA_RGB = { SET: 7, GET: 8, SAVE: 9, CHANNEL: VIA_CHANNEL.RgbMatrix } as const;
export const MatrixValue = { Brightness: 1, Effect: 2, Speed: 3, Color: 4 } as const;
export type MatrixValue = (typeof MatrixValue)[keyof typeof MatrixValue];

// The K2 HE VIA menu ends at Solid Splash. rgb_matrix_kb.inc appends these in order.
export const LIVE_STREAM_MODE = 22;
export const PER_KEY_MODE = 23;
export const MIXED_MODE = 24;
export const PER_KEY_EFFECTS = ['Solid', 'Breathing', 'Reactive Simple', 'Reactive Multiwide', 'Reactive Splash'] as const;

export const RGB = {
  VERSION: 1,
  SAVE: 2,
  INDICATORS_GET: 3,
  INDICATORS_SET: 4,
  LED_COUNT: 5,
  LED_INDEX: 6,
  TYPE_GET: 7,
  TYPE_SET: 8,
  COLORS_GET: 9,
  COLORS_SET: 10,
  MIXED_INFO: 11,
  REGIONS_GET: 12,
  REGIONS_SET: 13,
  EFFECTS_GET: 14,
  EFFECTS_SET: 15,
} as const;

export type HSV = readonly [hue: number, saturation: number, value: number];
export interface MatrixLighting {
  effect: number;
  brightness: number;
  speed: number;
  color: HSV;
}
export interface Indicators {
  supported: number;
  disabled: number;
  color: HSV;
}
export interface MixedEffect {
  effect: number;
  hue: number;
  saturation: number;
  speed: number;
  duration: number;
}

export class ViaMenuApi {
  private pending: { channel: number; value: number } | null = null;
  private queue: Promise<unknown> = Promise.resolve();

  constructor(private readonly transport: Transport) {}

  private enqueue<T>(op: () => Promise<T>): Promise<T> {
    const result = this.queue.then(op, op);
    this.queue = result;
    return result;
  }

  private async request(command: number, channel: number, ...args: number[]) {
    const reply = await this.transport.request([command, channel, ...args], {
      match: (r, q) => r[0] === ID_UNHANDLED || (r[0] === q[0] && r[1] === q[1] && (command === VIA_RGB.SAVE || r[2] === q[2])),
    });
    if (reply[0] === ID_UNHANDLED) throw new HidError(`VIA channel ${channel}${args.length ? `, value ${args[0]}` : ''} is unsupported`);
    return reply;
  }

  get(channel: number, value: number, ...address: number[]): Promise<Uint8Array> {
    return this.enqueue(async () => (await this.request(VIA_RGB.GET, channel, value, ...address)).subarray(3 + address.length));
  }

  set(channel: number, value: number, ...bytes: number[]): Promise<void> {
    return this.enqueue(async () => {
      // The Keychron fork saves nothing when multiple IDs are dirty on a channel.
      if (this.pending?.channel !== channel || this.pending.value !== value) await this.flush();
      await this.request(VIA_RGB.SET, channel, value, ...bytes);
      this.pending = { channel, value };
    });
  }

  private async flush(): Promise<void> {
    if (this.pending === null) return;
    await this.request(VIA_RGB.SAVE, this.pending.channel);
    this.pending = null;
  }

  save(): Promise<void> {
    return this.enqueue(() => this.flush());
  }
}

const menus = new WeakMap<Transport, ViaMenuApi>();
export function viaMenu(transport: Transport): ViaMenuApi {
  let api = menus.get(transport);
  if (!api) menus.set(transport, (api = new ViaMenuApi(transport)));
  return api;
}

export class MatrixRgbApi {
  private readonly menu: ViaMenuApi;

  constructor(transport: Transport) {
    this.menu = viaMenu(transport);
  }

  async read(): Promise<MatrixLighting> {
    const channel = VIA_CHANNEL.RgbMatrix;
    const [effect, brightness, speed, color] = await Promise.all([
      this.menu.get(channel, MatrixValue.Effect),
      this.menu.get(channel, MatrixValue.Brightness),
      this.menu.get(channel, MatrixValue.Speed),
      this.menu.get(channel, MatrixValue.Color),
    ]);
    return { effect: effect[0], brightness: brightness[0], speed: speed[0], color: [color[0], color[1], 255] };
  }

  set(value: MatrixValue, ...bytes: number[]): Promise<void> {
    return this.menu.set(VIA_CHANNEL.RgbMatrix, value, ...bytes);
  }

  save(): Promise<void> {
    return this.menu.save();
  }
}

const matrices = new WeakMap<Transport, MatrixRgbApi>();
export function matrixRgb(transport: Transport): MatrixRgbApi {
  let api = matrices.get(transport);
  if (!api) matrices.set(transport, (api = new MatrixRgbApi(transport)));
  return api;
}

function decodeColor(report: Uint8Array, at: number): HSV {
  return [report[at], report[at + 1], report[at + 2]];
}

async function writeRuns<T>(changes: ReadonlyMap<number, T>, max: number, write: (start: number, items: T[]) => Promise<void>) {
  const ordered = [...changes.keys()].sort((a, b) => a - b);
  for (let first = 0; first < ordered.length;) {
    const start = ordered[first];
    const items: T[] = [];
    do {
      items.push(changes.get(ordered[first++])!);
    } while (items.length < max && ordered[first] === start + items.length);
    await write(start, items);
  }
}

type MixedInfo = { readonly regionCount: number; readonly effectsPerRegion: number };

export class KeychronRgbApi {
  private cachedLedCount?: number;
  private cachedMixedInfo?: MixedInfo;

  constructor(private readonly transport: Transport) {}

  /**
   * Stream a full RGB frame (`[r0, g0, b0, ...]`) directly into firmware RAM via `0xAD` (zero flash wear).
   * Packs 9 LEDs per 32-byte raw HID packet: intermediate chunks set `flags = 1` (no reply) when the
   * transport supports fire-and-forget writes, and the last chunk uses `flags = 0` to pace on one ACK.
   */
  async streamLiveFrame(rgb: Uint8Array): Promise<void> {
    const totalLeds = Math.floor(rgb.length / 3);
    if (totalLeds === 0) return;
    const canSend = typeof this.transport.send === 'function';
    for (let start = 0; start < totalLeds; start += 9) {
      const count = Math.min(9, totalLeds - start);
      const isLast = start + count >= totalLeds;
      const packet = new Uint8Array(4 + count * 3);
      packet[0] = KC.LIVE_RGB_STREAM;
      packet[1] = start;
      packet[2] = count;
      packet[3] = !isLast && canSend ? 1 : 0;
      packet.set(rgb.subarray(start * 3, (start + count) * 3), 4);
      if (!isLast && canSend) {
        await this.transport.send!(packet);
      } else {
        const reply = await this.transport.request(packet);
        if (reply[0] === ID_UNHANDLED) throw new HidError('Live RGB streaming (0xAD) is unsupported');
      }
    }
  }

  private async request(command: number, ...args: number[]) {
    const report = await this.transport.request([KC.KEYCHRON_RGB, command, ...args]);
    if (report[0] === ID_UNHANDLED) throw new HidError(`RGB command 0x${hex(command)} is unsupported`);
    if (report[2] !== 0) throw new HidError(`keyboard rejected RGB command 0x${hex(command)}`);
    return report;
  }

  async version(): Promise<number> {
    const reply = await this.request(RGB.VERSION);
    return reply[3] | (reply[4] << 8);
  }

  async ledCount(): Promise<number> {
    return (this.cachedLedCount ??= (await this.request(RGB.LED_COUNT))[3]);
  }

  async ledIndices(row: number, cols: number): Promise<Uint8Array> {
    const mask = (1 << cols) - 1;
    const reply = await this.request(RGB.LED_INDEX, row, mask & 255, (mask >> 8) & 255, (mask >> 16) & 255);
    return reply.subarray(3, 3 + cols);
  }

  async perKeyType(): Promise<number> {
    return (await this.request(RGB.TYPE_GET))[3];
  }

  async setPerKeyType(type: number): Promise<void> {
    await this.request(RGB.TYPE_SET, type);
  }

  async colors(ledCount: number): Promise<HSV[]> {
    if (!Number.isInteger(ledCount) || ledCount < 0 || ledCount > (await this.ledCount())) {
      throw new HidError('Invalid LED count');
    }
    const colors: HSV[] = [];
    for (let start = 0; start < ledCount; start += 9) {
      const count = Math.min(9, ledCount - start);
      const reply = await this.request(RGB.COLORS_GET, start, count);
      for (let i = 0; i < count; i++) colors.push(decodeColor(reply, 3 + 3 * i));
    }
    return colors;
  }

  async setColors(changes: ReadonlyMap<number, HSV>): Promise<void> {
    if (!changes.size) return;
    const ledCount = await this.ledCount();
    // The firmware checks the chunk size but not the range within its LED array.
    for (const led of changes.keys()) {
      if (!Number.isInteger(led) || led < 0 || led >= ledCount) throw new HidError(`Invalid LED index ${led}`);
    }
    await writeRuns(changes, 9, async (start, colors) => {
      await this.request(RGB.COLORS_SET, start, colors.length, ...colors.flat());
    });
  }

  async indicators(): Promise<Indicators> {
    const reply = await this.request(RGB.INDICATORS_GET);
    return { supported: reply[3], disabled: reply[4], color: decodeColor(reply, 5) };
  }

  async setIndicators({ disabled, color }: Indicators): Promise<void> {
    await this.request(RGB.INDICATORS_SET, disabled, color[0], color[1], Math.max(128, color[2]));
  }

  async mixedInfo(): Promise<MixedInfo> {
    if (this.cachedMixedInfo) return this.cachedMixedInfo;
    const reply = await this.request(RGB.MIXED_INFO);
    return (this.cachedMixedInfo = { regionCount: reply[3], effectsPerRegion: reply[4] });
  }

  private async mixedRegion(region: number): Promise<number> {
    const { regionCount, effectsPerRegion } = await this.mixedInfo();
    // The firmware accepts region == regionCount even though it is outside its array.
    if (!Number.isInteger(region) || region < 0 || region >= regionCount) {
      throw new HidError(`Invalid mixed RGB region ${region}`);
    }
    return effectsPerRegion;
  }

  async regions(ledCount: number): Promise<number[]> {
    const regions: number[] = [];
    for (let start = 0; start < ledCount; start += 29) {
      const count = Math.min(29, ledCount - start);
      const reply = await this.request(RGB.REGIONS_GET, start, count);
      for (let i = 0; i < count; i++) regions.push(reply[3 + i]);
    }
    return regions;
  }

  async setRegions(changes: ReadonlyMap<number, number>): Promise<void> {
    await writeRuns(changes, 28, async (start, regions) => {
      await this.request(RGB.REGIONS_SET, start, regions.length, ...regions);
    });
  }

  async mixedEffects(region: number, count: number): Promise<MixedEffect[]> {
    const effectsPerRegion = await this.mixedRegion(region);
    if (!Number.isInteger(count) || count < 0 || count > effectsPerRegion) throw new HidError('Invalid effect count');
    const effects: MixedEffect[] = [];
    for (let start = 0; start < count; start += 3) {
      const size = Math.min(3, count - start);
      const reply = await this.request(RGB.EFFECTS_GET, region, start, size);
      const view = new DataView(reply.buffer, reply.byteOffset, reply.byteLength);
      for (let i = 0; i < size; i++) {
        const offset = 3 + i * 8;
        effects.push({
          effect: reply[offset],
          hue: reply[offset + 1],
          saturation: reply[offset + 2],
          speed: reply[offset + 3],
          duration: view.getUint32(offset + 4, true),
        });
      }
    }
    return effects;
  }

  async setMixedEffect(region: number, index: number, { effect, hue, saturation, speed, duration }: MixedEffect): Promise<void> {
    const effectsPerRegion = await this.mixedRegion(region);
    if (!Number.isInteger(index) || index < 0 || index >= effectsPerRegion) {
      throw new HidError(`Invalid mixed RGB effect slot ${index}`);
    }
    await this.request(
      RGB.EFFECTS_SET,
      region,
      index,
      1,
      effect,
      hue,
      saturation,
      speed,
      duration & 255,
      (duration >>> 8) & 255,
      (duration >>> 16) & 255,
      duration >>> 24,
    );
  }

  async save(): Promise<void> {
    await this.request(RGB.SAVE);
  }
}
