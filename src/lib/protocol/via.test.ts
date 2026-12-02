import { expect, test } from 'bun:test';
import { VIA_DEMO_DEFINITION } from '../device/fixtures/split-via';
import { DEMO_DEFINITION } from '../device/layout';
import type { RequestOptions } from '../hid/transport';
import { MockKeyboard } from '../mock/keyboard';
import { installVia } from '../mock/via';
import { decodeMacros, encodeMacros, packLayoutOptions, unpackLayoutOptions, ViaApi, type MacroAction } from './via';

class RecordedKeyboard extends MockKeyboard {
  reports: number[][] = [];

  override request(payload: ArrayLike<number>, options?: RequestOptions) {
    this.reports.push(Array.from(payload));
    return super.request(payload, options);
  }
}

function setup() {
  const definition = DEMO_DEFINITION;
  const keyboard = new RecordedKeyboard(definition);
  installVia(keyboard);
  return { keyboard, api: new ViaApi(keyboard, definition.rows, definition.cols) };
}

test('VIA keymaps use big-endian values, 28-byte transfers, and flat matrix order', async () => {
  const { api, keyboard } = setup();
  expect(await api.getVersion()).toBe(12);
  expect(await api.getLayerCount()).toBe(8);
  const defaults = await api.getKeymap(8);
  expect(defaults.length).toBe(8 * 96);
  expect(defaults[0]).toBe(0x29); // Esc (Mac base)
  expect(defaults[3]).toBe(0x7e04); // Mission Control (Mac base)
  expect(defaults[2 * 96 + 3]).toBe(0x3c); // F3 (Win base)
  expect(defaults[7 * 96 + 95]).toBe(1); // transparent, even at unused positions
  const reads = keyboard.reports.filter(([command]) => command === 0x12);
  expect(reads[0]).toEqual([0x12, 0, 0, 28]);
  expect(reads[10]).toEqual([0x12, 1, 24, 28]);
  expect(reads.at(-1)).toEqual([0x12, 5, 232, 24]);

  const layer = 6;
  const map = Uint16Array.from({ length: 96 }, (_, index) => 0x5200 + index);
  await api.setLayer(layer, map);
  const writes = keyboard.reports.filter(([command]) => command === 0x13);
  expect(writes[0].slice(0, 8)).toEqual([0x13, 4, 128, 28, 0x52, 0, 0x52, 1]);
  expect(writes[1].slice(0, 8)).toEqual([0x13, 4, 156, 28, 0x52, 14, 0x52, 15]);
  expect(writes.at(-1)?.slice(0, 4)).toEqual([0x13, 5, 40, 24]);
  expect(await api.getLayer(layer)).toEqual(map);
  // The firmware's scalar and buffer endpoints address the same EEPROM bytes.
  expect(await api.getKeycode(layer, 5, 15)).toBe(0x525f);
  expect(await api.getKeycode(layer + 1, 5, 15)).toBe(1);
  await api.setKeycode(2, 0, 0, 0x5227);
  expect(keyboard.reports.at(-1)).toEqual([5, 2, 0, 0, 0x52, 0x27]);
  expect((await api.getLayer(2))[0]).toBe(0x5227);
  await api.resetKeymap();
  expect(await api.getKeycode(layer, 5, 15)).toBe(1);
  expect(await api.getKeycode(2, 0, 0)).toBe(0x29);
});

const sequence: MacroAction[] = [
  { kind: 'text', text: 'Hi!|' },
  { kind: 'down', key: 0xe0 },
  { kind: 'tap', key: 0x06 },
  { kind: 'delay', ms: 125 },
  { kind: 'up', key: 0xe0 },
];
const knownBytes = [0x48, 0x69, 0x21, 0x7c, 1, 2, 0xe0, 1, 1, 0x06, 1, 4, 0x31, 0x32, 0x35, 0x7c, 1, 3, 0xe0, 0, 0];

test('VIA macros match send_string bytes and reject malformed or overflowing actions', () => {
  expect([...encodeMacros([sequence, []], 21)]).toEqual(knownBytes);
  expect(decodeMacros(Uint8Array.from(knownBytes), 2)).toEqual([sequence, []]);
  expect(() => encodeMacros([sequence, []], 20)).toThrow(/need 21 bytes/i);
  expect(() => encodeMacros([[{ kind: 'tap', key: 0x5221 }]], 20)).toThrow(/8-bit/);
  expect(() => encodeMacros([[{ kind: 'text', text: 'é' }]], 20)).toThrow(/ASCII/);
  expect(() => decodeMacros(Uint8Array.of(1, 4, 97, 0), 1)).toThrow(/Invalid VIA data/);
  expect(() => decodeMacros(Uint8Array.of(0, 0xff), 1)).toThrow(/interrupted/);
});

