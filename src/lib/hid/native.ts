import type { invoke as tauriInvoke } from '@tauri-apps/api/core';
import type { HidBackend, HidDeviceInfo } from './backend';
import { featurePayload, type FeatureTransport, type InputListener } from './feature';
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

class NativeFeatureTransport implements FeatureTransport {
  readonly label: string;
  private readonly listeners = new Set<InputListener>();
  private closed = false;

  constructor(
    private readonly device: HidDeviceInfo,
    private readonly invoke: Invoke,
    private readonly unregister: () => boolean,
  ) {
    this.label = device.productName;
  }

  /** hidapi keeps the report ID in front of numbered input reports. */
  receive(bytes: number[]): void {
    if (bytes.length < 2) return;
    const data = Uint8Array.from(bytes.slice(1));
    for (const listener of this.listeners) listener(bytes[0], data);
  }

  sendFeature(report: Uint8Array): Promise<void> {
    return this.invoke('hid_send_feature', { id: this.device.id, bytes: Array.from(report) });
  }

  async receiveFeature(): Promise<Uint8Array> {
    return featurePayload(Uint8Array.from(await this.invoke<number[]>('hid_get_feature', { id: this.device.id })));
  }

  async listen(listener: InputListener): Promise<() => void> {
    await this.invoke('hid_listen', { id: this.device.id });
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  async close(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    this.listeners.clear();
    if (this.unregister()) await this.invoke('hid_close', { id: this.device.id });
  }
}

class NativeHidBackend implements HidBackend {
  readonly kind = 'native';
  readonly supported = true;
  readonly needsPermissionPrompt = false;
  private readonly transports = new Map<string, NativeTransport | NativeFeatureTransport>();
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
      listen<Report>('hid://report', ({ payload }) => {
        const transport = this.transports.get(payload.id);
        if (transport instanceof NativeTransport) transport.receive(payload.bytes);
      }),
      listen<Report>('hid://input', ({ payload }) => {
        const transport = this.transports.get(payload.id);
        if (transport instanceof NativeFeatureTransport) transport.receive(payload.bytes);
      }),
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

  async openFeature(device: HidDeviceInfo): Promise<NativeFeatureTransport> {
    const invoke = await this.ready();
    await invoke('hid_open', { id: device.id });
    const transport = new NativeFeatureTransport(device, invoke, () => this.transports.delete(device.id));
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
