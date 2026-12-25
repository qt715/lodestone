/**
 * Keychron analog-matrix (Hall effect) protocol: raw HID command group 0xA9.
 * Source of truth: keyboards/keychron/common/analog_matrix/{analog_matrix.c,profile.c,analog_matrix_type.h}
 * in Keychron's qmk_firmware fork. Travel distances are in 0.1 mm unless a name says otherwise.
 */
import type { Transport } from '../hid/transport';
import { HidError } from '../hid/transport';

export const KC_ANALOG_MATRIX = 0xa9;

export const AMC = {
  GET_VERSION: 0x01,
  GET_PROFILES_INFO: 0x10,
  SELECT_PROFILE: 0x11,
  GET_PROFILE_RAW: 0x12,
  SET_PROFILE_NAME: 0x13,
  SET_TRAVEL: 0x14,
  SET_ADVANCE_MODE: 0x15,
  SET_SOCD: 0x16,
  RESET_PROFILE: 0x1e,
  SAVE_PROFILE: 0x1f,
  GET_CURVE: 0x20,
  SET_CURVE: 0x21,
  GET_GAME_CONTROLLER_MODE: 0x22,
  SET_GAME_CONTROLLER_MODE: 0x23,
  GET_REALTIME_TRAVEL: 0x30,
  CALIBRATE: 0x40,
  GET_CALIBRATE_STATE: 0x41,
  GET_CALIBRATED_VALUE: 0x42,
  /** 0.01 mm high-resolution travel write/read (needs AMC_EXT_HIGH_RES_TRAVEL). */
  SET_TRAVEL_HR: 0x50,
  GET_TRAVEL_HR: 0x51,
} as const;

/** Extension flags in byte 3 of the GET_VERSION reply (Lodestone firmware patches, see firmware/keychron; stock echoes 0). */
export const AMC_EXT_CONTINUOUS_RAPID_TRIGGER = 0x01;
/** The firmware accepts KC.BOOTLOADER_JUMP (see protocol/keychron.ts). */
export const AMC_EXT_BOOTLOADER_JUMP = 0x02;
/** The firmware supports 0.01 mm travel via AMC.SET_TRAVEL_HR / AMC.GET_TRAVEL_HR. */
export const AMC_EXT_HIGH_RES_TRAVEL = 0x04;

/** Stored basic mode (2 bits). 0 on a key means "use the profile's global setting". */
export enum BasicMode {
  Global = 0,
  Regular = 1,
  Rapid = 2,
  /** Needs AMC_EXT_CONTINUOUS_RAPID_TRIGGER; stock firmware rejects it. */
  RapidContinuous = 3,
}

/** Stored advanced mode (4 bits); overrides the basic mode when non-zero. */
export enum AdvancedMode {
  None = 0,
  Dks = 3,
  Gamepad = 4,
  Toggle = 5,
}

/** `mode` byte of SET_ADVANCE_MODE. */
export enum AdvancedCommand {
  Clear = 0,
  Dks = 1,
  Gamepad = 2,
  Toggle = 3,
}

export enum SocdType {
  None = 0,
  DeeperTravel = 1,
  DeeperTravelSingle = 2,
  LastKeystroke = 3,
  Key1 = 4,
  Key2 = 5,
  Neutral = 6,
}

/** Gamepad targets for AdvancedMode.Gamepad (`js_axis`): 12 half-axes, then buttons 0-31 from 13. */
export const GAMEPAD_AXES = [
  'X left',
  'X right',
  'Y down',
  'Y up',
  'Z −',
  'Z +',
  'RX left',
  'RX right',
  'RY down',
  'RY up',
  'RZ −',
  'RZ +',
] as const;
export const GAMEPAD_BUTTON_0 = 13;
export const GAMEPAD_BUTTON_COUNT = 32;

/** game_controller_mode bits. */
export const GC_MASK_XINPUT = 0x01;
export const GC_MASK_TYPING = 0x02;

export enum CalibrationState {
  Off = 0,
  ZeroTravelPowerOn = 1,
  ZeroTravelManual = 2,
  FullTravelManual = 3,
  SaveAndExit = 4,
  Clear = 5,
}

