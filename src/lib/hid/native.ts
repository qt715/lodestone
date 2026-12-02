import type { invoke as tauriInvoke } from '@tauri-apps/api/core';
import type { HidBackend, HidDeviceInfo } from './backend';
import { QueuedTransport } from './transport';

type Invoke = typeof tauriInvoke;
interface Report {
  id: string;
  bytes: number[];
}

class NativeTransport extends QueuedTransport {
  readonly label: string;

  constructor(
    private readonly device: HidDeviceInfo,
    private readonly invoke: Invoke,
    private readonly unregister: () => boolean,
  ) {
    super();
    this.label = device.productName;
  }

  receive(bytes: number[]): void {
    this.deliver(Uint8Array.from(bytes));
  }

  protected write(report: Uint8Array): Promise<void> {
    return this.invoke('hid_write', { id: this.device.id, bytes: Array.from(report) });
  }

  protected async shutdown(): Promise<void> {
    if (this.unregister()) await this.invoke('hid_close', { id: this.device.id });
  }
}

class NativeHidBackend implements HidBackend {
  readonly kind = 'native';
  readonly supported = true;
  readonly needsPermissionPrompt = false;
  private readonly transports = new Map<string, NativeTransport>();
  private readonly connectListeners = new Set<(device: HidDeviceInfo) => void>();
  private readonly disconnectListeners = new Set<(device: HidDeviceInfo) => void>();
  private bridge?: Promise<Invoke>;

  private ready(): Promise<Invoke> {
    if (!this.bridge) {
      this.bridge = this.start();
      void this.bridge.catch((error: unknown) => console.error('Could not start desktop HID:', error));
    }
    return this.bridge;
  }

  private async start(): Promise<Invoke> {
    const [{ invoke }, { listen }] = await Promise.all([import('@tauri-apps/api/core'), import('@tauri-apps/api/event')]);
    await Promise.all([
      listen<Report>('hid://report', ({ payload }) => this.transports.get(payload.id)?.receive(payload.bytes)),
      listen<HidDeviceInfo>('hid://connected', ({ payload }) => {
        for (const listener of this.connectListeners) listener(payload);
      }),
      listen<HidDeviceInfo>('hid://disconnected', ({ payload }) => {
        const transport = this.transports.get(payload.id);
        this.transports.delete(payload.id);
        void transport?.close();
        for (const listener of this.disconnectListeners) listener(payload);
      }),
    ]);
    return invoke;
  }

  async list(): Promise<HidDeviceInfo[]> {
    const invoke = await this.ready();
    return invoke('hid_list');
  }

  async request(): Promise<null> {
    return null;
  }

  async open(device: HidDeviceInfo): Promise<NativeTransport> {
    const invoke = await this.ready();
    await invoke('hid_open', { id: device.id });
    const transport = new NativeTransport(device, invoke, () => this.transports.delete(device.id));
    this.transports.set(device.id, transport);
    return transport;
  }

  onConnect(listener: (device: HidDeviceInfo) => void): void {
    this.connectListeners.add(listener);
    void this.ready();
  }

  onDisconnect(listener: (device: HidDeviceInfo) => void): void {
    this.disconnectListeners.add(listener);
    void this.ready();
  }
}

export const nativeHidBackend: HidBackend = new NativeHidBackend();
