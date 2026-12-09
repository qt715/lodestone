import {
  RAW_HID_USAGE,
  RAW_HID_USAGE_PAGE,
  ROYUAN_SETTINGS_USAGE,
  ROYUAN_STREAM_USAGE,
  ROYUAN_USAGE_PAGE,
  ROYUAN_VENDOR_IDS,
  type HidBackend,
  type HidDeviceInfo,
  type HidProtocol,
} from './backend';
import { featurePayload, FEATURE_REPORT_SIZE, type FeatureTransport, type InputListener } from './feature';
import { QueuedTransport, REPORT_SIZE } from './transport';

/**
 * The RongYuan stream collection sits on another USB interface than the settings one. Asking for both lets
 * the chooser grant the whole board, so live travel works without a second prompt.
 */
const FILTERS: HIDDeviceFilter[] = [
  { usagePage: RAW_HID_USAGE_PAGE, usage: RAW_HID_USAGE },
  ...ROYUAN_VENDOR_IDS.flatMap((vendorId) => [
    { vendorId, usagePage: ROYUAN_USAGE_PAGE, usage: ROYUAN_SETTINGS_USAGE },
    { vendorId, usagePage: ROYUAN_USAGE_PAGE, usage: ROYUAN_STREAM_USAGE },
  ]),
];

const isRawHid = (d: HIDDevice): boolean => d.collections.some((c) => c.usagePage === RAW_HID_USAGE_PAGE && c.usage === RAW_HID_USAGE);

const reportBits = (report: HIDReportInfo): number =>
  (report.items ?? []).reduce((bits, item) => bits + (item.reportSize ?? 0) * (item.reportCount ?? 0), 0);

/** The 64-byte, unnumbered feature report the RongYuan settings protocol runs on. */
const hasSettingsReport = (c: HIDCollectionInfo): boolean =>
  (c.featureReports ?? []).some((r) => r.reportId === 0 && reportBits(r) === FEATURE_REPORT_SIZE * 8) ||
  (c.children ?? []).some(hasSettingsReport);

const isRoyuanSettings = (d: HIDDevice): boolean =>
  ROYUAN_VENDOR_IDS.includes(d.vendorId) &&
  d.collections.some((c) => c.usagePage === ROYUAN_USAGE_PAGE && c.usage === ROYUAN_SETTINGS_USAGE && hasSettingsReport(c));

const carriesStream = (c: HIDCollectionInfo): boolean =>
  (c.usagePage === ROYUAN_USAGE_PAGE && (c.inputReports ?? []).length > 0) || (c.children ?? []).some(carriesStream);

class WebHidTransport extends QueuedTransport {
  readonly label: string;
  private readonly onReport = (event: HIDInputReportEvent) => {
    this.deliver(new Uint8Array(event.data.buffer, event.data.byteOffset, Math.min(event.data.byteLength, REPORT_SIZE)).slice());
  };

  constructor(private readonly device: HIDDevice) {
    super();
    this.label = device.productName;
    device.addEventListener('inputreport', this.onReport);
  }

  protected write(report: Uint8Array): Promise<void> {
    return this.device.sendReport(0, report as Uint8Array<ArrayBuffer>);
  }

  protected async shutdown(): Promise<void> {
    this.device.removeEventListener('inputreport', this.onReport);
    if (this.device.opened) await this.device.close();
  }
}

class WebHidFeatureTransport implements FeatureTransport {
  readonly label: string;
  private streams: HIDDevice[] = [];
  private readonly listeners = new Set<InputListener>();
  private readonly onReport = (event: HIDInputReportEvent) => {
    const data = new Uint8Array(event.data.buffer, event.data.byteOffset, event.data.byteLength).slice();
    for (const listener of this.listeners) listener(event.reportId, data);
  };

  constructor(private readonly device: HIDDevice) {
    this.label = device.productName;
  }

  sendFeature(report: Uint8Array): Promise<void> {
    return this.device.sendFeatureReport(0, report as Uint8Array<ArrayBuffer>);
  }