export const FULL_TRAVEL = 40; // 4.0 mm
export const MAX_ACTUATION = 39;
export const MAX_SENSITIVITY = 63; // 6-bit field
export const PROFILE_NAME_LEN = 30;
export const PROFILE_NAME_MAX_WRITE = 28;
export const CURVE_POINTS = 4;

export interface KeyConfig {
  mode: BasicMode;
  /** 0 = global. */
  actuation: number;
  /** Rapid trigger press sensitivity, 0 = global. */
  rtPress: number;
  /** Rapid trigger release sensitivity, 0 = global (or same as press). */
  rtRelease: number;
  advanced: AdvancedMode;
  /** DKS slot, gamepad target, or 0. */
  advancedData: number;
}

export interface DksAction {
  /** Bit 0 = release, bit 1 = press, bit 2 = second press (tap = 0b110, re-press = 0b111). */
  shallowAct: number;
  shallowDeact: number;
  deepAct: number;
  deepDeact: number;
}

export interface DksConfig {
  shallowAct: number;
  shallowDeact: number;
  deepAct: number;
  deepDeact: number;
  keycodes: [number, number, number, number];
  actions: [DksAction, DksAction, DksAction, DksAction];
}

export interface MatrixPos {
  row: number;
  col: number;
}

export interface SocdConfig {
  key1: MatrixPos;
  key2: MatrixPos;
  type: SocdType;
}

export interface Profile {
  global: KeyConfig;
  /** [row][col] */
  keys: KeyConfig[][];
  dks: DksConfig[];
  socd: SocdConfig[];
  name: string;
  crc16: number;
}

export interface ProfilesInfo {
  current: number;
  count: number;
  size: number;
  dksCount: number;
  socdCount: number;
}

export interface CurvePoint {
  x: number;
  y: number;
}

export interface RealtimeTravel {
  /** 0.1 mm */
  travel: number;
  /** travel in firmware units (0.1 mm / 6) */
  travelRaw: number;
  adc: number;
  zero: number;
  full: number;
  pressed: boolean;
}

export interface CalibrationStatus {
  calibrated: number;
  state: CalibrationState;
  /** row bitmasks of keys already calibrated in the current manual pass */
  doneRows: number[];
}

export interface CalibratedValue {
  zero: number;
  full: number;
  scale: number;
}

// ---- profile codec ---------------------------------------------------------------------------

const KEY_CONFIG_SIZE = 4;
const DKS_SIZE = 19;
const SOCD_SIZE = 3;

export function profileSize(rows: number, cols: number, dksCount = 20, socdCount = 20): number {
  return KEY_CONFIG_SIZE * (rows * cols + 1) + DKS_SIZE * dksCount + SOCD_SIZE * socdCount + PROFILE_NAME_LEN + 2;
}

// analog_key_config_t: packed bitfields mode:2 act_pt:6 rpd_trig_sen:6 rpd_trig_sen_deact:6 adv_mode:4, then one data byte.
function decodeKeyConfig(b: Uint8Array, o: number): KeyConfig {
  const bits = b[o] | (b[o + 1] << 8) | (b[o + 2] << 16);
  return {
    mode: bits & 0x3,
    actuation: (bits >> 2) & 0x3f,
    rtPress: (bits >> 8) & 0x3f,
    rtRelease: (bits >> 14) & 0x3f,
    advanced: (bits >> 20) & 0xf,
    advancedData: b[o + 3],
  };
}

function encodeKeyConfig(k: KeyConfig, b: Uint8Array, o: number): void {
  const bits =
    (k.mode & 0x3) | ((k.actuation & 0x3f) << 2) | ((k.rtPress & 0x3f) << 8) | ((k.rtRelease & 0x3f) << 14) | ((k.advanced & 0xf) << 20);
  b[o] = bits & 0xff;
  b[o + 1] = (bits >> 8) & 0xff;
  b[o + 2] = (bits >> 16) & 0xff;
  b[o + 3] = k.advancedData & 0xff;
}

