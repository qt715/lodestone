/**
 * Keychron identity commands (0xA0-0xA3), from keyboards/keychron/common/keychron_raw_hid.c.
 * The 0xA7 misc group (NKRO, report rate, sleep, ...) lives in ./misc.ts.
 */
import type { Transport } from '../hid/transport';

export const KC = {
  GET_PROTOCOL_VERSION: 0xa0,
  GET_FIRMWARE_VERSION: 0xa1,
  GET_SUPPORT_FEATURE: 0xa2,
  GET_DEFAULT_LAYER: 0xa3,
  MISC_CMD_GROUP: 0xa7,
  KEYCHRON_RGB: 0xa8,
  ANALOG_MATRIX: 0xa9,
  /** Lodestone firmware patches only (firmware/keychron), gated by AMC_EXT_BOOTLOADER_JUMP. */
  BOOTLOADER_JUMP: 0xac,
  /** NJ98-CP V4S Rust firmware: zero-flash-wear RAM RGB frame stream (9 LEDs/packet). */
  LIVE_RGB_STREAM: 0xad,
} as const;

export const FEATURE = {
  DEFAULT_LAYER: 1 << 0,
  BLUETOOTH: 1 << 1,
  P24G: 1 << 2,
  ANALOG_MATRIX: 1 << 3,
  STATE_NOTIFY: 1 << 4,
  DYNAMIC_DEBOUNCE: 1 << 5,
  SNAP_CLICK: 1 << 6,
  KEYCHRON_RGB: 1 << 7,
  QUICK_START: 1 << 8,
  NKRO: 1 << 9,
} as const;

export interface KeychronIdentity {
  protocolVersion: number;
  /** e.g. "v1.2.1 2026-11-30-15:59:59" */
  firmware: string;
  /** FEATURE bits */
  features: number;
}

/** Null for keyboards without Keychron's command set (plain VIA firmware answers 0xFF). */
export async function getIdentity(t: Transport): Promise<KeychronIdentity | null> {
  const proto = await t.request([KC.GET_PROTOCOL_VERSION]);
  if (proto[0] !== KC.GET_PROTOCOL_VERSION) return null;
  const fw = await t.request([KC.GET_FIRMWARE_VERSION]);
  const feat = await t.request([KC.GET_SUPPORT_FEATURE]);
  const end = fw.indexOf(0, 1);
  return {
    protocolVersion: proto[1],
    firmware: new TextDecoder().decode(fw.subarray(1, end < 0 ? undefined : end)),
    features: feat[2] | (feat[3] << 8),
  };
}

export interface ActiveLayers {
  defaultLayer: number;
  highestLayer: number;
}

export async function getActiveLayers(t: Transport): Promise<ActiveLayers> {
  const r = await t.request([KC.GET_DEFAULT_LAYER]);
  return { defaultLayer: r[1], highestLayer: r[2] };
}

/**
 * Reboot into the STM32 ROM bootloader for flashing. Unlike holding Esc while plugging in (bootmagic),
 * this keeps the keymap and HE profiles. The keyboard drops off USB right after acknowledging.
 */
export async function enterBootloader(t: Transport): Promise<void> {
  await t.request([KC.BOOTLOADER_JUMP, ...new TextEncoder().encode('BOOT')], { timeoutMs: 500 });
}
