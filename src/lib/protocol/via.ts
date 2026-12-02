import { HidError, ID_UNHANDLED, REPORT_SIZE, hex, type Transport } from '../hid/transport';
import type { LayoutLabel } from '../device/layout';

export const VIA = {
  GET_VERSION: 0x01,
  GET_VALUE: 0x02,
  SET_VALUE: 0x03,
  GET_KEYCODE: 0x04,
  SET_KEYCODE: 0x05,
  RESET_KEYMAP: 0x06,
  GET_MACRO_COUNT: 0x0c,
  GET_MACRO_SIZE: 0x0d,
  GET_MACRO_BUFFER: 0x0e,
  SET_MACRO_BUFFER: 0x0f,
  RESET_MACROS: 0x10,
  GET_LAYER_COUNT: 0x11,
  GET_KEYMAP_BUFFER: 0x12,
  SET_KEYMAP_BUFFER: 0x13,
  GET_ENCODER: 0x14,
  SET_ENCODER: 0x15,
} as const;

export const VIA_VALUE = { UPTIME: 0x01, LAYOUT_OPTIONS: 0x02, FIRMWARE_VERSION: 0x04 } as const;
const BUFFER_HEADER = 4;
const CHUNK_SIZE = REPORT_SIZE - BUFFER_HEADER;
const keymapQueue = new WeakMap<Transport, Promise<unknown>>();
const macroQueue = new WeakMap<Transport, Promise<unknown>>();

const optionWidth = (label: LayoutLabel) => (typeof label === 'string' ? 1 : Math.ceil(Math.log2(Math.max(2, label.length - 1))));

/** VIA stores the last layout option in the least significant bits. */
export function packLayoutOptions(labels: readonly LayoutLabel[], choices: readonly number[]): number {
  let packed = 0;
  for (let i = 0; i < labels.length; i++) {
    const width = optionWidth(labels[i]);
    packed = packed * 2 ** width + (choices[i] ?? 0);
  }
  return packed >>> 0;
}

export function unpackLayoutOptions(labels: readonly LayoutLabel[], packed: number): number[] {
  const choices = new Array<number>(labels.length);
  for (let i = labels.length - 1; i >= 0; i--) {
    const radix = 2 ** optionWidth(labels[i]);
    choices[i] = packed % radix;
    packed = Math.floor(packed / radix);
  }
  return choices;
}

// The HID transport orders individual reports, not a sequence of chunks. A panel
// remounted during a save must read after the write (including the macro guard).
function transaction<T>(queue: WeakMap<Transport, Promise<unknown>>, transport: Transport, op: () => Promise<T>): Promise<T> {
  const prior = queue.get(transport);
  const result = prior ? prior.then(op, op) : op();
  queue.set(transport, result);
  const release = () => {
    if (queue.get(transport) === result) queue.delete(transport);
  };
  void result.then(release, release);
  return result;
}

export class ViaApi {
  private readonly transport: Transport;
  private readonly cellsPerLayer: number;

  constructor(transport: Transport, rows: number, cols: number) {
    this.transport = transport;
    this.cellsPerLayer = rows * cols;
  }

  private async request(payload: ArrayLike<number>): Promise<Uint8Array> {
    const reply = await this.transport.request(payload);
    if (reply[0] === ID_UNHANDLED) throw new HidError(`VIA command 0x${hex(payload[0])} is not supported`);
    return reply;
  }

  async getVersion(): Promise<number> {
    const d = await this.request([VIA.GET_VERSION]);
    return (d[1] << 8) | d[2];
  }

  async getLayerCount(): Promise<number> {
    return (await this.request([VIA.GET_LAYER_COUNT]))[1];
  }

  async getKeycode(layer: number, row: number, col: number): Promise<number> {
    const d = await transaction(keymapQueue, this.transport, () => this.request([VIA.GET_KEYCODE, layer, row, col]));
    return (d[4] << 8) | d[5];
  }

  async setKeycode(layer: number, row: number, col: number, keycode: number): Promise<void> {
    await transaction(keymapQueue, this.transport, () => this.request([VIA.SET_KEYCODE, layer, row, col, keycode >> 8, keycode & 0xff]));
  }

  async getEncoder(layer: number, encoder: number, clockwise: boolean): Promise<number> {
    const d = await transaction(keymapQueue, this.transport, () => this.request([VIA.GET_ENCODER, layer, encoder, Number(clockwise)]));
    return (d[4] << 8) | d[5];
  }

  async setEncoder(layer: number, encoder: number, clockwise: boolean, keycode: number): Promise<void> {
    await transaction(keymapQueue, this.transport, () =>
      this.request([VIA.SET_ENCODER, layer, encoder, Number(clockwise), keycode >> 8, keycode & 0xff]),
    );
  }

  async resetKeymap(): Promise<void> {
    await transaction(keymapQueue, this.transport, () => this.request([VIA.RESET_KEYMAP]));
  }

