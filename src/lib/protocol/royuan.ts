/**
 * RongYuan (ROYUAN) "gen2" keyboard protocol: Keydous NJ98-CP V4/V4S and the other RY5088 Hall-effect boards.
 * 64-byte feature reports, report ID 0, both directions, on vendor usage page 0xFFFF usage 2. Live key travel
 * arrives as input report 5 on usage 1 of another interface.
 *
 * Opcodes and packet shapes follow sharkfin's protocol notes (github.com/dniminenn/sharkfin, docs/PROTOCOL.md)
 * and the Keydous v4 driver; every command used here was round-tripped on a NJ98-CP V4S (device 3793,
 * firmware 4.11): identify, profile, report rate, debounce, keyboard options, keymap and Fn layer read/write,
 * keymap sub-layers, lighting, sleep timers, switch columns including the advanced key kinds (dynamic
 * keystroke, mod-tap, toggle, snap tap), raw ADC readback, macros and the travel stream.
 *
 * Keys are addressed by matrix slot, `slot = col * 6 + row` (128 slots). Profiles hold the keymap, the Fn layer
 * and the switch settings; the switch columns are read and written on the active profile only.
 */
import type { FeatureTransport } from '../hid/feature';
import { FEATURE_REPORT_SIZE } from '../hid/feature';
import { hex, HidError } from '../hid/transport';

export const OP = {
  RESET: 0x01,
  REPORT_RATE_SET: 0x03,
  REPORT_RATE_GET: 0x83,
  PROFILE_SET: 0x04,
  PROFILE_GET: 0x84,
  DEBOUNCE_SET: 0x06,
  DEBOUNCE_GET: 0x86,
  LIGHT_SET: 0x07,
  LIGHT_GET: 0x87,
  OPTIONS_SET: 0x09,
  OPTIONS_GET: 0x89,
  KEYMAP_SET: 0x0a,
  KEYMAP_GET: 0x8a,
  FN_SET: 0x10,
  FN_GET: 0x90,
  SLEEP_SET: 0x11,
  SLEEP_GET: 0x91,
  TRAVEL_STREAM: 0x1b,
  CAL_ZERO: 0x1c,
  CAL_MAX: 0x1e,
  CLOCK: 0x28,
  SWITCH_SET: 0x65,
  SWITCH_GET: 0xe5,
  IDENTIFY: 0x8f,
  MACRO_SET: 0x0b,
  MACRO_GET: 0x8b,
  PICTURE_ANNOUNCE: 0xa5,
  PICTURE_DATA: 0x25,
} as const;

export const SLOTS = 128;
export const MATRIX_ROWS = 6;
/** Bytes per keymap entry and per layer (128 slots). */
export const ENTRY_SIZE = 4;
export const LAYER_SIZE = SLOTS * ENTRY_SIZE;
/** Payload bytes in one write page. */
const PAGE_DATA = 56;
/** Input report the travel stream arrives in. */
export const TRAVEL_REPORT_ID = 5;

export const slotOf = (row: number, col: number): number => col * MATRIX_ROWS + row;

// ---- packets ------------------------------------------------------------------------------------

/** Where the checksum goes: Bit7 covers bytes 0-6 into byte 7 (most commands), Bit8 bytes 0-7 into byte 8 (lighting). */
export type Checksum = 'bit7' | 'bit8';

export function packet(op: number, payload: ArrayLike<number> = [], checksum: Checksum = 'bit7'): Uint8Array {
  const b = new Uint8Array(FEATURE_REPORT_SIZE);
  b[0] = op;
  b.set(Array.from(payload), 1);
  const end = checksum === 'bit7' ? 7 : 8;
  let sum = 0;
  for (let i = 0; i < end; i++) sum += b[i];
  b[end] = 0xff - (sum & 0xff);
  return b;
}

// ---- link ---------------------------------------------------------------------------------------

/** Faster writes stall the board's control endpoint until it is replugged. */
const WRITE_GAP_MS = 12;
/** The board needs a moment before the reply to a write can be read; later tries wait longer. */
const SETTLE_MS = 10;
const REPLY_TRIES = 5;
/**
 * Writes that land in flash (keymap, lighting, settings, the switch columns' commit flag) are spaced out: a
 * burst of flash writes wedges the endpoint on these boards. Pages of one bulk upload are spaced too.
 */
const COMMIT_GAP_MS = 400;
/**
 * While the board saves after a commit it answers reads from the block it is rewriting: a switch column read 25-230
 * ms after a commit came back as zeros on a NJ98-CP V4S, and one read right away returned the echo of the write.
 * Nothing else is sent until the save is over.
 */
