import { NJ98CP_V4S_FACTORY } from '../device/royuan';
import type { FeatureTransport, InputListener } from '../hid/feature';
import { FEATURE_REPORT_SIZE } from '../hid/feature';
import {
  isWideColumn,
  MACRO_BYTES,
  MACRO_SLOTS,
  OP,
  packet,
  slotOf,
  SLOTS,
  SUB_LAYERS,
  SWITCH,
  TRAVEL_REPORT_ID,
} from '../protocol/royuan';

const PROFILES = 3;
/** Factory switch settings of the NJ98-CP V4S, in 0.01 mm counts. */
const DEFAULT_COLUMNS: Readonly<Record<number, number>> = {
  [SWITCH.ACTUATION]: 200,
  [SWITCH.RELEASE]: 280,
  [SWITCH.SNAP_PARTNER]: 255,
  [SWITCH.SWITCH_TYPE]: 38,
};
/** The two demo macros a NJ98-CP V4S ships with ("abc " and "123 ", five times each), as read off the board. */
const FACTORY_MACROS = ['0500049e041e059e051e069e061e2c9e2c1e', '05001e811e011f811f01208120012c812c01'];

interface Profile {
  /** Keymap sub-layers 0-3; sub-layer 0 is the keymap. */
  base: Uint8Array[];
  fn: Uint8Array;
  columns: Map<number, Uint16Array>;
  /** Dynamic keystroke action bytes, one array per sub-layer. */
  dks: Uint8Array[];
}

/** A picture the display accepted, as received. */
export interface MockPicture {
  width: number;
  height: number;
  pixels: Uint8Array;
}

/**
 * In-browser stand-in for a Keydous NJ98-CP V4S (device 3793, firmware 4.11): the same commands and replies as
 * the board, state in memory. Like the firmware, a command it does not know leaves the previous reply in place.
 */
export class MockRoyuan implements FeatureTransport {
  readonly label = 'Demo keyboard (simulated)';
  readonly sent: Uint8Array[] = [];
  private reply = new Uint8Array(FEATURE_REPORT_SIZE);
  private profile = 0;
  private readonly profiles: Profile[];
  private light = [4, 2, 2, 8, 0xb4, 0xb4, 0xb4];
  private sleep = [0x58, 0x02, 0x58, 0x02, 0xf8, 0x43, 0xf8, 0x43];
  private reportRateCode = 0;
  private debounce = 0;
  private options = [0, 0, 0, 0, 0, 0, 0, 0];
  private calMaxActive = false;
  private calProgress = new Uint16Array(SLOTS);
  private calTimer: ReturnType<typeof setInterval> | undefined;
  private streaming = false;
  private readonly listeners = new Set<InputListener>();
  private timer: ReturnType<typeof setInterval> | undefined;
  readonly macros: Uint8Array[];
  readonly pictures = new Map<number, MockPicture>();
  private upload: (MockPicture & { slot: number }) | undefined;

  constructor() {
    this.profiles = Array.from({ length: PROFILES }, () => ({
      base: [NJ98CP_V4S_FACTORY.base.slice(), ...Array.from({ length: SUB_LAYERS - 1 }, () => new Uint8Array(SLOTS * 4))],
      fn: NJ98CP_V4S_FACTORY.fn.slice(),
      columns: new Map(),
      // Slots past the matrix read as 0xFF, as on the board.
      dks: Array.from({ length: SUB_LAYERS }, () => Uint8Array.from({ length: SLOTS }, (_, slot) => (slot >= 126 ? 0xff : 0))),
    }));
    this.macros = Array.from({ length: MACRO_SLOTS }, (_, slot) => {
      const blob = new Uint8Array(MACRO_BYTES);
      const hex = FACTORY_MACROS[slot];
      if (hex) blob.set(Uint8Array.from(hex.match(/../g)!, (b) => parseInt(b, 16)));
      return blob;
    });
  }

  /** One column of the active profile, created with the factory value on first use. */
  column(column: number, profile = this.profile): Uint16Array {
    const columns = this.profiles[profile].columns;
    let values = columns.get(column);
    if (!values) {
      values = new Uint16Array(SLOTS).fill(DEFAULT_COLUMNS[column] ?? 0);
      columns.set(column, values);
    }
    return values;
  }

  layer(layer: 'base' | 'fn', profile = this.profile, sublayer = 0): Uint8Array {
    return layer === 'base' ? this.profiles[profile].base[sublayer] : this.profiles[profile].fn;
  }

  dksActions(profile = this.profile): Uint8Array[] {
    return this.profiles[profile].dks;
  }

  async sendFeature(report: Uint8Array): Promise<void> {
    const r = Uint8Array.from(report);
    this.sent.push(r);
    const reply = this.handle(r);
    if (reply) this.reply = Uint8Array.from(reply);
  }

  async receiveFeature(): Promise<Uint8Array> {
    return this.reply.slice();
  }

