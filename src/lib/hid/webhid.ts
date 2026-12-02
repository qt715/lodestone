import { RAW_HID_USAGE, RAW_HID_USAGE_PAGE, type HidBackend, type HidDeviceInfo } from './backend';
import { QueuedTransport, REPORT_SIZE } from './transport';

const FILTERS: HIDDeviceFilter[] = [{ usagePage: RAW_HID_USAGE_PAGE, usage: RAW_HID_USAGE }];

const isRawHid = (d: HIDDevice): boolean => d.collections.some((c) => c.usagePage === RAW_HID_USAGE_PAGE && c.usage === RAW_HID_USAGE);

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

/** WebHID hands out object identities, not paths; ids map back to them for this page's lifetime. */
class WebHidBackend implements HidBackend {
  readonly kind = 'webhid';
  readonly needsPermissionPrompt = true;
  readonly supported = typeof navigator !== 'undefined' && 'hid' in navigator;
  private readonly ids = new WeakMap<HIDDevice, string>();
  private readonly devices = new Map<string, HIDDevice>();
  private nextId = 1;

  private info(device: HIDDevice): HidDeviceInfo {
    let id = this.ids.get(device);
    if (!id) {
      id = `webhid-${this.nextId++}`;
      this.ids.set(device, id);
      this.devices.set(id, device);
    }
    return { id, vendorId: device.vendorId, productId: device.productId, productName: device.productName };
  }

  async list(): Promise<HidDeviceInfo[]> {
    if (!this.supported) return [];
    return (await navigator.hid.getDevices()).filter(isRawHid).map((d) => this.info(d));
  }

  async request(): Promise<HidDeviceInfo | null> {
    const [device] = await navigator.hid.requestDevice({ filters: FILTERS }).catch(() => []);
    return device ? this.info(device) : null;
  }

  async open(info: HidDeviceInfo) {
    const device = this.devices.get(info.id);
    if (!device) throw new Error(`${info.productName} is no longer available`);
    if (!device.opened) await device.open();
    return new WebHidTransport(device);
  }

  onConnect(listener: (device: HidDeviceInfo) => void): void {
    navigator.hid.addEventListener('connect', (e) => isRawHid(e.device) && listener(this.info(e.device)));
  }

  onDisconnect(listener: (device: HidDeviceInfo) => void): void {
    navigator.hid.addEventListener('disconnect', (e) => isRawHid(e.device) && listener(this.info(e.device)));
  }
}

export const webHidBackend: HidBackend = new WebHidBackend();