const COMMIT_SETTLE_MS = 300;
const PAGE_GAP_MS = 40;

function sleep(ms: number): Promise<void> {
  const { promise, resolve } = Promise.withResolvers<void>();
  setTimeout(resolve, ms);
  return promise;
}

/**
 * Serializes exchanges on one board and paces them. A reply is a feature read after the write; commands echo
 * their opcode in byte 0, bulk reads return the raw page. An unsupported command leaves the previous reply in
 * place, so echo replies are checked rather than assumed.
 */
export class RoyuanLink {
  private queue: Promise<unknown> = Promise.resolve();
  private lastWrite = 0;
  private lastCommit = 0;

  constructor(readonly transport: FeatureTransport) {}

  private serial<T>(op: () => Promise<T>): Promise<T> {
    const result = this.queue.then(op, op);
    this.queue = result.catch(() => undefined);
    return result;
  }

  private async write(report: Uint8Array, commit: boolean): Promise<void> {
    const now = performance.now();
    const wait = Math.max(this.lastWrite + WRITE_GAP_MS, this.lastCommit + (commit ? COMMIT_GAP_MS : COMMIT_SETTLE_MS)) - now;
    if (wait > 0) await sleep(wait);
    await this.transport.sendFeature(report);
    this.lastWrite = performance.now();
    if (commit) this.lastCommit = this.lastWrite;
  }

  private async exchange(report: Uint8Array, commit: boolean): Promise<Uint8Array> {
    await this.write(report, commit);
    for (let attempt = 1; attempt <= REPLY_TRIES; attempt++) {
      await sleep(SETTLE_MS * attempt);
      const reply = await this.transport.receiveFeature();
      if (reply[0] === report[0]) return reply;
    }
    throw new HidError(`no reply to command 0x${hex(report[0])}`);
  }

  /** Send a command and wait for the reply that echoes its opcode. */
  request(report: Uint8Array, commit = false): Promise<Uint8Array> {
    return this.serial(() => this.exchange(report, commit));
  }

  /** Bulk reads answer with the raw page, no echo. */
  readPage(report: Uint8Array): Promise<Uint8Array> {
    return this.serial(async () => {
      await this.write(report, false);
      await sleep(SETTLE_MS);
      return this.transport.receiveFeature();
    });
  }

  /** Pages of one upload; only the last one commits. */
  sendPages(reports: readonly Uint8Array[], gapMs = PAGE_GAP_MS): Promise<void> {
    return this.serial(async () => {
      for (const [i, report] of reports.entries()) {
        if (i > 0) await sleep(gapMs);
        await this.write(report, i === reports.length - 1);
      }
    });
  }

  /** Several exchanges no other command may come between, such as a picture's announce and its pages. */
  exclusive<T>(op: (io: LinkIo) => Promise<T>): Promise<T> {
    return this.serial(() => op({ request: (report) => this.exchange(report, false), send: (report) => this.write(report, false), sleep }));
  }
}

export interface LinkIo {
  request(report: Uint8Array): Promise<Uint8Array>;
  send(report: Uint8Array): Promise<void>;
  sleep(ms: number): Promise<void>;
}

// ---- identity -----------------------------------------------------------------------------------

export interface RoyuanIdentity {
  /** Vendor device id: picks the board record, independent of the USB product id. */
  deviceId: number;
  /** Firmware version as BCD-like digits, e.g. 0x0411 for 4.11. */
  firmware: number;
}

export const firmwareText = (firmware: number): string => `${(firmware >> 8).toString(16)}.${hex(firmware & 0xff)}`;

/**
 * One count of travel in mm, as the vendor driver scales it by firmware: tenths below 3.00, hundredths from
 * 3.00, half-hundredths from 5.00.
 */
export function travelUnitMm(firmware: number): number {
  if (firmware >= 0x0500) return 0.005;
  if (firmware < 0x0300) return 0.1;
  return 0.01;
}

// ---- keymap -------------------------------------------------------------------------------------

export type KeymapLayer = 'base' | 'fn';
/** One keymap entry: [type, a, b, c]. Type 0 is a HID keyboard usage in byte 2, 3 a consumer usage (b | c << 8). */
export type KeyEntry = readonly [number, number, number, number];

export const entryAt = (layer: Uint8Array, slot: number): KeyEntry => {
  const o = slot * ENTRY_SIZE;
  return [layer[o], layer[o + 1], layer[o + 2], layer[o + 3]];
};

// ---- switches (Hall effect) ---------------------------------------------------------------------