  async listen(listener: InputListener): Promise<() => void> {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  async close(): Promise<void> {
    this.listeners.clear();
    clearInterval(this.timer);
    clearInterval(this.calTimer);
  }

  private page(bytes: Uint8Array, page: number): Uint8Array {
    const out = new Uint8Array(FEATURE_REPORT_SIZE);
    out.set(bytes.subarray(page * 64, page * 64 + 64));
    return out;
  }

  private u16Bytes(values: Uint16Array): Uint8Array {
    const bytes = new Uint8Array(SLOTS * 2);
    values.forEach((v, slot) => bytes.set([v & 0xff, v >> 8], slot * 2));
    return bytes;
  }

  private columnBytes(column: number): Uint8Array {
    if (column === SWITCH.CALIBRATION_PROGRESS) return this.u16Bytes(this.calProgress);
    if (column === SWITCH.RAW_ADC) {
      const adc = new Uint16Array(SLOTS);
      const base = this.profiles[0].base[0];
      for (let slot = 0; slot < SLOTS; slot++) {
        // Active matrix slots have a non-zero factory keymap entry; return realistic ~2700 ADC resting values.
        if (base[slot * 4] || base[slot * 4 + 1] || base[slot * 4 + 2] || base[slot * 4 + 3]) {
          adc[slot] = 2660 + ((slot * 37) % 140);
        }
      }
      return this.u16Bytes(adc);
    }
    const values = this.column(column);
    if (!isWideColumn(column)) return Uint8Array.from(values);
    return this.u16Bytes(values);
  }

  private setMaxCalibration(on: boolean): void {
    this.calMaxActive = on;
    clearInterval(this.calTimer);
    if (!on) return;
    this.calProgress.fill(0);
    let cursor = 0;
    this.calTimer = setInterval(() => {
      if (!this.calMaxActive) return clearInterval(this.calTimer);
      // Match real firmware: column 254 reports live press travel and clears once keys are released.
      this.calProgress.fill(0);
      if (cursor >= SLOTS) return clearInterval(this.calTimer);
      for (let k = 0; k < 4 && cursor < SLOTS; k++, cursor++) this.calProgress[cursor] = 350;
    }, 150);
  }

  private resetState(): void {
    this.profile = 0;
    this.reportRateCode = 0;
    this.debounce = 0;
    this.options = [0, 0, 0, 0, 0, 0, 0, 0];
    this.light = [4, 2, 2, 8, 0xb4, 0xb4, 0xb4];
    this.sleep = [0x58, 0x02, 0x58, 0x02, 0xf8, 0x43, 0xf8, 0x43];
    for (const p of this.profiles) {
      p.base[0] = NJ98CP_V4S_FACTORY.base.slice();
      for (let s = 1; s < SUB_LAYERS; s++) p.base[s].fill(0);
      p.fn = NJ98CP_V4S_FACTORY.fn.slice();
      p.columns.clear();
    }
  }

  private handle(r: Uint8Array): Uint8Array | undefined {
    switch (r[0]) {
      case OP.RESET:
        this.resetState();
        return r;
      case OP.IDENTIFY:
        return Uint8Array.from({ length: FEATURE_REPORT_SIZE }, (_, i) => [OP.IDENTIFY, 0xd1, 0x0e, 0, 0, 0, 0, 0x11, 0x04][i] ?? 0);
      case OP.REPORT_RATE_GET:
        return Uint8Array.from({ length: FEATURE_REPORT_SIZE }, (_, i) => (i === 0 ? r[0] : i === 2 ? this.reportRateCode : 0));
      case OP.REPORT_RATE_SET:
        this.reportRateCode = r[2];
        return r;
      case OP.PROFILE_GET:
        return Uint8Array.from({ length: FEATURE_REPORT_SIZE }, (_, i) => (i === 0 ? r[0] : i === 1 ? this.profile : 0));
      case OP.PROFILE_SET:
        if (r[1] < PROFILES) this.profile = r[1];
        return r;
      case OP.DEBOUNCE_GET:
        return Uint8Array.from({ length: FEATURE_REPORT_SIZE }, (_, i) => (i === 0 ? r[0] : i === 1 ? this.debounce : 0));
      case OP.DEBOUNCE_SET:
        this.debounce = r[1];
        return r;
      case OP.OPTIONS_GET: {
        const out = packet(OP.OPTIONS_GET, this.options.slice(0, 6));
        out[8] = this.options[6] ?? 0;
        out[9] = this.options[7] ?? 0;
        return out;
      }
      case OP.OPTIONS_SET:
        this.options = [r[1], r[2], r[3], r[4], r[5], r[6], r[8], r[9]];
        return r;
      case OP.KEYMAP_GET:
        return r[2] === 0xff && r[4] < SUB_LAYERS ? this.page(this.layer('base', r[1], r[4]), r[3]) : new Uint8Array(FEATURE_REPORT_SIZE);
      case OP.FN_GET:
        return this.page(this.layer('fn', r[2]), r[4]);
      case OP.KEYMAP_SET:
        if (r[2] !== 0xff && r[6] < SUB_LAYERS && r[2] < SLOTS) this.layer('base', r[1], r[6]).set(r.subarray(8, 12), r[2] * 4);
        return r;
      case OP.FN_SET:
        if (r[3] < SLOTS) this.layer('fn', r[2]).set(r.subarray(8, 12), r[3] * 4);
        return r;
      case OP.SWITCH_GET:
        if (r[1] === SWITCH.DKS_ACTIONS_ALL) return this.page(Uint8Array.from(this.dksActions().flatMap((block) => [...block])), r[3]);
        return this.page(this.columnBytes(r[1]), r[3]);
      case OP.SWITCH_SET: {
        const [column, bulk, index] = [r[1], r[2], r[3]];
        if (column === SWITCH.DKS_ACTIONS) {
          if (!bulk && index < SLOTS) this.dksActions().forEach((block, sublayer) => (block[index] = r[8 + sublayer]));
          return r;
        }
        const values = this.column(column);
        const wide = isWideColumn(column);
        if (!bulk) values[index] = wide ? r[8] | (r[9] << 8) : r[8];
        else {
          const first = (index * 56) / (wide ? 2 : 1);
          for (let i = 0; i < (wide ? 28 : 56) && first + i < SLOTS; i++)
            values[first + i] = wide ? r[8 + i * 2] | (r[9 + i * 2] << 8) : r[8 + i];
        }
        return r;
      }
      case OP.MACRO_GET:
        return r[1] < MACRO_SLOTS ? this.page(this.macros[r[1]], r[2]) : new Uint8Array(FEATURE_REPORT_SIZE);
      case OP.MACRO_SET:
        if (r[1] < MACRO_SLOTS) this.macros[r[1]].set(r.subarray(8, 8 + Math.min(56, MACRO_BYTES - r[2] * 56)), r[2] * 56);
        return r;
      case OP.PICTURE_ANNOUNCE: {
        const length = r[4] | (r[5] << 8);
        this.upload = { slot: r[1], width: r[10], height: r[11], pixels: new Uint8Array(length) };
        const reply = r.slice();
        reply[1] = 1;
        return reply;
      }
      case OP.PICTURE_DATA: {
        const upload = this.upload;
        if (!upload || r[1] !== upload.slot) return;
        const page = r[4] | (r[5] << 8);
        upload.pixels.set(r.subarray(8, 8 + r[6]).subarray(0, Math.max(0, upload.pixels.length - page * 56)), page * 56);
        if (page * 56 + r[6] >= upload.pixels.length) {
          this.pictures.set(upload.slot, { width: upload.width, height: upload.height, pixels: upload.pixels });
          this.upload = undefined;
        }
        return;
      }
      case OP.LIGHT_GET:
        return Uint8Array.from({ length: FEATURE_REPORT_SIZE }, (_, i) => (i === 0 ? r[0] : (this.light[i - 1] ?? 0)));
      case OP.LIGHT_SET:
        this.light = Array.from(r.subarray(1, 8));
        return r;
      case OP.SLEEP_GET: {
        const out = new Uint8Array(FEATURE_REPORT_SIZE);
        out[0] = r[0];
        out.set(this.sleep, 8);
        return out;
      }
      case OP.SLEEP_SET:
        this.sleep = Array.from(r.subarray(8, 16));
        return r;
      case OP.TRAVEL_STREAM:
        this.setStreaming(r[1] !== 0);
        return r;
      case OP.CAL_ZERO:
        return r;
      case OP.CAL_MAX:
        this.setMaxCalibration(r[1] !== 0);
        return r;
      case OP.CLOCK:
        return r;
    }
  }

  /** Report a key's travel (in counts) the way the stream does, when it is on. */
  emitTravel(slot: number, counts: number): void {
    if (!this.streaming) return;
    const data = Uint8Array.from([OP.TRAVEL_STREAM, counts & 0xff, counts >> 8, slot]);
    for (const listener of this.listeners) listener(TRAVEL_REPORT_ID, data);
  }

  /** W, A, S, D and Space press and release on their own while the stream runs, so the demo has something to show. */
  private setStreaming(on: boolean): void {
    this.streaming = on;
    clearInterval(this.timer);
    if (!on) return;
    const keys = [slotOf(2, 2), slotOf(3, 1), slotOf(3, 2), slotOf(3, 3), slotOf(5, 6)];
    const start = performance.now();
    this.timer = setInterval(() => {
      const t = (performance.now() - start) / 1000;
      keys.forEach((slot, i) => {
        const phase = (t * 1.3 + i * 0.37) % 2;
        const depth = phase < 1 ? Math.sin(phase * Math.PI) : 0;
        this.emitTravel(slot, Math.round(depth * depth * 360));
      });
    }, 16);
  }
}
