import { DEMO_DEFINITION, findDefinition, type KeyboardDefinition } from '../device/layout';
import { backend } from '../hid';
import type { HidDeviceInfo } from '../hid/backend';
import { ID_UNHANDLED, type Transport } from '../hid/transport';
import { createMockKeyboard, type MockKeyboard } from '../mock';
import { AMC_EXT_BOOTLOADER_JUMP, AMC_EXT_CONTINUOUS_RAPID_TRIGGER, AnalogApi, CalibrationState } from '../protocol/analog';
import { FEATURE, getIdentity, type KeychronIdentity } from '../protocol/keychron';
import { definitions } from './definitions.svelte';
import { toasts } from './toast.svelte';

export type ConnectionStatus = 'disconnected' | 'connecting' | 'connected';

const label = (d: HidDeviceInfo) =>
  `${d.productName || 'Keyboard'} (${d.vendorId.toString(16).padStart(4, '0')}:${d.productId.toString(16).padStart(4, '0')})`;

/** The connected keyboard. Panels read `transport`/`definition` and the per-domain APIs from here. */
class KeyboardState {
  status = $state<ConnectionStatus>('disconnected');
  transport = $state.raw<Transport | null>(null);
  definition = $state.raw<KeyboardDefinition | null>(null);
  /** Keychron command set (0xA0-0xA9); null on plain VIA keyboards. */
  identity = $state.raw<KeychronIdentity | null>(null);
  viaProtocol = $state(0);
  analog = $state.raw<AnalogApi | null>(null);
  analogVersion = $state(0);
  analogExtensions = $state(0);
  /** Set when the demo keyboard is connected; panels may use it to simulate key travel. */
  mock = $state.raw<MockKeyboard | null>(null);
  /** A VIA keyboard the app has no layout for yet; the connect screen asks for its definition. */
  needsDefinition = $state.raw<HidDeviceInfo | null>(null);
  /** Keyboards the native backend can see, for its own picker (WebHID uses the browser chooser). */
  available = $state.raw<HidDeviceInfo[]>([]);
  /**
   * True from the moment a manual calibration pass is requested until the firmware leaves it.
   * While set, the keyboard cannot type, so disconnecting or closing the page ends the pass first.
   */
  calibrating = $state(false);
  /** Bumped on every (re)connect so panels can reload their data. */
  generation = $state(0);
  private device: HidDeviceInfo | null = null;

  readonly backend = backend;
  readonly supported = backend.supported;

  get connected(): boolean {
    return this.status === 'connected';
  }

  get keychron(): boolean {
    return this.identity !== null;
  }

  get continuousRapidTrigger(): boolean {
    return (this.analogExtensions & AMC_EXT_CONTINUOUS_RAPID_TRIGGER) !== 0;
  }

  get bootloaderJump(): boolean {
    return (this.analogExtensions & AMC_EXT_BOOTLOADER_JUMP) !== 0;
  }

  hasFeature(bit: number): boolean {
    return ((this.identity?.features ?? 0) & bit) !== 0;
  }

  /** Called once at startup: reconnects to a known keyboard without asking. */
  async init(): Promise<void> {
    if (!this.supported) return;
    // Best effort: the page may be gone before the report is delivered, nothing else can run here.
    window.addEventListener('pagehide', () => {
      if (this.calibrating) void this.analog?.calibrate(CalibrationState.SaveAndExit).catch(() => undefined);
    });
    backend.onDisconnect((d) => {
      if (d.id === this.device?.id) void this.detach('Keyboard disconnected');
      void this.refreshAvailable();
    });
    backend.onConnect((d) => {
      void this.refreshAvailable();
      if (this.status === 'disconnected') void this.open(d, true);
    });
    await this.refreshAvailable();
    for (const device of this.available) if (await this.open(device, true)) return;
  }

  async refreshAvailable(): Promise<void> {
    this.available = await backend.list();
  }

  /** WebHID: browser chooser. Native: open the given device from `available`. */
  async connect(device?: HidDeviceInfo): Promise<void> {
    const target = device ?? (await backend.request());
    if (target) await this.open(target, false);
  }

  async connectDemo(definition: KeyboardDefinition = DEMO_DEFINITION, kind: 'keychron' | 'via' = 'keychron'): Promise<void> {
    await this.detach();
    const kb = createMockKeyboard(definition, kind);
    this.mock = kb;
    await this.attach(kb, definition);
  }

  async disconnect(): Promise<void> {
    await this.detach();
  }

  /** Retry the keyboard that was waiting for a definition, after the user imported one. */
  async retryPending(): Promise<void> {
    const device = this.needsDefinition;
    if (device) await this.open(device, false);
  }

  private async open(device: HidDeviceInfo, quiet: boolean): Promise<boolean> {
    const definition = findDefinition(device.vendorId, device.productId, definitions.imported);
    if (!definition) {
      // Startup/hotplug stays quiet for devices that merely share the raw HID usage (e.g. mice).
      if (!quiet) this.needsDefinition = device;
      return false;
    }
    await this.detach();
    this.needsDefinition = null;
    try {
      this.status = 'connecting';
      const transport = await backend.open(device);
      this.device = device;
      await this.attach(transport, definition);
      return true;
    } catch (error) {
      this.status = 'disconnected';
      this.device = null;
      if (!quiet) toasts.push(`Could not open ${label(device)}: ${error instanceof Error ? error.message : error}`, 'error');
      return false;
    }
  }

  private async attach(transport: Transport, definition: KeyboardDefinition): Promise<void> {
    this.status = 'connecting';
    try {
      const via = await transport.request([0x01]);
      if (via[0] === ID_UNHANDLED) throw new Error('the firmware does not speak the VIA protocol');
      const identity = await getIdentity(transport);
      let analog: AnalogApi | null = null;
      if (identity && identity.features & FEATURE.ANALOG_MATRIX) {
        analog = new AnalogApi(transport, definition.rows, definition.cols);
        const v = await analog.getVersion();
        this.analogVersion = v.version;
        this.analogExtensions = v.extensions;
      }
      this.transport = transport;
      this.definition = definition;
      this.identity = identity;
      this.viaProtocol = (via[1] << 8) | via[2];
      this.analog = analog;
      this.status = 'connected';
      this.generation++;
    } catch (error) {
      await transport.close();
      this.status = 'disconnected';
      throw error;
    }
  }

  private async detach(reason?: string): Promise<void> {
    const transport = this.transport;
    // Close only after ending a calibration pass; a closed transport can no longer send it.
    if (this.calibrating && this.analog) await this.analog.calibrate(CalibrationState.SaveAndExit).catch(() => undefined);
    this.calibrating = false;
    this.transport = null;
    this.analog = null;
    this.mock = null;
    this.identity = null;
    this.device = null;
    this.analogExtensions = 0;
    this.status = 'disconnected';
    if (transport) {
      await transport.close().catch(() => undefined);
      if (reason) toasts.push(reason);
    }
  }
}

export const keyboard = new KeyboardState();
