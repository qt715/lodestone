/**
 * What the keymap editor needs from a keyboard, in QMK keycodes and VIA's flat layer/row/column order. VIA
 * keyboards implement it with {@link ViaApi}; RongYuan boards translate their own entries (royuan-keymap.ts).
 */
export interface KeymapApi {
  getLayerCount(): Promise<number>;
  getKeymap(layerCount?: number): Promise<Uint16Array>;
  setKeycode(layer: number, row: number, col: number, keycode: number): Promise<void>;
  getEncoder(layer: number, encoder: number, clockwise: boolean): Promise<number>;
  setEncoder(layer: number, encoder: number, clockwise: boolean, keycode: number): Promise<void>;
  setKeymap(map: Uint16Array): Promise<void>;
  resetKeymap(): Promise<void>;
}
