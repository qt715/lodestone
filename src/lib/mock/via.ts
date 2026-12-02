import { ID_UNHANDLED, REPORT_SIZE } from '../hid/transport';
import { factoryLayer } from '../protocol/via-defaults';
import { VIA, VIA_VALUE } from '../protocol/via';
import type { MockKeyboard } from './keyboard';

const LAYERS = 8;
const MACRO_SIZE = 1262;
const MACRO_COUNT = 16;

const splitBase = [
  0x14,
  0x1a,
  0x08,
  0x15,
  0x17, // Q W E R T
  0x04,
  0x16,
  0x07,
  0x09,
  0x0a, // A S D F G
  0x1d,
  0x1b,
  0x06,
  0x19,
  0x05, // Z X C V B
  0x29,
  0x2c,
  0x5221,
  0,
  0, // Esc Space MO(1)
  0x1c,
  0x18,
  0x0c,
  0x12,
  0x13, // Y U I O P
  0x0b,
  0x0d,
  0x0e,
  0x0f,
  0x33, // H J K L ;
  0x11,
  0x10,
  0x36,
  0x37,
  0x38, // N M , . /
  0x5222,
  0x28,
  0x2a,
  0,
  0x00a8, // MO(2) Enter Backspace · Mute
];
const splitEncoders = [0x00aa, 0x00a9, 0x004b, 0x004e]; // CCW then CW

export function installVia(kb: MockKeyboard, split = false): void {
  const { rows, cols, allKeys } = kb.definition;
  const layers = split ? 4 : LAYERS;
  const encoderCount = allKeys.reduce((count, key) => Math.max(count, (key.encoder ?? -1) + 1), 0);
  const encoders = new Uint16Array(layers * encoderCount * 2);
  const keymap = new Uint8Array(layers * rows * cols * 2);
  const keycodes = new DataView(keymap.buffer);
  const macros = new Uint8Array(MACRO_SIZE);
  const boot = performance.now();
  let layoutOptions = 0;

  function resetKeymap() {
    for (let layer = 0; layer < layers; layer++) {
      const defaults = split ? (layer === 0 ? splitBase : undefined) : factoryLayer(kb.definition, layer);
      for (let i = 0; i < rows * cols; i++) {
        keycodes.setUint16((layer * rows * cols + i) * 2, defaults?.[i] ?? (split ? 1 : 0));
      }
    }
    encoders.fill(1);
    if (split) encoders.set(splitEncoders);
  }

  function offsetOfKey(d: Uint8Array): number {
    const [, layer, row, col] = d;
    if (layer >= layers || row >= rows || col >= cols) return -1;
    return ((layer * rows + row) * cols + col) * 2;
  }

  function encoderIndex(d: Uint8Array): number {
    const [, layer, encoder, clockwise] = d;
    return (layer * encoderCount + encoder) * 2 + Number(clockwise !== 0);
  }

  resetKeymap();
  kb.on(VIA.GET_VERSION, (d) => {
    d[1] = 0;
    d[2] = 0x0c;
    return d;
  });
  kb.on(VIA.GET_VALUE, (d) => {
    const view = new DataView(d.buffer, d.byteOffset);
    if (d[1] === VIA_VALUE.UPTIME) view.setUint32(2, performance.now() - boot);
    else if (d[1] === VIA_VALUE.LAYOUT_OPTIONS) view.setUint32(2, layoutOptions);
    else if (d[1] === VIA_VALUE.FIRMWARE_VERSION) view.setUint32(2, split ? 1 : 0);
    else d[0] = ID_UNHANDLED;
    return d;
  });
  kb.on(VIA.SET_VALUE, (d) => {
    if (d[1] === VIA_VALUE.LAYOUT_OPTIONS) layoutOptions = split ? new DataView(d.buffer, d.byteOffset).getUint32(2) : d[5];
    else d[0] = ID_UNHANDLED;
    return d;
  });
  kb.on(VIA.GET_LAYER_COUNT, (d) => {
    d[1] = layers;
    return d;
  });
  kb.on(VIA.GET_KEYCODE, (d) => {
    const addr = offsetOfKey(d);
    d[4] = addr < 0 ? 0 : keymap[addr];
    d[5] = addr < 0 ? 0 : keymap[addr + 1];
    return d;
  });
  kb.on(VIA.SET_KEYCODE, (d) => {
    const addr = offsetOfKey(d);
    if (addr >= 0) {
      keymap[addr] = d[4];
      keymap[addr + 1] = d[5];
    }
    return d;
  });
  if (encoderCount) {
    kb.on(VIA.GET_ENCODER, (d) => {
      const code = d[1] < layers && d[2] < encoderCount ? encoders[encoderIndex(d)] : 0;
      d[4] = code >> 8;
      d[5] = code;
      return d;
    });
    kb.on(VIA.SET_ENCODER, (d) => {
      if (d[1] < layers && d[2] < encoderCount) encoders[encoderIndex(d)] = (d[4] << 8) | d[5];
      return d;
    });
  }
  kb.on(VIA.RESET_KEYMAP, (d) => {
    resetKeymap();
    return d;
  });
  kb.on(VIA.GET_MACRO_COUNT, (d) => {
    d[1] = MACRO_COUNT;
    return d;
  });
  kb.on(VIA.GET_MACRO_SIZE, (d) => {
    d[1] = MACRO_SIZE >> 8;
    d[2] = MACRO_SIZE & 0xff;
    return d;
  });
  kb.on(VIA.RESET_MACROS, (d) => {
    macros.fill(0);
    return d;
  });

  for (const [read, write, buffer] of [
    [VIA.GET_KEYMAP_BUFFER, VIA.SET_KEYMAP_BUFFER, keymap],
    [VIA.GET_MACRO_BUFFER, VIA.SET_MACRO_BUFFER, macros],
  ] as const) {
    kb.on(read, (d) => {
      const address = (d[1] << 8) | d[2];
      const size = Math.min(d[3], REPORT_SIZE - 4);
      for (let i = 0; i < size; i++) d[4 + i] = buffer[address + i] ?? 0;
      return d;
    });
    kb.on(write, (d) => {
      const address = (d[1] << 8) | d[2];
      const size = Math.min(d[3], REPORT_SIZE - 4, buffer.length - address);
      if (size > 0) buffer.set(d.subarray(4, 4 + size), address);
      return d;
    });
  }
}