/** Sub-operations of 0xE5/0x65: one column of per-slot values each. */
export const SWITCH = {
  ACTUATION: 0,
  RELEASE: 1,
  RT_PRESS: 2,
  RT_RELEASE: 3,
  DKS_START: 4,
  MOD_TAP_TIME: 5,
  BOTTOM_DEAD_ZONE: 6,
  MODE: 7,
  /** Dynamic keystroke actions of one slot: four bytes, one per keymap sub-layer. Written one slot at a time. */
  DKS_ACTIONS: 8,
  SNAP_PARTNER: 9,
  /** Every slot's dynamic keystroke actions, read only: four blocks of 128 bytes, one per sub-layer. */
  DKS_ACTIONS_ALL: 10,
  SWITCH_TYPE: 252,
  /** Per-slot live press travel counts (returns to 0 on key release); polled during 0x1E calibration. */
  CALIBRATION_PROGRESS: 254,
  /** Per-slot live raw Hall sensor ADC counts, read only. */
  RAW_ADC: 255,
} as const;
export type SwitchColumn = (typeof SWITCH)[keyof typeof SWITCH];

/** Two-byte columns (travel counts or raw ADC); the others hold one byte per slot. */
const WIDE_COLUMNS: ReadonlySet<number> = new Set([
  SWITCH.ACTUATION,
  SWITCH.RELEASE,
  SWITCH.RT_PRESS,
  SWITCH.RT_RELEASE,
  SWITCH.DKS_START,
  SWITCH.BOTTOM_DEAD_ZONE,
  SWITCH.CALIBRATION_PROGRESS,
  SWITCH.RAW_ADC,
]);
export const isWideColumn = (column: number): boolean => WIDE_COLUMNS.has(column);

/**
 * Mode column: bit 7 turns rapid trigger on; bits 0-6 are the key kind. The firmware's rapid trigger is continuous:
 * after the first actuation it re-triggers on a press of the RT sensitivity anywhere in the travel (seen as shallow
 * as 0.14 mm on a NJ98-CP V4S) and only re-arms the actuation point once the key is fully released. The RELEASE
 * column does not move that reset point (same behaviour at 2.80 and 1.00 mm), and there is no non-continuous mode.
 */
export const MODE_RAPID_TRIGGER = 0x80;
export enum KeyKind {
  Plain = 0,
  DynamicKeystroke = 2,
  ModTap = 3,
  Toggle = 4,
  ToggleRepeat = 5,
  Snap = 7,
}

/** Snap partner column value of a key that has none. */
export const NO_PARTNER = 0xff;
/** Mod-tap hold time is stored in 10 ms units. */
export const MOD_TAP_UNIT_MS = 10;
/** Keymap sub-layers per profile: 0 is the keymap itself, 1-3 hold the extra keys of advanced kinds. */
export const SUB_LAYERS = 4;

/**
 * Dynamic keystroke: four travel events in the order a full press passes them (press past the first point, press
 * past the second, release past the second, release past the first). Each sub-layer's key has one action byte of
 * four 2-bit cells, cell n for event n: 1 taps at that event, 2 presses there and releases at the next event, 3
 * presses and stays down while the following cells are 3 too. The last event releases everything.
 */
export const DKS_EVENTS = 4;
export interface DksAction {
  /** Event the key goes down at, or null for no action. */
  start: number | null;
  /** Event it comes up at; equal to `start` for a tap. */
  end: number;
}

export function decodeDksAction(byte: number): DksAction {
  const cells = [0, 1, 2, 3].map((i) => (byte >> (2 * i)) & 3);
  for (let i = 0; i < DKS_EVENTS; i++) {
    if (cells[i] === 1) return { start: i, end: i };
    if (cells[i] === 2) return { start: i, end: Math.min(i + 1, DKS_EVENTS - 1) };
    if (cells[i] === 3) {
      let j = i;
      while (j < DKS_EVENTS && cells[j] === 3) j++;
      return { start: i, end: Math.min(j < DKS_EVENTS && cells[j] === 2 ? j + 1 : j, DKS_EVENTS - 1) };
    }
  }
  return { start: null, end: 0 };
}

/** The shortest encoding: a tap is a single 1, a hold is a run of 3s ending in a 2 one cell before the releasing event. */
export function encodeDksAction(action: DksAction): number {
  if (action.start === null) return 0;
  if (action.end <= action.start) return 1 << (2 * action.start);
  let byte = 0;
  for (let i = action.start; i < action.end - 1; i++) byte |= 3 << (2 * i);
  return byte | (2 << (2 * (action.end - 1)));
}