  async receiveFeature(): Promise<Uint8Array> {
    const view = await this.device.receiveFeatureReport(0);
    return featurePayload(new Uint8Array(view.buffer, view.byteOffset, view.byteLength));
  }

  async listen(listener: InputListener): Promise<() => void> {
    if (this.streams.length === 0) {
      // The settings interface carries no input reports; the stream comes from the board's other vendor interface.
      const siblings = (await navigator.hid.getDevices()).filter(
        (d) =>
          d !== this.device &&
          d.vendorId === this.device.vendorId &&
          d.productId === this.device.productId &&
          d.collections.some(carriesStream),
      );
      for (const d of siblings) {
        if (!d.opened) await d.open();
        d.addEventListener('inputreport', this.onReport);
      }
      if (siblings.length === 0)
        throw new Error('the browser was not given the keyboard’s travel reports; connect it again from the chooser');
      this.streams = siblings;
    }
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  async close(): Promise<void> {
    this.listeners.clear();
    for (const d of this.streams) {
      d.removeEventListener('inputreport', this.onReport);
      if (d.opened) await d.close().catch(() => undefined);
    }
    this.streams = [];
    if (this.device.opened) await this.device.close();
  }
}

/** WebHID hands out object identities, not paths; ids map back to them for this page's lifetime. */
class WebHidBackend implements HidBackend {
  readonly kind = 'webhid';
  readonly needsPermissionPrompt = true;
  readonly supported = typeof navigator !== 'undefined' && 'hid' in navigator;
  private readonly ids = new WeakMap<HIDDevice, string>();
  private readonly devices = new Map<string, HIDDevice>();
  private nextId = 1;

  private info(device: HIDDevice, protocol: HidProtocol): HidDeviceInfo {
    let id = this.ids.get(device);
    if (!id) {
      id = `webhid-${this.nextId++}`;
      this.ids.set(device, id);
      this.devices.set(id, device);
    }
    return { id, vendorId: device.vendorId, productId: device.productId, productName: device.productName, protocol };
  }

  private listed(device: HIDDevice): HidDeviceInfo | undefined {
    const protocol: HidProtocol | undefined = isRawHid(device) ? 'via' : isRoyuanSettings(device) ? 'royuan' : undefined;
    return protocol && this.info(device, protocol);
  }

  async list(): Promise<HidDeviceInfo[]> {
    if (!this.supported) return [];
    return (await navigator.hid.getDevices()).flatMap((d) => this.listed(d) ?? []);
  }

  async request(): Promise<HidDeviceInfo | null> {
    // A RongYuan board comes back as several HIDDevices, one per interface; the settings one is the keyboard.
    const picked = await navigator.hid.requestDevice({ filters: FILTERS }).catch(() => []);
    for (const device of picked) {
      const info = this.listed(device);
      if (info) return info;
    }
    return null;
  }

  private device(info: HidDeviceInfo): HIDDevice {
    const device = this.devices.get(info.id);
    if (!device) throw new Error(`${info.productName} is no longer available`);
    return device;
  }

  async open(info: HidDeviceInfo) {
    const device = this.device(info);
    if (!device.opened) await device.open();
    return new WebHidTransport(device);
  }

  async openFeature(info: HidDeviceInfo): Promise<FeatureTransport> {
    const device = this.device(info);
    if (!device.opened) await device.open();
    return new WebHidFeatureTransport(device);
  }

  onConnect(listener: (device: HidDeviceInfo) => void): void {
    navigator.hid.addEventListener('connect', (e) => {
      const info = this.listed(e.device);
      if (info) listener(info);
    });
  }

  onDisconnect(listener: (device: HidDeviceInfo) => void): void {
    navigator.hid.addEventListener('disconnect', (e) => {
      const info = this.listed(e.device);
      if (info) listener(info);
    });
  }
}

export const webHidBackend: HidBackend = new WebHidBackend();
