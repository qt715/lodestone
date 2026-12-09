import type { FeatureTransport } from './feature';
import type { Transport } from './transport';

/** The raw HID interface VIA-compatible firmware exposes for configuration. */
export const RAW_HID_USAGE_PAGE = 0xff60;
export const RAW_HID_USAGE = 0x61;

/** RongYuan boards: settings on vendor page 0xFFFF usage 2 (64-byte feature reports), live travel on usage 1. */
export const ROYUAN_USAGE_PAGE = 0xffff;
export const ROYUAN_SETTINGS_USAGE = 0x02;
export const ROYUAN_STREAM_USAGE = 0x01;
/**
 * The vendor page is shared by unrelated devices, so only known RongYuan vendor IDs are opened. Matching the
 * board itself happens after the identify command, against the board registry (protocol/royuan-boards.ts).
 */
export const ROYUAN_VENDOR_IDS: readonly number[] = [0x3151];

/** How a keyboard is configured: VIA raw HID (32-byte reports) or RongYuan feature reports. */
export type HidProtocol = 'via' | 'royuan';

/** A keyboard's configuration interface, as seen before opening it. */
export interface HidDeviceInfo {
  /** Backend-specific stable id for this session (WebHID object identity / hidraw path). */
  readonly id: string;
  readonly vendorId: number;
  readonly productId: number;
  readonly productName: string;
  readonly protocol: HidProtocol;
}

/**
 * Where keyboards come from: WebHID in browsers, native hidapi in the desktop shell.
 * Only configuration interfaces are listed: VIA raw HID (usage page 0xFF60, usage 0x61) and the RongYuan
 * settings collection (0xFFFF usage 2 on a known vendor ID).
 */
export interface HidBackend {
  readonly kind: 'webhid' | 'native';
  readonly supported: boolean;
  /**
   * Whether picking a device goes through a browser permission prompt (WebHID). The native backend
   * lists every attached keyboard instead, so the UI shows its own picker.
   */
  readonly needsPermissionPrompt: boolean;
  /** Devices that can be opened without asking the user. */
  list(): Promise<HidDeviceInfo[]>;
  /** WebHID only: browser chooser; resolves null when cancelled. */
  request(): Promise<HidDeviceInfo | null>;
  /** A VIA keyboard (`protocol: 'via'`). */
  open(device: HidDeviceInfo): Promise<Transport>;
  /** A RongYuan board (`protocol: 'royuan'`). */
  openFeature(device: HidDeviceInfo): Promise<FeatureTransport>;
  onConnect(listener: (device: HidDeviceInfo) => void): void;
  onDisconnect(listener: (device: HidDeviceInfo) => void): void;
}