/** One slot's four dynamic keystroke action bytes: [0x65, 8, 0, slot, last] with the bytes at 8-11. */
export function dksActionsPacket(slot: number, actions: ArrayLike<number>, last: boolean): Uint8Array {
  const b = packet(OP.SWITCH_SET, [SWITCH.DKS_ACTIONS, 0, slot, last ? 1 : 0]);
  b.set(Array.from(actions).slice(0, SUB_LAYERS), 8);
  return b;
}

/**
 * The firmware's apply step clamps (seen in the 2268 image, the same engine as the NJ98-CP's): actuation below
 * 10 counts becomes 15, a rapid-trigger step of 0 becomes 1. The UI keeps values inside these.
 */
export const MIN_ACTUATION_COUNTS = 10;
export const MIN_RT_COUNTS = 1;

/** The columns the Performance page reads and writes. */
export const PERFORMANCE_COLUMNS = [
  SWITCH.MODE,
  SWITCH.ACTUATION,
  SWITCH.RELEASE,
  SWITCH.RT_PRESS,
  SWITCH.RT_RELEASE,
  SWITCH.BOTTOM_DEAD_ZONE,
] as const;
export type PerformanceColumn = (typeof PERFORMANCE_COLUMNS)[number];
export type SwitchTable = Record<PerformanceColumn, Uint16Array>;

export interface SlotWrite {
  column: SwitchColumn;
  slot: number;
  value: number;
}

/** A single-slot write: [0x65, column, 0, slot, last] with the value at byte 8 (little-endian for wide columns). */
export function switchSlotPacket(column: number, slot: number, value: number, last: boolean): Uint8Array {
  const b = packet(OP.SWITCH_SET, [column, 0, slot, last ? 1 : 0]);
  b[8] = value & 0xff;
  if (isWideColumn(column)) b[9] = (value >> 8) & 0xff;
  return b;
}

/** A whole column in pages of 56 bytes: [0x65, column, 1, page, last] + data at byte 8. */
export function switchColumnPackets(column: number, values: ArrayLike<number>, last: boolean): Uint8Array[] {
  const wide = isWideColumn(column);
  const bytes = new Uint8Array(SLOTS * (wide ? 2 : 1));
  for (let slot = 0; slot < SLOTS; slot++) {
    const v = values[slot] ?? 0;
    if (wide) {
      bytes[slot * 2] = v & 0xff;
      bytes[slot * 2 + 1] = (v >> 8) & 0xff;
    } else bytes[slot] = v & 0xff;
  }
  const pages = Math.ceil(bytes.length / PAGE_DATA);
  return Array.from({ length: pages }, (_, page) => {
    const b = packet(OP.SWITCH_SET, [column, 1, page, last && page === pages - 1 ? 1 : 0]);
    b.set(bytes.subarray(page * PAGE_DATA, (page + 1) * PAGE_DATA), 8);
    return b;
  });
}

// ---- lighting -----------------------------------------------------------------------------------

export interface LightState {
  mode: number;
  /** Host scale, 0 (slow) to the board's maximum; the wire inverts it. */
  speed: number;
  brightness: number;
  /** Effect variant (direction etc.), upper nibble of byte 4. */
  option: number;
  /** Colour from `r,g,b` (false: the effect walks its own colours). */
  fixed: boolean;
  r: number;
  g: number;
  b: number;
}

/** Which flag nibble means "fixed colour" and which "rainbow" differs between boards; it comes from the board record. */
export interface LightFlags {
  fixed: number;
  rainbow: number;
  speedMax: number;
}

export function decodeLight(reply: Uint8Array, flags: LightFlags): LightState {
  return {
    mode: reply[1],
    speed: Math.max(0, flags.speedMax - reply[2]),
    brightness: reply[3],
    option: reply[4] >> 4,
    fixed: (reply[4] & 0x0f) !== flags.rainbow,
    r: reply[5],
    g: reply[6],
    b: reply[7],
  };
}

export function lightPacket(s: LightState, flags: LightFlags): Uint8Array {
  const nibble = s.fixed ? flags.fixed : flags.rainbow;
  return packet(OP.LIGHT_SET, [s.mode, flags.speedMax - s.speed, s.brightness, ((s.option & 0x0f) << 4) | nibble, s.r, s.g, s.b], 'bit8');
}

// ---- input & options ----------------------------------------------------------------------------

/** Wired USB report rates in wire code order (code 0 = 8000 Hz … code 6 = 125 Hz). */
export const REPORT_RATES = [8000, 4000, 2000, 1000, 500, 250, 125] as const;
export type ReportRateHz = (typeof REPORT_RATES)[number];