// okmc_config_t: travel (4 x 6 bits), keycode[4] (u16 LE), action[4] (4 x 4 bits each).
function decodeDks(b: Uint8Array, o: number): DksConfig {
  const t = b[o] | (b[o + 1] << 8) | (b[o + 2] << 16);
  const keycodes = [0, 1, 2, 3].map((i) => b[o + 3 + i * 2] | (b[o + 4 + i * 2] << 8)) as DksConfig['keycodes'];
  const actions = [0, 1, 2, 3].map((i) => {
    const a = b[o + 11 + i * 2] | (b[o + 12 + i * 2] << 8);
    return { shallowAct: a & 0xf, shallowDeact: (a >> 4) & 0xf, deepAct: (a >> 8) & 0xf, deepDeact: (a >> 12) & 0xf };
  }) as DksConfig['actions'];
  return { shallowAct: t & 0x3f, shallowDeact: (t >> 6) & 0x3f, deepAct: (t >> 12) & 0x3f, deepDeact: (t >> 18) & 0x3f, keycodes, actions };
}

/** The 16 bytes SET_ADVANCE_MODE carries after the travel bytes: keycodes then actions. */
function encodeDksTail(d: DksConfig, b: Uint8Array, o: number): void {
  d.keycodes.forEach((kc, i) => {
    b[o + i * 2] = kc & 0xff;
    b[o + i * 2 + 1] = (kc >> 8) & 0xff;
  });
  d.actions.forEach((a, i) => {
    const v = (a.shallowAct & 0xf) | ((a.shallowDeact & 0xf) << 4) | ((a.deepAct & 0xf) << 8) | ((a.deepDeact & 0xf) << 12);
    b[o + 8 + i * 2] = v & 0xff;
    b[o + 9 + i * 2] = (v >> 8) & 0xff;
  });
}

function encodeDks(d: DksConfig, b: Uint8Array, o: number): void {
  const t = (d.shallowAct & 0x3f) | ((d.shallowDeact & 0x3f) << 6) | ((d.deepAct & 0x3f) << 12) | ((d.deepDeact & 0x3f) << 18);
  b[o] = t & 0xff;
  b[o + 1] = (t >> 8) & 0xff;
  b[o + 2] = (t >> 16) & 0xff;
  encodeDksTail(d, b, o + 3);
}

// socd_config_t: key_1_row:3 key_1_col:5, key_2_row:3 key_2_col:5, type.
function decodeSocd(b: Uint8Array, o: number): SocdConfig {
  return {
    key1: { row: b[o] & 0x7, col: b[o] >> 3 },
    key2: { row: b[o + 1] & 0x7, col: b[o + 1] >> 3 },
    type: b[o + 2],
  };
}

function encodeSocd(s: SocdConfig, b: Uint8Array, o: number): void {
  b[o] = (s.key1.row & 0x7) | ((s.key1.col & 0x1f) << 3);
  b[o + 1] = (s.key2.row & 0x7) | ((s.key2.col & 0x1f) << 3);
  b[o + 2] = s.type;
}

export function decodeProfile(b: Uint8Array, rows: number, cols: number, dksCount = 20, socdCount = 20): Profile {
  if (b.length < profileSize(rows, cols, dksCount, socdCount))
    throw new HidError(`profile is ${b.length} bytes, expected ${profileSize(rows, cols, dksCount, socdCount)}`);
  let o = 0;
  const global = decodeKeyConfig(b, o);
  o += KEY_CONFIG_SIZE;
  const keys: KeyConfig[][] = [];
  for (let r = 0; r < rows; r++) {
    const row: KeyConfig[] = [];
    for (let c = 0; c < cols; c++, o += KEY_CONFIG_SIZE) row.push(decodeKeyConfig(b, o));
    keys.push(row);
  }
  const dks: DksConfig[] = [];
  for (let i = 0; i < dksCount; i++, o += DKS_SIZE) dks.push(decodeDks(b, o));
  const socd: SocdConfig[] = [];
  for (let i = 0; i < socdCount; i++, o += SOCD_SIZE) socd.push(decodeSocd(b, o));
  const nameBytes = b.subarray(o, o + PROFILE_NAME_LEN);
  const end = nameBytes.indexOf(0);
  const name = new TextDecoder().decode(end < 0 ? nameBytes : nameBytes.subarray(0, end));
  o += PROFILE_NAME_LEN;
  return { global, keys, dks, socd, name, crc16: b[o] | (b[o + 1] << 8) };
}