test('Macro writes cap blocking delays at 10 seconds but older delays can still be read', () => {
  const boundary = [{ kind: 'delay', ms: 10_000 }] satisfies MacroAction[];
  expect([...encodeMacros([boundary], 9)]).toEqual([1, 4, 0x31, 0x30, 0x30, 0x30, 0x30, 0x7c, 0]);
  expect(() => encodeMacros([[{ kind: 'delay', ms: 10_001 }]], 20)).toThrow(/0 to 10,000 ms/);
  expect(decodeMacros(Uint8Array.of(1, 4, 0x37, 0x30, 0x30, 0x30, 0x30, 0x7c, 0), 1)).toEqual([[{ kind: 'delay', ms: 70_000 }]]);
});

test('Macros round trip through demo EEPROM and guard the buffer until the final chunk', async () => {
  const { api, keyboard } = setup();
  const count = await api.getMacroCount();
  const capacity = await api.getMacroBufferSize();
  expect(count).toBe(16);
  expect(capacity).toBe(1262);
  const slots = Array.from({ length: count }, (_, i) => (i === 9 ? sequence : []));
  const writing = api.setMacroBuffer(encodeMacros(slots, capacity), capacity);
  // Re-opening a panel while a write is pending must not see an incomplete buffer.
  const reopened = new ViaApi(keyboard, keyboard.definition.rows, keyboard.definition.cols);
  const reading = reopened.getMacroBuffer(capacity);
  await writing;
  const writes = keyboard.reports.filter(([command]) => command === 0x0f);
  expect(writes[0]).toEqual([0x0f, 0x04, 0xed, 1, 0xff]);
  expect(writes[1].slice(0, 16)).toEqual([0x0f, 0, 0, 28, ...Array(9).fill(0), 0x48, 0x69, 0x21]);
  expect(writes.at(-1)).toEqual([0x0f, 4, 236, 2, 0, 0]);
  expect(decodeMacros(await reading, count)).toEqual(slots);
  await api.resetMacros();
  expect(decodeMacros(await api.getMacroBuffer(capacity), count)).toEqual(Array.from({ length: count }, () => []));
});

test('Layout options send a 32-bit value, with only the configured EEPROM byte retained', async () => {
  const { api, keyboard } = setup();
  expect(await api.getLayoutOptions()).toBe(0);
  await api.setLayoutOptions(0x89abcdef);
  expect(keyboard.reports.at(-1)).toEqual([3, 2, 0x89, 0xab, 0xcd, 0xef]);
  expect(await api.getLayoutOptions()).toBe(0xef);
});

test('layout options pack first group high and support the unsigned 32-bit EEPROM field', () => {
  const labels = ['Split backspace', ['Bottom row', 'ANSI', '7U', 'HHKB'], 'ISO enter'];
  expect(packLayoutOptions(labels, [1, 2, 0])).toBe(0b1100);
  expect(unpackLayoutOptions(labels, 0b1100)).toEqual([1, 2, 0]);
  expect(unpackLayoutOptions(labels, 0b0011)).toEqual([0, 1, 1]);
  const toggles = Array<string>(32).fill('Layout toggle');
  const positions = [1, ...Array<number>(30).fill(0), 1];
  expect(packLayoutOptions(toggles, positions)).toBe(0x8000_0001);
  expect(unpackLayoutOptions(toggles, 0x8000_0001)).toEqual(positions);
});

test('encoder reports address layer, knob, direction and big-endian keycode independently', async () => {
  const definition = VIA_DEMO_DEFINITION;
  const keyboard = new RecordedKeyboard(definition);
  installVia(keyboard, true);
  const api = new ViaApi(keyboard, definition.rows, definition.cols);
  expect((await keyboard.request([0xa0]))[0]).toBe(0xff);
  expect(await api.getEncoder(0, 1, false)).toBe(0x4b);
  expect(keyboard.reports.at(-1)).toEqual([0x14, 0, 1, 0]);
  await api.setEncoder(2, 1, true, 0x5223);
  expect(keyboard.reports.at(-1)).toEqual([0x15, 2, 1, 1, 0x52, 0x23]);
  expect(await api.getEncoder(2, 1, true)).toBe(0x5223);
  expect(keyboard.reports.at(-1)).toEqual([0x14, 2, 1, 1]);
  expect(await api.getEncoder(2, 1, false)).toBe(1);
  expect(await api.getEncoder(2, 0, true)).toBe(1);
  expect(await api.getEncoder(0, 1, true)).toBe(0x4e);
  await api.resetKeymap();
  expect(await api.getEncoder(2, 1, true)).toBe(1);
});