export function decodeReportRate(code: number): ReportRateHz {
  return REPORT_RATES[code] ?? 125;
}

export function encodeReportRate(hz: number): number {
  const index = REPORT_RATES.indexOf(hz as ReportRateHz);
  if (index < 0) throw new RangeError(`unsupported report rate ${hz} Hz`);
  return index;
}

/** Rapid-trigger stabilization steps (wire value 0..5, displayed as 0..125). */
export const RT_STABILITY_STEPS = [0, 25, 50, 75, 100, 125] as const;

export interface KeyboardOptions {
  /** OS mode byte (0 = Windows, 1 = macOS, 2 = Android, 3 = iOS). Preserved across writes. */
  fnOs: number;
  fnProfile: number;
  antiMistouch: boolean;
  /** 0, 25, 50, 75, 100, or 125 (encoded as 0..5 on the wire). */
  rtStability: number;
  swapWasd: boolean;
  /** Trailing lock bytes (Win lock, Alt+Tab, Alt+F4), preserved on read-modify-write. */
  winLock: boolean;
  altTabLock: boolean;
  altF4Lock: boolean;
}

export function decodeOptions(reply: Uint8Array): KeyboardOptions {
  const stab = reply[4] <= 5 ? reply[4] * 25 : 0;
  return {
    fnOs: reply[1],
    fnProfile: reply[2],
    antiMistouch: reply[3] === 1,
    rtStability: stab,
    swapWasd: reply[5] === 1,
    winLock: reply[6] === 1,
    altTabLock: reply[8] === 1,
    altF4Lock: reply[9] === 1,
  };
}

export function optionsPacket(o: KeyboardOptions): Uint8Array {
  const stab = Math.min(5, Math.max(0, Math.round(o.rtStability / 25)));
  const b = packet(OP.OPTIONS_SET, [o.fnOs, o.fnProfile, o.antiMistouch ? 1 : 0, stab, o.swapWasd ? 1 : 0, o.winLock ? 1 : 0]);
  b[8] = o.altTabLock ? 1 : 0;
  b[9] = o.altF4Lock ? 1 : 0;
  return b;
}

// ---- sleep --------------------------------------------------------------------------------------

/** Seconds; 0 disables a timer. */
export interface SleepTimers {
  bluetooth: number;
  wireless: number;
  deepBluetooth: number;
  deepWireless: number;
}

const SLEEP_ORDER = ['bluetooth', 'wireless', 'deepBluetooth', 'deepWireless'] as const;

// ---- travel stream ------------------------------------------------------------------------------

/** One stream report: report 5, [0x1B, travel lo, travel hi, slot]. Travel is in counts (see travelUnitMm). */
export function parseTravel(reportId: number, data: Uint8Array): { slot: number; travel: number } | undefined {
  if (reportId !== TRAVEL_REPORT_ID || data.length < 4 || data[0] !== OP.TRAVEL_STREAM) return;
  return { slot: data[3], travel: data[1] | (data[2] << 8) };
}

// ---- macros -------------------------------------------------------------------------------------

export const MACRO_SLOTS = 50;
export const MACRO_BYTES = 256;

/**
 * A macro blob in write pages: [0x0B, slot, page, 56, last] + 56 bytes at 8. Every page goes out, zeros included,
 * so a shorter macro never leaves the tail of a longer one behind its terminator.
 */
export function macroPackets(slot: number, blob: Uint8Array): Uint8Array[] {
  const pages = Math.ceil(MACRO_BYTES / PAGE_DATA);
  return Array.from({ length: pages }, (_, page) => {
    const b = packet(OP.MACRO_SET, [slot, page, PAGE_DATA, page === pages - 1 ? 1 : 0]);
    b.set(blob.subarray(page * PAGE_DATA, Math.min((page + 1) * PAGE_DATA, MACRO_BYTES)), 8);
    return b;
  });
}

// ---- display ------------------------------------------------------------------------------------

const PICTURE_READY_TRIES = 10;
const PICTURE_READY_GAP_MS = 100;
const PICTURE_SETTLE_MS = 2000;
/** The keyboard forwards the announce's length as 16 bits; a larger frame would be cut short. */
export const PICTURE_MAX_BYTES = 0xffff;

/**
 * Row-major RGBA (canvas ImageData) to the display's byte order: column by column, RGB565 high byte first. A
 * row-major frame would come out sheared.
 */
