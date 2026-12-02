import { HidError, hex, ID_UNHANDLED } from '../hid/transport';
import type { Transport } from '../hid/transport';
import { KC } from './keychron';

export const MISC = {
  VERSION: 0x01,
  DFU_INFO: 0x02,
  LANGUAGE_GET: 0x03,
  LANGUAGE_SET: 0x04,
  DEBOUNCE_GET: 0x05,
  DEBOUNCE_SET: 0x06,
  WIRELESS_GET: 0x0b,
  WIRELESS_SET: 0x0c,
  REPORT_RATE_GET: 0x0d,
  REPORT_RATE_SET: 0x0e,
  NKRO_GET: 0x12,
  NKRO_SET: 0x13,
} as const;

export const MISC_FEATURE = {
  DFU_INFO: 1 << 0,
  LANGUAGE: 1 << 1,
  DEBOUNCE: 1 << 2,
  WIRELESS: 1 << 4,
  REPORT_RATE: 1 << 5,
  NKRO: 1 << 7,
} as const;

export const DEBOUNCE_MODES = [
  'Deferred · global',
  'Deferred · per row',
  'Deferred · per key',
  'Eager · per row',
  'Eager · per key',
  'Eager press / deferred release',
  'None',
] as const;

export interface WirelessTimeouts {
  backlight: number;
  sleep: number;
}

export interface DfuInfo {
  chip?: string;
  bootloader?: number;
}

export interface NkroInfo {
  enabled: boolean;
  configurable: boolean;
  adaptive: boolean;
}

const u16 = (bytes: Uint8Array, offset: number) => bytes[offset] | (bytes[offset + 1] << 8);

function integer(value: number, min: number, max: number, label: string) {
  if (!Number.isInteger(value) || value < min || value > max) {
    throw new HidError(`${label} must be a whole number from ${min} to ${max}`);
  }
}

export function decodeDfuInfo(reply: Uint8Array): DfuInfo {
  const info: DfuInfo = {};
  for (let i = 3; i < reply.length && reply[i] !== 0;) {
    const type = reply[i++];
    const size = reply[i++];
    if (!size || i + size > reply.length) throw new HidError('invalid DFU information');
    if (type === 1) info.chip = new TextDecoder().decode(reply.subarray(i, i + size)).replace(/^"(.*)"$/, '$1');
    if (type === 2 && size === 1) info.bootloader = reply[i];
    i += size;
  }
  return info;
}

export class MiscApi {
  constructor(private readonly transport: Transport) {}

  private async request(command: number, ...args: number[]) {
    const reply = await this.transport.request([KC.MISC_CMD_GROUP, command, ...args]);
    if (reply[0] === ID_UNHANDLED) throw new HidError(`settings command 0x${hex(command)} is unsupported`);
    if (reply[2] !== 0) throw new HidError(`keyboard rejected settings command 0x${hex(command)}`);
    return reply;
  }

  async info(): Promise<{ version: number; features: number }> {
    const reply = await this.request(MISC.VERSION);
    return { version: u16(reply, 3), features: reply[5] };
  }

  async dfu(): Promise<DfuInfo> {
    return decodeDfuInfo(await this.request(MISC.DFU_INFO));
  }

  async nkro(): Promise<NkroInfo> {
    const bits = (await this.request(MISC.NKRO_GET))[3];
    return { enabled: !!(bits & 1), configurable: !!(bits & 2), adaptive: !!(bits & 4) };
  }

  async setNkro(enabled: boolean): Promise<void> {
    await this.request(MISC.NKRO_SET, Number(enabled));
  }

  async wireless(): Promise<WirelessTimeouts> {
    const reply = await this.request(MISC.WIRELESS_GET);
    return { backlight: u16(reply, 3), sleep: u16(reply, 5) };
  }

  async setWireless({ backlight, sleep }: WirelessTimeouts): Promise<void> {
    integer(backlight, 5, 0xffff, 'Backlight timeout');
    integer(sleep, 60, 0xffff, 'Sleep timeout');
    await this.request(MISC.WIRELESS_SET, backlight & 0xff, backlight >> 8, sleep & 0xff, sleep >> 8);
  }

  async reportRate(): Promise<{ divisor: number; supported: number }> {
    const reply = await this.request(MISC.REPORT_RATE_GET);
    return { divisor: reply[3], supported: reply[4] };
  }

  async setReportRate(divisor: number): Promise<void> {
    integer(divisor, 0, 6, 'Report rate divisor');
    await this.request(MISC.REPORT_RATE_SET, divisor);
  }

  async debounce(): Promise<{ backend: number; mode: number; time: number }> {
    const reply = await this.request(MISC.DEBOUNCE_GET);
    return { backend: reply[3], mode: reply[4], time: reply[5] };
  }

  async setDebounce(mode: number, time: number): Promise<void> {
    integer(mode, 0, DEBOUNCE_MODES.length - 1, 'Debounce mode');
    integer(time, 0, mode === 5 ? 127 : 255, 'Debounce duration');
    await this.request(MISC.DEBOUNCE_SET, mode, time);
  }

  async language(): Promise<number> {
    return (await this.request(MISC.LANGUAGE_GET))[3];
  }

  async setLanguage(value: number): Promise<void> {
    integer(value, 0, 255, 'Language byte');
    await this.request(MISC.LANGUAGE_SET, value);
  }
}
