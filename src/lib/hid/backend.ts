import type { Transport } from './transport';

/** The raw HID interface VIA-compatible firmware exposes for configuration. */
export const RAW_HID_USAGE_PAGE = 0xff60;
export const RAW_HID_USAGE = 0x61;

/** A keyboard's configuration interface, as seen before opening it. */
export interface HidDeviceInfo {
  /** Backend-specific stable id for this session (WebHID object identity / hidraw path). */
  readonly id: string;
  readonly vendorId: number;
  readonly productId: number;
  readonly productName: string;
}

/**
 * Where keyboards come from: WebHID in browsers, native hidapi in the desktop shell.
 * Only raw HID configuration interfaces (usage page 0xFF60, usage 0x61) are listed.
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
  open(device: HidDeviceInfo): Promise<Transport>;
  onConnect(listener: (device: HidDeviceInfo) => void): void;
  onDisconnect(listener: (device: HidDeviceInfo) => void): void;
}