  private async readBuffer(command: number, offset: number, length: number): Promise<Uint8Array> {
    const bytes = new Uint8Array(length);
    for (let i = 0; i < length; i += CHUNK_SIZE) {
      const address = offset + i;
      const size = Math.min(CHUNK_SIZE, length - i);
      const d = await this.request([command, address >> 8, address & 0xff, size]);
      bytes.set(d.subarray(BUFFER_HEADER, BUFFER_HEADER + size), i);
    }
    return bytes;
  }

  private async writeBuffer(command: number, offset: number, bytes: Uint8Array): Promise<void> {
    const report = new Uint8Array(REPORT_SIZE);
    report[0] = command;
    for (let i = 0; i < bytes.length; i += CHUNK_SIZE) {
      const address = offset + i;
      const size = Math.min(CHUNK_SIZE, bytes.length - i);
      report[1] = address >> 8;
      report[2] = address & 0xff;
      report[3] = size;
      report.set(bytes.subarray(i, i + size), BUFFER_HEADER);
      await this.request(report.subarray(0, BUFFER_HEADER + size));
    }
  }

  private async readKeymap(offset: number, cells: number): Promise<Uint16Array> {
    const bytes = await this.readBuffer(VIA.GET_KEYMAP_BUFFER, offset, cells * 2);
    const map = new Uint16Array(cells);
    for (let i = 0; i < cells; i++) map[i] = (bytes[2 * i] << 8) | bytes[2 * i + 1];
    return map;
  }

  private writeKeymap(offset: number, map: Uint16Array): Promise<void> {
    const bytes = new Uint8Array(map.length * 2);
    for (let i = 0; i < map.length; i++) {
      bytes[2 * i] = map[i] >> 8;
      bytes[2 * i + 1] = map[i];
    }
    return this.writeBuffer(VIA.SET_KEYMAP_BUFFER, offset, bytes);
  }

  /** Flat matrix order: layer, then row, then column. */
  async getKeymap(layerCount?: number): Promise<Uint16Array> {
    return transaction(keymapQueue, this.transport, async () =>
      this.readKeymap(0, (layerCount ?? (await this.getLayerCount())) * this.cellsPerLayer),
    );
  }

  async setKeymap(map: Uint16Array): Promise<void> {
    await transaction(keymapQueue, this.transport, () => this.writeKeymap(0, map));
  }

  /** Flat matrix order: row, then column. */
  async getLayer(layer: number): Promise<Uint16Array> {
    return transaction(keymapQueue, this.transport, () => this.readKeymap(layer * this.cellsPerLayer * 2, this.cellsPerLayer));
  }

  async setLayer(layer: number, map: Uint16Array): Promise<void> {
    if (map.length !== this.cellsPerLayer) throw new HidError('Keymap layer has the wrong number of matrix positions');
    await transaction(keymapQueue, this.transport, () => this.writeKeymap(layer * this.cellsPerLayer * 2, map));
  }

  async getMacroCount(): Promise<number> {
    return (await this.request([VIA.GET_MACRO_COUNT]))[1];
  }

  async getMacroBufferSize(): Promise<number> {
    const d = await this.request([VIA.GET_MACRO_SIZE]);
    return (d[1] << 8) | d[2];
  }

  async getMacroBuffer(size?: number): Promise<Uint8Array> {
    return transaction(macroQueue, this.transport, async () =>
      this.readBuffer(VIA.GET_MACRO_BUFFER, 0, size ?? (await this.getMacroBufferSize())),
    );
  }

  async setMacroBuffer(bytes: Uint8Array, capacity?: number): Promise<void> {
    await transaction(macroQueue, this.transport, async () => {
      const size = capacity ?? (await this.getMacroBufferSize());
      if (bytes.length !== size || !size || bytes[size - 1] !== 0)
        throw new HidError('Macro buffer must fill the device capacity and end with NUL');
      const last = size - 1;
      // QMK suppresses playback while the final EEPROM byte is nonzero.
      await this.request([VIA.SET_MACRO_BUFFER, last >> 8, last & 0xff, 1, 0xff]);
      await this.writeBuffer(VIA.SET_MACRO_BUFFER, 0, bytes);
    });
  }

  async resetMacros(): Promise<void> {
    await transaction(macroQueue, this.transport, () => this.request([VIA.RESET_MACROS]));
  }

  async getUptime(): Promise<number> {
    const d = await this.request([VIA.GET_VALUE, VIA_VALUE.UPTIME]);
    return new DataView(d.buffer, d.byteOffset).getUint32(2);
  }

  async getLayoutOptions(): Promise<number> {
    const d = await this.request([VIA.GET_VALUE, VIA_VALUE.LAYOUT_OPTIONS]);
    return new DataView(d.buffer, d.byteOffset).getUint32(2);
  }

  async getFirmwareVersion(): Promise<number> {
    const d = await this.request([VIA.GET_VALUE, VIA_VALUE.FIRMWARE_VERSION]);
    return new DataView(d.buffer, d.byteOffset).getUint32(2);
  }