export function encodeProfile(p: Profile, rows: number, cols: number): Uint8Array {
  const b = new Uint8Array(profileSize(rows, cols, p.dks.length, p.socd.length));
  let o = 0;
  encodeKeyConfig(p.global, b, o);
  o += KEY_CONFIG_SIZE;
  for (let r = 0; r < rows; r++) for (let c = 0; c < cols; c++, o += KEY_CONFIG_SIZE) encodeKeyConfig(p.keys[r][c], b, o);
  for (const d of p.dks) {
    encodeDks(d, b, o);
    o += DKS_SIZE;
  }
  for (const s of p.socd) {
    encodeSocd(s, b, o);
    o += SOCD_SIZE;
  }
  b.set(new TextEncoder().encode(p.name).subarray(0, PROFILE_NAME_LEN), o);
  o += PROFILE_NAME_LEN;
  b[o] = p.crc16 & 0xff;
  b[o + 1] = p.crc16 >> 8;
  return b;
}

export interface ResolvedKeyConfig {
  mode: BasicMode;
  actuation: number;
  rtPress: number;
  rtRelease: number;
}

/** Effective basic settings of a key after falling back to the profile's global values (mirrors update_key_config). */
export function resolveKeyConfig(profile: Profile, key: KeyConfig): ResolvedKeyConfig {
  const g = profile.global;
  return {
    mode: key.mode === BasicMode.Global ? g.mode : key.mode,
    actuation: key.actuation || g.actuation,
    rtPress: key.rtPress || g.rtPress,
    // A key's release falls back to the global release, not to its own press sensitivity.
    rtRelease: key.rtRelease || g.rtRelease || g.rtPress,
  };
}

export function emptyDks(): DksConfig {
  const action = (): DksAction => ({ shallowAct: 0, shallowDeact: 0, deepAct: 0, deepDeact: 0 });
  return {
    shallowAct: 0,
    shallowDeact: 0,
    deepAct: 0,
    deepDeact: 0,
    keycodes: [0, 0, 0, 0],
    actions: [action(), action(), action(), action()],
  };
}

// ---- commands --------------------------------------------------------------------------------

const RAW_CHUNK = 26; // 32-byte report minus 6 header bytes

export class AnalogApi {
  constructor(
    private readonly t: Transport,
    readonly rows: number,
    readonly cols: number,
  ) {}

  private async cmd(sub: number, args: ArrayLike<number> = []): Promise<Uint8Array> {
    const reply = await this.t.request([KC_ANALOG_MATRIX, sub, ...Array.from(args)]);
    if (reply[0] !== KC_ANALOG_MATRIX) throw new HidError(`analog command 0x${sub.toString(16)} not supported by this firmware`);
    return reply;
  }

  /** Commands whose reply byte 2 is 0 on success. */
  private async ok(sub: number, args: ArrayLike<number>, what: string): Promise<void> {
    const reply = await this.cmd(sub, args);
    if (reply[2] !== 0) throw new HidError(`keyboard rejected ${what}`);
  }

  async getVersion(): Promise<{ version: number; extensions: number }> {
    const r = await this.cmd(AMC.GET_VERSION);
    return { version: r[2], extensions: r[3] };
  }

  async getProfilesInfo(): Promise<ProfilesInfo> {
    const r = await this.cmd(AMC.GET_PROFILES_INFO);
    return { current: r[2], count: r[3], size: r[4] | (r[5] << 8), dksCount: r[6], socdCount: r[7] };
  }

  async getProfileRaw(index: number, size: number): Promise<Uint8Array> {
    const out = new Uint8Array(size);
    for (let off = 0; off < size; off += RAW_CHUNK) {
      const n = Math.min(RAW_CHUNK, size - off);
      const r = await this.cmd(AMC.GET_PROFILE_RAW, [index, off & 0xff, off >> 8, n]);
      out.set(r.subarray(6, 6 + n), off);
    }
    return out;
  }