export function picturePixels(rgba: ArrayLike<number>, width: number, height: number): Uint8Array {
  const out = new Uint8Array(width * height * 2);
  let o = 0;
  for (let x = 0; x < width; x++)
    for (let y = 0; y < height; y++) {
      const i = (y * width + x) * 4;
      const v = ((rgba[i] >> 3) << 11) | ((rgba[i + 1] >> 2) << 5) | (rgba[i + 2] >> 3);
      out[o++] = v >> 8;
      out[o++] = v & 0xff;
    }
  return out;
}

/** [0xA5, slot, frames 1, delay 0, length u16] with the bounding box at 8-11; the display reads the size from it. */
export function pictureAnnouncePacket(slot: number, length: number, width: number, height: number): Uint8Array {
  if (length > PICTURE_MAX_BYTES || width > 0xff || height > 0xff) throw new HidError('picture too large for this display');
  const b = packet(OP.PICTURE_ANNOUNCE, [slot, 1, 0, length & 0xff, length >> 8]);
  b.set([0, 0, width, height], 8);
  return b;
}

/** [0x25, slot, frames 1, delay 0, page u16, length] + up to 56 bytes at 8. */
export function picturePagePackets(slot: number, pixels: Uint8Array): Uint8Array[] {
  return Array.from({ length: Math.ceil(pixels.length / PAGE_DATA) }, (_, page) => {
    const chunk = pixels.subarray(page * PAGE_DATA, (page + 1) * PAGE_DATA);
    const b = packet(OP.PICTURE_DATA, [slot, 1, 0, page & 0xff, page >> 8, chunk.length]);
    b.set(chunk, 8);
    return b;
  });
}

// ---- API ----------------------------------------------------------------------------------------

export class RoyuanApi {
  readonly link: RoyuanLink;

  constructor(readonly transport: FeatureTransport) {
    this.link = new RoyuanLink(transport);
  }