  async setLayoutOptions(options: number): Promise<void> {
    await this.request([
      VIA.SET_VALUE,
      VIA_VALUE.LAYOUT_OPTIONS,
      options >>> 24,
      (options >>> 16) & 0xff,
      (options >>> 8) & 0xff,
      options & 0xff,
    ]);
  }
}

export type MacroAction = { kind: 'text'; text: string } | { kind: 'delay'; ms: number } | { kind: 'tap' | 'down' | 'up'; key: number };

const SS_PREFIX = 1;
const SS = { tap: 1, down: 2, up: 3, delay: 4 } as const;
// Playback blocks the keyboard’s main loop while a delay runs.
export const MAX_MACRO_DELAY = 10_000;
// Read older macros with longer delays so users can shorten them without erasing the buffer.
const MAX_DEVICE_DELAY = Math.floor(0xffff_fffe / 100); // 32-bit ChibiOS interval at 100 kHz
// These are the ASCII characters with usable entries in QMK's US send-string table.
const invalidText = /[^\x08\t\n\x1b\x20-\x7e\x7f]/;

export function macroActionSize(action: MacroAction): number {
  switch (action.kind) {
    case 'text':
      if (invalidText.test(action.text)) throw new HidError('Macro text must be ASCII; use tap actions for other keys');
      return action.text.length;
    case 'delay':
      if (!Number.isInteger(action.ms) || action.ms < 0 || action.ms > MAX_MACRO_DELAY) {
        throw new HidError(
          'Macro delays must be whole numbers from 0 to 10,000 ms because the keyboard cannot scan keys or reply during a delay',
        );
      }
      return 3 + String(action.ms).length;
    default:
      if (!Number.isInteger(action.key) || action.key < 1 || action.key > 0xff)
        throw new HidError('Macro actions require a nonzero 8-bit keycode');
      return 3;
  }
}

/** Includes one NUL per slot, even for empty macros. */
export function macroBytes(actions: readonly MacroAction[]): number {
  return actions.reduce((size, action) => size + macroActionSize(action), 1);
}

export function encodeMacros(macros: readonly (readonly MacroAction[])[], capacity: number): Uint8Array {
  const used = macros.reduce((size, actions) => size + macroBytes(actions), 0);
  if (used > capacity) throw new HidError(`Macros need ${used} bytes, but the keyboard has ${capacity}`);
  const bytes = new Uint8Array(capacity);
  let i = 0;
  for (const actions of macros) {
    for (const action of actions) {
      if (action.kind === 'text') {
        for (let j = 0; j < action.text.length; j++) bytes[i++] = action.text.charCodeAt(j);
      } else {
        bytes[i++] = SS_PREFIX;
        bytes[i++] = SS[action.kind];
        if (action.kind === 'delay') {
          const digits = String(action.ms);
          for (let j = 0; j < digits.length; j++) bytes[i++] = digits.charCodeAt(j);
          bytes[i++] = 0x7c; // '|', consumed by send_string before the next action
        } else bytes[i++] = action.key;
      }
    }
    i++; // zero-initialized slot terminator
  }
  return bytes;
}

export function decodeMacros(bytes: Uint8Array, count: number): MacroAction[][] {
  if (bytes.length && bytes[bytes.length - 1] !== 0)
    throw new HidError('A previous macro write was interrupted; clear the macro buffer to repair it');
  const macros: MacroAction[][] = [];
  let i = 0;
  for (let slot = 0; slot < count; slot++) {
    const actions: MacroAction[] = [];
    const fail = () => new HidError(`Invalid VIA data in macro ${slot} at byte ${i}`);
    while (i < bytes.length && bytes[i] !== 0) {
      if (bytes[i] !== SS_PREFIX) {
        const start = i;
        while (i < bytes.length && bytes[i] !== 0 && bytes[i] !== SS_PREFIX) i++;
        const text = String.fromCharCode(...bytes.subarray(start, i));
        if (invalidText.test(text)) throw fail();
        actions.push({ kind: 'text', text });
      } else {
        const op = bytes[++i];
        i++;
        if (op === SS.delay) {
          const start = i;
          let ms = 0;
          while (bytes[i] >= 0x30 && bytes[i] <= 0x39) ms = ms * 10 + bytes[i++] - 0x30;
          if (i === start || bytes[i] !== 0x7c || ms > MAX_DEVICE_DELAY) throw fail();
          i++;
          actions.push({ kind: 'delay', ms });
        } else {
          const kind = op === SS.tap ? 'tap' : op === SS.down ? 'down' : op === SS.up ? 'up' : undefined;
          if (!kind || !bytes[i]) throw fail();
          actions.push({ kind, key: bytes[i++] });
        }
      }
    }
    if (i >= bytes.length) throw fail();
    i++;
    macros.push(actions);
  }
  return macros;
}