  async getProfile(index: number, info: ProfilesInfo): Promise<Profile> {
    return decodeProfile(await this.getProfileRaw(index, info.size), this.rows, this.cols, info.dksCount, info.socdCount);
  }

  selectProfile(index: number): Promise<void> {
    return this.ok(AMC.SELECT_PROFILE, [index], 'profile selection');
  }

  setProfileName(index: number, name: string): Promise<void> {
    const bytes = new TextEncoder().encode(name).subarray(0, PROFILE_NAME_MAX_WRITE);
    return this.ok(AMC.SET_PROFILE_NAME, [index, bytes.length, ...bytes], 'profile name');
  }

  /**
   * Set basic mode, actuation and RT sensitivities for the given keys, or for the profile's global
   * setting when `keys` is 'global'. Changes live in RAM until {@link saveProfile}.
   */
  setTravel(
    profile: number,
    mode: BasicMode,
    actuation: number,
    rtPress: number,
    rtRelease: number,
    keys: MatrixPos[] | 'global',
  ): Promise<void> {
    const args = new Uint8Array(6 + this.rows * 3);
    args.set([profile, mode, actuation, rtPress, rtRelease, keys === 'global' ? 1 : 0]);
    if (keys !== 'global') {
      for (const { row, col } of keys) {
        const o = 6 + row * 3 + (col >> 3);
        args[o] |= 1 << (col & 7);
      }
    }
    return this.ok(AMC.SET_TRAVEL, args, 'travel settings');
  }

  /**
   * Set basic mode, actuation, and RT sensitivities in `0.01 mm` hundredths (`1..395`).
   * Requires {@link AMC_EXT_HIGH_RES_TRAVEL}. Changes live in RAM until {@link saveProfile}.
   */
  setTravelHr(
    profile: number,
    mode: BasicMode,
    actuation001: number,
    rtPress001: number,
    rtRelease001: number,
    keys: MatrixPos[] | 'global',
  ): Promise<void> {
    const args = new Uint8Array(9 + this.rows * 3);
    args.set([
      profile,
      mode,
      actuation001 & 0xff,
      actuation001 >> 8,
      rtPress001 & 0xff,
      rtPress001 >> 8,
      rtRelease001 & 0xff,
      rtRelease001 >> 8,
      keys === 'global' ? 1 : 0,
    ]);
    if (keys !== 'global') {
      for (const { row, col } of keys) {
        const o = 9 + row * 3 + (col >> 3);
        args[o] |= 1 << (col & 7);
      }
    }
    return this.ok(AMC.SET_TRAVEL_HR, args, 'high-res travel settings');
  }

  /** Read effective `0.01 mm` travel settings for global or a single key (requires {@link AMC_EXT_HIGH_RES_TRAVEL}). */
  async getTravelHr(
    profile: number,
    target: MatrixPos | 'global',
  ): Promise<{ mode: BasicMode; actuation001: number; rtPress001: number; rtRelease001: number }> {
    const isGlobal = target === 'global';
    const r = await this.cmd(AMC.GET_TRAVEL_HR, [profile, isGlobal ? 1 : 0, isGlobal ? 0 : target.row, isGlobal ? 0 : target.col]);
    if (r[2] !== 0) throw new HidError('keyboard rejected high-res travel query');
    return {
      mode: r[3] as BasicMode,
      actuation001: r[4] | (r[5] << 8),
      rtPress001: r[6] | (r[7] << 8),
      rtRelease001: r[8] | (r[9] << 8),
    };
  }

  setDks(profile: number, key: MatrixPos, slot: number, dks: DksConfig): Promise<void> {
    const args = new Uint8Array(25);
    args.set([profile, AdvancedCommand.Dks, key.row, key.col, slot, dks.shallowAct, dks.shallowDeact, dks.deepAct, dks.deepDeact]);
    encodeDksTail(dks, args, 9);
    return this.ok(AMC.SET_ADVANCE_MODE, args, 'DKS settings');
  }

  /** `target`: 0-11 half-axis (see GAMEPAD_AXES) or GAMEPAD_BUTTON_0 + n. */
  setGamepad(profile: number, key: MatrixPos, target: number): Promise<void> {
    return this.ok(AMC.SET_ADVANCE_MODE, [profile, AdvancedCommand.Gamepad, key.row, key.col, target], 'gamepad mapping');
  }

