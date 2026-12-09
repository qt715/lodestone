/**
 * The keymap editor's view of a RongYuan board: two layers (base, Fn) of the active profile, in QMK keycodes,
 * flat in VIA's layer/row/column order so the editor treats it like any VIA keyboard.
 */
import type { RoyuanModel } from '../device/royuan';
import { HidError } from '../hid/transport';
import { keycodeLabel } from '../keycodes';
import type { KeymapApi } from './keymap';
import { entryAt, slotOf, SLOTS, type KeyEntry, type KeymapLayer, type RoyuanApi } from './royuan';
import type { RoyuanKeycodes } from './royuan-keys';

export const ROYUAN_LAYERS: readonly KeymapLayer[] = ['base', 'fn'];
export const ROYUAN_LAYER_NAMES = ['Base', 'Fn'];

export class RoyuanKeymap implements KeymapApi {
  /** Raw layers as last read or written, to diff bulk changes against and to answer encoder reads. */
  private readonly raw: Uint8Array[] = [];

  constructor(
    private readonly api: RoyuanApi,
    private readonly model: RoyuanModel,
    readonly keycodes: RoyuanKeycodes,
    private readonly profile: number,
  ) {}

  private get rows() {
    return this.model.definition.rows;
  }

  private get cols() {
    return this.model.definition.cols;
  }

  private slot(row: number, col: number): number {
    const slot = slotOf(row, col);
    if (row >= this.rows || slot >= SLOTS) throw new HidError(`no keymap slot at ${row},${col}`);
    return slot;
  }

  async getLayerCount(): Promise<number> {
    return ROYUAN_LAYERS.length;
  }

  async getKeymap(): Promise<Uint16Array> {
    const cells = this.rows * this.cols;
    const map = new Uint16Array(ROYUAN_LAYERS.length * cells);
    for (const [index, layer] of ROYUAN_LAYERS.entries()) {
      const raw = await this.api.readLayer(this.profile, layer);
      this.keycodes.learn(raw);
      this.raw[index] = raw;
      for (let row = 0; row < this.rows; row++)
        for (let col = 0; col < this.cols; col++) {
          const slot = slotOf(row, col);
          if (slot < SLOTS) map[index * cells + row * this.cols + col] = this.keycodes.toKeycode(entryAt(raw, slot), layer);
        }
    }
    return map;
  }

  private async write(index: number, slot: number, entry: KeyEntry): Promise<void> {
    await this.api.writeKey(this.profile, ROYUAN_LAYERS[index], slot, entry);
    this.raw[index]?.set(entry, slot * 4);
  }

  private entry(index: number, code: number): KeyEntry {
    const layer = ROYUAN_LAYERS[index];
    const entry = this.keycodes.toEntry(code, layer);
    if (!entry)
      throw new HidError(
        `${keycodeLabel(code, this.keycodes.customKeycodes)} cannot be stored on the ${ROYUAN_LAYER_NAMES[index]} layer of this keyboard`,
      );
    return entry;
  }

  async setKeycode(layer: number, row: number, col: number, code: number): Promise<void> {
    await this.write(layer, this.slot(row, col), this.entry(layer, code));
  }

  private encoderSlot(encoder: number, clockwise: boolean): number {
    const knob = this.model.encoders[encoder];
    if (!knob) throw new HidError(`no encoder ${encoder}`);
    return clockwise ? knob.cw : knob.ccw;
  }

  async getEncoder(layer: number, encoder: number, clockwise: boolean): Promise<number> {
    const raw = this.raw[layer] ?? (await this.api.readLayer(this.profile, ROYUAN_LAYERS[layer]));
    return this.keycodes.toKeycode(entryAt(raw, this.encoderSlot(encoder, clockwise)), ROYUAN_LAYERS[layer]);
  }

  async setEncoder(layer: number, encoder: number, clockwise: boolean, code: number): Promise<void> {
    await this.write(layer, this.encoderSlot(encoder, clockwise), this.entry(layer, code));
  }

  /** Writes only the slots that differ from what is on the board; every write lands in flash. */
  private async writeLayer(index: number, target: (slot: number) => KeyEntry | undefined): Promise<void> {
    const raw = this.raw[index] ?? (await this.api.readLayer(this.profile, ROYUAN_LAYERS[index]));
    this.raw[index] = raw;
    for (let slot = 0; slot < SLOTS; slot++) {
      const next = target(slot);
      if (next && entryAt(raw, slot).some((b, i) => b !== next[i])) await this.write(index, slot, next);
    }
  }

  async setKeymap(map: Uint16Array): Promise<void> {
    const cells = this.rows * this.cols;
    for (const index of ROYUAN_LAYERS.keys()) {
      // Validate the whole layer before the first write, so a bad backup changes nothing.
      const entries = new Map<number, KeyEntry>();
      for (let row = 0; row < this.rows; row++)
        for (let col = 0; col < this.cols; col++) {
          const slot = slotOf(row, col);
          if (slot < SLOTS) entries.set(slot, this.entry(index, map[index * cells + row * this.cols + col]));
        }
      await this.writeLayer(index, (slot) => entries.get(slot));
    }
  }

  get canReset(): boolean {
    return this.model.factoryKeymap !== undefined;
  }

  async resetKeymap(): Promise<void> {
    const factory = this.model.factoryKeymap;
    if (!factory) throw new HidError('no factory keymap is known for this keyboard');
    for (const [index, layer] of ROYUAN_LAYERS.entries()) await this.writeLayer(index, (slot) => entryAt(factory[layer], slot));
  }
}
