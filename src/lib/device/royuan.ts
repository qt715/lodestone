/**
 * RongYuan boards Lodestone knows, keyed by the vendor device id the identify command returns. The USB product
 * id is shared between unrelated boards (3151:5030 is also a GamaKay TK75HE-V2), so it never picks the record.
 */
import { REPORT_RATES, type LightFlags, type ReportRateHz } from '../protocol/royuan';
import nj98cpV4 from './definitions/royuan/keydous_nj98cp_v4.json';
import nj98cpV4sFactory from './definitions/royuan/keydous_nj98cp_v4s_factory_keymap.json';
import { loadDefinition, type KeyboardDefinition, type ViaDefinition } from './layout';

const fromHex = (hex: string) => Uint8Array.from(hex.match(/../g) ?? [], (b) => parseInt(b, 16));

/** A profile's keymap as shipped: base and Fn layer, 512 bytes each. */
export interface FactoryKeymap {
  base: Uint8Array;
  fn: Uint8Array;
}

export const NJ98CP_V4S_FACTORY: FactoryKeymap = { base: fromHex(nj98cpV4sFactory.base), fn: fromHex(nj98cpV4sFactory.fn) };

export interface LightEffect {
  mode: number;
  name: string;
  /** The effect moves, so speed applies. */
  speed: boolean;
  /** The effect can take a fixed colour instead of walking the rainbow. */
  color: boolean;
  /** Variants by option index (directions and the like). */
  options?: readonly string[];
}

export interface RoyuanModel {
  deviceId: number;
  definition: KeyboardDefinition;
  profiles: number;
  /** Actuation range the vendor offers, in mm. */
  actuation: { min: number; max: number };
  /** Bottomed-out travel, in mm: the measured end of the switch, for drawing. */
  fullTravel: number;
  /** Supported wired USB report rates (Hz). */
  reportRates: readonly ReportRateHz[];
  /** Fixed hardware matrix scan rate (Hz), when known. */
  scanRateHz?: number;
  /** Knobs: the matrix slots turning left and right press, by encoder index of the layout. */
  encoders: readonly { ccw: number; cw: number }[];
  light: LightFlags & { brightnessMax: number; effects: readonly LightEffect[] };
  /** Read off a new board; absent when no such read exists, and then the keymap cannot be reset. */
  factoryKeymap?: FactoryKeymap;
  /** The display: size in pixels and picture slots (RGB565). */
  screen?: { width: number; height: number; slots: number };
}

/** The vendor's "K" light table: what the NJ98-CP family's firmware renders, in the vendor's order. */
const LIGHT_K: readonly LightEffect[] = [
  { mode: 1, name: 'Static', speed: false, color: true },
  { mode: 2, name: 'Breathing', speed: true, color: true },
  { mode: 3, name: 'Spectrum', speed: true, color: false },
  { mode: 4, name: 'Wave', speed: true, color: true, options: ['Right', 'Left', 'Down', 'Up'] },
  { mode: 5, name: 'Ripple', speed: true, color: true },
  { mode: 6, name: 'Star dots', speed: true, color: true },
  { mode: 7, name: 'Flow', speed: true, color: true, options: ['Zigzag', 'Spiral'] },
  { mode: 8, name: 'Key shadow', speed: true, color: true },
  { mode: 9, name: 'Layers', speed: true, color: true },
  { mode: 10, name: 'Sine', speed: true, color: true },
  { mode: 11, name: 'Spring', speed: true, color: true, options: ['Outward', 'Inward'] },
  { mode: 12, name: 'Neon', speed: true, color: true, options: ['Right', 'Left'] },
  { mode: 14, name: 'Radiant', speed: true, color: true },
  { mode: 15, name: 'Loop', speed: true, color: true, options: ['Counterclockwise', 'Clockwise'] },
  { mode: 16, name: 'Colour grid', speed: true, color: true },
  { mode: 17, name: 'Snowfall', speed: true, color: true },
  { mode: 18, name: 'Meteor', speed: true, color: true },
  { mode: 19, name: 'Silent snow', speed: true, color: true },
];

const nj98cp = (deviceId: number, name: string, factoryKeymap?: FactoryKeymap): RoyuanModel => ({
  deviceId,
  definition: { ...loadDefinition(nj98cpV4 as unknown as ViaDefinition, 'bundled'), name },
  profiles: 3,
  actuation: { min: 0.1, max: 3.3 },
  // Bottomed-out keys read 3.5-3.7 mm on the stream (device 3793, firmware 4.11).
  fullTravel: 3.7,
  reportRates: REPORT_RATES,
  scanRateHz: 8000,
  encoders: [{ ccw: 114, cw: 115 }],
  // The NJ98-CP family reads flag 8 as rainbow and 7 as the colour in the packet; speed 0 is the fastest on the wire.
  light: { fixed: 7, rainbow: 8, speedMax: 4, brightnessMax: 4, effects: LIGHT_K },
  factoryKeymap,
  screen: { width: 160, height: 80, slots: 5 },
});

export const ROYUAN_BOARDS: readonly RoyuanModel[] = [
  nj98cp(3496, 'Keydous NJ98-CP V4'),
  nj98cp(3793, 'Keydous NJ98-CP V4S', NJ98CP_V4S_FACTORY),
];

export const findRoyuanBoard = (deviceId: number): RoyuanModel | undefined => ROYUAN_BOARDS.find((b) => b.deviceId === deviceId);