  setToggle(profile: number, key: MatrixPos): Promise<void> {
    return this.ok(AMC.SET_ADVANCE_MODE, [profile, AdvancedCommand.Toggle, key.row, key.col, 0], 'toggle mode');
  }

  clearAdvanced(profile: number, key: MatrixPos): Promise<void> {
    return this.ok(AMC.SET_ADVANCE_MODE, [profile, AdvancedCommand.Clear, key.row, key.col, 0], 'advanced mode reset');
  }

  /** `type` SocdType.None clears the slot. */
  setSocd(profile: number, slot: number, key1: MatrixPos, key2: MatrixPos, type: SocdType): Promise<void> {
    return this.ok(AMC.SET_SOCD, [profile, key1.row, key1.col, key2.row, key2.col, slot, type], 'SOCD pair');
  }

  /** Resets to firmware defaults and saves. */
  resetProfile(index: number): Promise<void> {
    return this.ok(AMC.RESET_PROFILE, [index], 'profile reset');
  }

  /** Persist the profile's RAM copy to EEPROM. */
  saveProfile(index: number): Promise<void> {
    return this.ok(AMC.SAVE_PROFILE, [index], 'profile save');
  }

  async getCurve(): Promise<CurvePoint[]> {
    const r = await this.cmd(AMC.GET_CURVE);
    return Array.from({ length: CURVE_POINTS }, (_, i) => ({ x: r[2 + i * 2], y: r[3 + i * 2] }));
  }

  /** Points must be ordered by x; x in 0.1 mm (0-40), y in 0-127. Saved immediately. */
  async setCurve(points: CurvePoint[]): Promise<void> {
    const r = await this.cmd(
      AMC.SET_CURVE,
      points.flatMap((p) => [p.x, p.y]),
    );
    if (r[2] !== 0) throw new HidError('keyboard rejected the curve');
  }

  async getGameControllerMode(): Promise<number> {
    return (await this.cmd(AMC.GET_GAME_CONTROLLER_MODE))[3];
  }

  /** Bits GC_MASK_XINPUT / GC_MASK_TYPING. Saved immediately. */
  async setGameControllerMode(mode: number): Promise<void> {
    await this.cmd(AMC.SET_GAME_CONTROLLER_MODE, [mode]);
  }

  async getRealtimeTravel(key: MatrixPos): Promise<RealtimeTravel> {
    const r = await this.cmd(AMC.GET_REALTIME_TRAVEL, [key.row, key.col]);
    if (r[2] !== 0) throw new HidError(`no travel data for key ${key.row},${key.col}`);
    return {
      travel: r[5],
      travelRaw: r[6],
      adc: r[7] | (r[8] << 8),
      zero: r[9] | (r[10] << 8),
      full: r[11] | (r[12] << 8),
      pressed: r[13] === 0x11,
    };
  }

  /** ZeroTravelManual starts a manual pass (hands off first); SaveAndExit ends one early. */
  calibrate(state: CalibrationState.ZeroTravelManual | CalibrationState.SaveAndExit): Promise<void> {
    return this.ok(AMC.CALIBRATE, [state], 'calibration command');
  }

  async getCalibrationStatus(): Promise<CalibrationStatus> {
    const r = await this.cmd(AMC.GET_CALIBRATE_STATE);
    const doneRows = Array.from({ length: this.rows }, (_, i) => r[4 + i * 3] | (r[5 + i * 3] << 8) | (r[6 + i * 3] << 16));
    return { calibrated: r[2], state: r[3], doneRows };
  }

  async getCalibratedValue(key: MatrixPos): Promise<CalibratedValue> {
    const r = await this.cmd(AMC.GET_CALIBRATED_VALUE, [key.row, key.col]);
    if (r[4] !== 0) throw new HidError(`no calibration for key ${key.row},${key.col}`);
    return { zero: r[5] | (r[6] << 8), full: r[7] | (r[8] << 8), scale: new DataView(r.buffer, r.byteOffset + 9, 4).getFloat32(0, true) };
  }
}