  async identify(): Promise<RoyuanIdentity> {
    // A board that is still busy answering a previous host can miss the first identify.
    let last: unknown;
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        const r = await this.link.request(packet(OP.IDENTIFY));
        return { deviceId: (r[1] | (r[2] << 8) | (r[3] << 16) | (r[4] << 24)) >>> 0, firmware: r[7] | (r[8] << 8) };
      } catch (error) {
        last = error;
      }
    }
    throw last;
  }

  async getProfile(): Promise<number> {
    return (await this.link.request(packet(OP.PROFILE_GET)))[1];
  }

  async setProfile(index: number): Promise<void> {
    await this.link.request(packet(OP.PROFILE_SET, [index]), true);
  }

  // keymap

  /** `sublayer` 1-3 reads the extra keys of advanced kinds; the Fn layer has no sub-layers. */
  async readLayer(profile: number, layer: KeymapLayer, sublayer = 0): Promise<Uint8Array> {
    const out = new Uint8Array(LAYER_SIZE);
    for (let page = 0; page < LAYER_SIZE / 64; page++) {
      const request =
        layer === 'base' ? packet(OP.KEYMAP_GET, [profile, 0xff, page, sublayer]) : packet(OP.FN_GET, [0, profile, 0xff, page]);
      out.set(await this.link.readPage(request), page * 64);
    }
    return out;
  }

  /** One slot, applied and saved at once. */
  async writeKey(profile: number, layer: KeymapLayer, slot: number, entry: KeyEntry, sublayer = 0): Promise<void> {
    const b = layer === 'base' ? packet(OP.KEYMAP_SET, [profile, slot, 0, 0, 1, sublayer]) : packet(OP.FN_SET, [0, profile, slot]);
    b.set(entry, 8);
    await this.link.request(b, true);
  }

  // macros

  async readMacro(slot: number): Promise<Uint8Array> {
    const out = new Uint8Array(MACRO_BYTES);
    for (let page = 0; page < MACRO_BYTES / 64; page++) out.set(await this.link.readPage(packet(OP.MACRO_GET, [slot, page])), page * 64);
    return out;
  }

  async writeMacro(slot: number, blob: Uint8Array): Promise<void> {
    await this.link.sendPages(macroPackets(slot, blob));
  }

  // display

  /**
   * A still picture into one of the display's slots; the keyboard's own keys pick which slot shows. `pixels` comes
   * from {@link picturePixels}. The board answers the announce with byte 1 set once the display chip has room.
   */
  async uploadPicture(
    slot: number,
    pixels: Uint8Array,
    width: number,
    height: number,
    onProgress?: (done: number, total: number) => void,
  ): Promise<void> {
    const announce = pictureAnnouncePacket(slot, pixels.length, width, height);
    const pages = picturePagePackets(slot, pixels);
    await this.link.exclusive(async (io) => {
      let ready = false;
      for (let attempt = 0; attempt < PICTURE_READY_TRIES && !ready; attempt++) {
        if (attempt > 0) await io.sleep(PICTURE_READY_GAP_MS);
        ready = (await io.request(announce).catch(() => undefined))?.[1] === 1;
      }
      if (!ready) throw new HidError('the display did not accept the picture');
      await io.sleep(PICTURE_READY_GAP_MS);
      for (const [i, page] of pages.entries()) {
        await io.send(page);
        onProgress?.(i + 1, pages.length);
      }
      // The display chip writes the frame to its own flash after the last page.
      await io.sleep(PICTURE_SETTLE_MS);
    });
  }

  // switches

  async readColumn(column: SwitchColumn): Promise<Uint16Array> {
    const wide = isWideColumn(column);
    const pages = wide ? 4 : 2;
    const bytes = new Uint8Array(pages * 64);
    for (let page = 0; page < pages; page++) {
      const reply = await this.link.readPage(packet(OP.SWITCH_GET, [column, 1, page]));
      // When calibration progress has no data on a page, some firmware echoes the 0xE5 request instead of zeros.
      const echoed =
        column === SWITCH.CALIBRATION_PROGRESS && reply[0] === OP.SWITCH_GET && reply[1] === column && reply[2] === 1 && reply[3] === page;
      if (!echoed) bytes.set(reply, page * 64);
    }
    return Uint16Array.from({ length: SLOTS }, (_, slot) => (wide ? bytes[slot * 2] | (bytes[slot * 2 + 1] << 8) : bytes[slot]));
  }

  /** Every slot's dynamic keystroke action bytes, one array of 128 per sub-layer. */
  async readDksActions(): Promise<Uint8Array[]> {
    const bytes = new Uint8Array(SUB_LAYERS * 2 * 64);
    for (let page = 0; page < SUB_LAYERS * 2; page++)
      bytes.set(await this.link.readPage(packet(OP.SWITCH_GET, [SWITCH.DKS_ACTIONS_ALL, 1, page])), page * 64);
    return Array.from({ length: SUB_LAYERS }, (_, block) => bytes.slice(block * 128, block * 128 + SLOTS));
  }

  /**
   * Single-slot column writes and dynamic keystroke actions for advanced keys, in one batch that commits (saves and
   * applies) on its last packet. Snap pairs must go in one batch so both keys name each other when it applies.
   * The batch is read back: a NJ98-CP V4S once dropped one without an error, so a batch that did not land is sent
   * once more, and a second miss is reported.
   */
  async writeKeySettings(writes: readonly SlotWrite[], dks: readonly { slot: number; actions: ArrayLike<number> }[] = []): Promise<void> {
    const total = writes.length + dks.length;
    if (total === 0) return;
    const reports = [
      ...dks.map(({ slot, actions }, i) => dksActionsPacket(slot, actions, i === total - 1)),
      ...writes.map((w, i) => switchSlotPacket(w.column, w.slot, w.value, dks.length + i === total - 1)),
    ];
    const landed = async () => {
      for (const column of new Set(writes.map((w) => w.column))) {
        const values = await this.readColumn(column);
        if (writes.some((w) => w.column === column && values[w.slot] !== w.value)) return false;
      }
      if (dks.length === 0) return true;
      const stored = await this.readDksActions();
      return dks.every(({ slot, actions }) => stored.every((block, i) => block[slot] === (actions[i] ?? 0)));
    };
    for (let attempt = 0; attempt < 2; attempt++) {
      await this.link.sendPages(reports);
      if (await landed()) return;
    }
    throw new HidError('the keyboard did not take the key settings');
  }

  async readSwitches(): Promise<SwitchTable> {
    const table = {} as SwitchTable;
    for (const column of PERFORMANCE_COLUMNS) table[column] = await this.readColumn(column);
    return table;
  }

  /**
   * Write switch settings of the active profile. Single slots for small edits, whole columns otherwise; the
   * last packet carries the commit flag, which saves every column to flash and applies them.
   */
  async writeSwitches(table: SwitchTable, writes: readonly SlotWrite[]): Promise<void> {
    if (writes.length === 0) return;
    const columns = [...new Set(writes.map((w) => w.column))];
    const perColumn = new Map(columns.map((c) => [c, writes.filter((w) => w.column === c)]));
    // A column page holds 28 travel values: past a few slots, the whole column costs fewer reports.
    const bulk = (c: SwitchColumn) => (perColumn.get(c)?.length ?? 0) > (isWideColumn(c) ? 4 : 8);
    const reports: Uint8Array[] = [];
    for (const [i, column] of columns.entries()) {
      const isLast = i === columns.length - 1;
      if (bulk(column)) {
        const values = Uint16Array.from(column in table ? table[column as PerformanceColumn] : new Uint16Array(SLOTS));
        for (const w of perColumn.get(column)!) values[w.slot] = w.value;
        reports.push(...switchColumnPackets(column, values, isLast));
      } else {
        const list = perColumn.get(column)!;
        list.forEach((w, j) => reports.push(switchSlotPacket(column, w.slot, w.value, isLast && j === list.length - 1)));
      }
    }
    await this.link.sendPages(reports);
  }

  // calibration

  /** Zero (resting) calibration: `on=true` zeros the RAM rest table and samples keys; `on=false` saves it to flash. */
  async setZeroCalibration(on: boolean): Promise<void> {
    await this.link.request(packet(OP.CAL_ZERO, [on ? 1 : 0]), !on);
  }

  /** Full-travel calibration: `on=true` zeros the RAM bottom table and tracks presses; `on=false` saves it to flash. */
  async setMaxCalibration(on: boolean): Promise<void> {
    await this.link.request(packet(OP.CAL_MAX, [on ? 1 : 0]), !on);
  }

  /** Per-slot live press travel counts polled during max-travel calibration (0x1E); resets to 0 on release. */
  readCalibrationProgress(): Promise<Uint16Array> {
    return this.readColumn(SWITCH.CALIBRATION_PROGRESS);
  }

  /** Per-slot live raw Hall sensor ADC counts (0 for unused matrix slots). */
  readRawAdc(): Promise<Uint16Array> {
    return this.readColumn(SWITCH.RAW_ADC);
  }

  // lighting

  async getLight(flags: LightFlags): Promise<LightState> {
    return decodeLight(await this.link.request(packet(OP.LIGHT_GET)), flags);
  }

  async setLight(state: LightState, flags: LightFlags): Promise<void> {
    await this.link.request(lightPacket(state, flags), true);
  }

  // settings

  async getReportRate(): Promise<ReportRateHz> {
    const r = await this.link.request(packet(OP.REPORT_RATE_GET));
    return decodeReportRate(r[2]);
  }

  async setReportRate(hz: ReportRateHz): Promise<void> {
    await this.link.request(packet(OP.REPORT_RATE_SET, [0, encodeReportRate(hz)]), true);
  }

  async getDebounce(): Promise<number> {
    return (await this.link.request(packet(OP.DEBOUNCE_GET)))[1];
  }

  async setDebounce(ms: number): Promise<void> {
    await this.link.request(packet(OP.DEBOUNCE_SET, [Math.min(50, Math.max(0, Math.round(ms)))]), true);
  }

  async getOptions(): Promise<KeyboardOptions> {
    return decodeOptions(await this.link.request(packet(OP.OPTIONS_GET)));
  }

  async setOptions(options: KeyboardOptions): Promise<void> {
    await this.link.request(optionsPacket(options), true);
  }

  async getSleep(): Promise<SleepTimers> {
    const r = await this.link.request(packet(OP.SLEEP_GET));
    return Object.fromEntries(SLEEP_ORDER.map((name, i) => [name, r[8 + i * 2] | (r[9 + i * 2] << 8)])) as unknown as SleepTimers;
  }

  async setSleep(timers: SleepTimers): Promise<void> {
    const b = packet(OP.SLEEP_SET);
    SLEEP_ORDER.forEach((name, i) => {
      b[8 + i * 2] = timers[name] & 0xff;
      b[9 + i * 2] = (timers[name] >> 8) & 0xff;
    });
    await this.link.request(b, true);
  }

  async factoryReset(): Promise<void> {
    await this.link.request(packet(OP.RESET), true);
  }

  /** The screen's clock: year (big-endian), month, day, hour, minute, second at bytes 8-14. Not saved; the board keeps time from there. */
  async setClock(date: Date): Promise<void> {
    const b = packet(OP.CLOCK);
    const year = date.getFullYear();
    b.set([year >> 8, year & 0xff, date.getMonth() + 1, date.getDate(), date.getHours(), date.getMinutes(), date.getSeconds()], 8);
    await this.link.request(b);
  }

  /** While on, the board reports every moving key's travel as input report 5. Not saved. */
  async setTravelStream(on: boolean): Promise<void> {
    await this.link.request(packet(OP.TRAVEL_STREAM, [on ? 1 : 0]));
  }
}
