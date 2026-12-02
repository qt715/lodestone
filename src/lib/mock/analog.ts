import {
  AMC,
  AMC_EXT_BOOTLOADER_JUMP,
  AMC_EXT_CONTINUOUS_RAPID_TRIGGER,
  AdvancedCommand,
  AdvancedMode,
  BasicMode,
  CalibrationState,
  FULL_TRAVEL,
  KC_ANALOG_MATRIX,
  PROFILE_NAME_LEN,
  decodeProfile,
  emptyDks,
  encodeProfile,
  type CurvePoint,
  type KeyConfig,
  type Profile,
} from '../protocol/analog';
import type { MockKeyboard } from './keyboard';

const PROFILE_COUNT = 3;
const DKS_COUNT = 20;
const SOCD_COUNT = 20;
const GLOBAL_MODES = [BasicMode.Regular, BasicMode.Rapid, BasicMode.Rapid];
const DEFAULT_CURVE: CurvePoint[] = [
  { x: 0, y: 0 },
  { x: 10, y: 31 },
  { x: 30, y: 95 },
  { x: 40, y: 127 },
];

const blankKey = (): KeyConfig => ({
  mode: BasicMode.Global,
  actuation: 0,
  rtPress: 0,
  rtRelease: 0,
  advanced: AdvancedMode.None,
  advancedData: 0,
});

function defaultProfile(index: number, rows: number, cols: number): Profile {
  return {
    global: { ...blankKey(), mode: GLOBAL_MODES[index], actuation: 20, rtPress: 4, rtRelease: 4 },
    keys: Array.from({ length: rows }, () => Array.from({ length: cols }, blankKey)),
    dks: Array.from({ length: DKS_COUNT }, emptyDks),
    socd: Array.from({ length: SOCD_COUNT }, () => ({ key1: { row: 0, col: 0 }, key2: { row: 0, col: 0 }, type: 0 })),
    name: '',
    crc16: 0,
  };
}

/** Demo motion so the live views have something to show: WASD and space being played. */
function simulatedTravel(row: number, col: number, now: number): number {
  const phase: Record<string, number> = { '2,2': 0, '3,1': 1.3, '3,2': 2.1, '3,3': 3.4, '5,6': 4.2 };
  const p = phase[`${row},${col}`];
  if (p === undefined) return 0;
  const v = Math.sin(now / 420 + p) * 0.5 + Math.sin(now / 157 + p * 2) * 0.5;
  return Math.max(0, Math.min(FULL_TRAVEL, Math.round(v * FULL_TRAVEL)));
}

export function installAnalog(kb: MockKeyboard): void {
  const { rows, cols } = kb.definition;
  const ram = Array.from({ length: PROFILE_COUNT }, (_, i) => defaultProfile(i, rows, cols));
  const saved = ram.map((p) => structuredClone(p));
  let current = 0;
  let curve = DEFAULT_CURVE.map((p) => ({ ...p }));
  let gcMode = 0;
  let calibState = CalibrationState.Off;
  let calibrated = 0x03;
  let calibStart = 0;
  const calib = Array.from({ length: rows }, (_, r) =>
    Array.from({ length: cols }, (_, c) => (kb.hasKey(r, c) ? { zero: 3050 + ((r * 7 + c * 13) % 90), full: 0 } : { zero: 0, full: 0 })),
  );
  for (const row of calib) for (const v of row) v.full = v.zero ? v.zero - 920 : 0;
  const size = encodeProfile(ram[0], rows, cols).length;
  const present: [number, number][] = [];
  for (let r = 0; r < rows; r++) for (let c = 0; c < cols; c++) if (kb.hasKey(r, c)) present.push([r, c]);

  /** Manual full-travel pass: the demo "presses" ~12 keys per second so the wizard can finish. */
  const calibDone = (r: number, c: number) => {
    const i = present.findIndex(([pr, pc]) => pr === r && pc === c);
    return i >= 0 && i < (performance.now() - calibStart) / 80;
  };
  const tickCalibration = () => {
    if (calibState === CalibrationState.FullTravelManual && present.every(([r, c]) => calibDone(r, c))) {
      calibState = CalibrationState.Off;
      calibrated |= 0x02;
    }
  };

  kb.on(KC_ANALOG_MATRIX, (d) => {
    const ok = (success: boolean) => {
      d[2] = success ? 0 : 1;
      return d;
    };
    switch (d[1]) {
      case AMC.GET_VERSION:
        d[2] = 0x04;
        d[3] = AMC_EXT_CONTINUOUS_RAPID_TRIGGER | AMC_EXT_BOOTLOADER_JUMP;
        return d;
      case AMC.GET_PROFILES_INFO:
        d.set([current, PROFILE_COUNT, size & 0xff, size >> 8, DKS_COUNT, SOCD_COUNT], 2);
        return d;
      case AMC.SELECT_PROFILE:
        if (d[2] >= PROFILE_COUNT) return ok(false);
        current = d[2];
        return ok(true);
      case AMC.GET_PROFILE_RAW: {
        const [index, off, n] = [d[2], d[3] | (d[4] << 8), d[5]];
        if (index >= PROFILE_COUNT || off + n > size) {
          d[2] = 1;
          return d;
        }
        d.fill(0, 6);
        d.set(encodeProfile(ram[index], rows, cols).subarray(off, off + n), 6);
        return d;
      }
      case AMC.SET_PROFILE_NAME: {
        const [index, len] = [d[2], d[3]];
        if (index >= PROFILE_COUNT || len > 28) return ok(false);
        ram[index].name = new TextDecoder().decode(d.subarray(4, 4 + len)).slice(0, PROFILE_NAME_LEN);
        return ok(true);
      }
      case AMC.SET_TRAVEL: {
        const [index, mode, act, sens, rls, global] = d.subarray(2, 8);
        if (index >= PROFILE_COUNT || mode > BasicMode.RapidContinuous || act > 39 || (global && mode === BasicMode.Global))
          return ok(false);
        const apply = (k: KeyConfig) => Object.assign(k, { mode, actuation: act, rtPress: sens, rtRelease: rls });
        if (global) apply(ram[index].global);
        else
          for (let r = 0; r < rows; r++) {
            const mask = d[8 + r * 3] | (d[9 + r * 3] << 8) | (d[10 + r * 3] << 16);
            for (let c = 0; c < cols; c++) if (mask & (1 << c)) apply(ram[index].keys[r][c]);
          }
        return ok(true);
      }
      case AMC.SET_ADVANCE_MODE: {
        const [index, cmd, row, col, slot] = d.subarray(2, 7);
        if (index >= PROFILE_COUNT || row >= rows || col >= cols) return ok(false);
        const key = ram[index].keys[row][col];
        switch (cmd) {
          case AdvancedCommand.Clear:
            Object.assign(key, { advanced: AdvancedMode.None, advancedData: 0 });
            return ok(true);
          case AdvancedCommand.Dks: {
            if (slot >= DKS_COUNT) return ok(false);
            // Reuse the codec: lay the request out as a stored okmc_config_t and decode it.
            const raw = encodeProfile(ram[index], rows, cols);
            const o = 4 * (rows * cols + 1) + slot * 19;
            raw[o] = (d[7] & 0x3f) | ((d[8] & 0x3) << 6);
            raw[o + 1] = (d[8] >> 2) | ((d[9] & 0xf) << 4);
            raw[o + 2] = (d[9] >> 4) | (d[10] << 2);
            raw.set(d.subarray(11, 27), o + 3);
            ram[index].dks[slot] = decodeProfile(raw, rows, cols, DKS_COUNT, SOCD_COUNT).dks[slot];
            Object.assign(key, { advanced: AdvancedMode.Dks, advancedData: slot });
            return ok(true);
          }
          case AdvancedCommand.Gamepad:
            if (slot >= 13 + 32) return ok(false);
            Object.assign(key, { advanced: AdvancedMode.Gamepad, advancedData: slot });
            return ok(true);
          case AdvancedCommand.Toggle:
            Object.assign(key, { advanced: AdvancedMode.Toggle, advancedData: 0 });
            return ok(true);
          default:
            return ok(false);
        }
      }
      case AMC.SET_SOCD: {
        const [index, r1, c1, r2, c2, slot, type] = d.subarray(2, 9);
        if (index >= PROFILE_COUNT || r1 >= rows || r2 >= rows || c1 >= cols || c2 >= cols || slot >= SOCD_COUNT || type > 6)
          return ok(false);
        if (type && r1 === r2 && c1 === c2) return ok(false);
        ram[index].socd[slot] = type
          ? { key1: { row: r1, col: c1 }, key2: { row: r2, col: c2 }, type }
          : { key1: { row: 0, col: 0 }, key2: { row: 0, col: 0 }, type: 0 };
        return ok(true);
      }
      case AMC.RESET_PROFILE:
        if (d[2] >= PROFILE_COUNT) return ok(false);
        ram[d[2]] = defaultProfile(d[2], rows, cols);
        saved[d[2]] = structuredClone(ram[d[2]]);
        return ok(true);
      case AMC.SAVE_PROFILE:
        if (d[2] >= PROFILE_COUNT) return ok(false);
        saved[d[2]] = structuredClone(ram[d[2]]);
        return ok(true);
      case AMC.GET_CURVE:
        curve.forEach((p, i) => d.set([p.x, p.y], 2 + i * 2));
        return d;
      case AMC.SET_CURVE: {
        const pts = Array.from({ length: 4 }, (_, i) => ({ x: d[2 + i * 2], y: d[3 + i * 2] }));
        if (pts.some((p, i) => i > 0 && p.x < pts[i - 1].x)) return ok(false);
        curve = pts;
        return ok(true);
      }
      case AMC.GET_GAME_CONTROLLER_MODE:
        d[3] = gcMode;
        return ok(true);
      case AMC.SET_GAME_CONTROLLER_MODE:
        gcMode = d[2];
        return d;
      case AMC.GET_REALTIME_TRAVEL: {
        const [row, col] = [d[2], d[3]];
        if (row >= rows || col >= cols) return ok(false);
        const travel = kb.travel[row][col] || simulatedTravel(row, col, performance.now());
        const { zero, full } = calib[row][col];
        const adc = Math.round(zero + 20 - ((zero - full) * travel) / FULL_TRAVEL);
        const resolved = ram[current].keys[row][col].actuation || ram[current].global.actuation;
        d.set(
          [
            0,
            row,
            col,
            travel,
            travel * 6,
            adc & 0xff,
            adc >> 8,
            zero & 0xff,
            zero >> 8,
            full & 0xff,
            full >> 8,
            travel >= resolved ? 0x11 : 0x10,
          ],
          2,
        );
        return d;
      }
      case AMC.CALIBRATE:
        if (d[2] === CalibrationState.ZeroTravelManual) {
          calibState = CalibrationState.FullTravelManual;
          calibStart = performance.now();
          return ok(true);
        }
        if (d[2] === CalibrationState.SaveAndExit) {
          calibState = CalibrationState.Off;
          return ok(true);
        }
        return ok(false);
      case AMC.GET_CALIBRATE_STATE: {
        tickCalibration();
        d[2] = calibrated;
        d[3] = calibState;
        for (let r = 0; r < rows; r++) {
          let mask = 0;
          if (calibState === CalibrationState.FullTravelManual) for (let c = 0; c < cols; c++) if (calibDone(r, c)) mask |= 1 << c;
          d.set([mask & 0xff, (mask >> 8) & 0xff, mask >> 16], 4 + r * 3);
        }
        return d;
      }
      case AMC.GET_CALIBRATED_VALUE: {
        const [row, col] = [d[2], d[3]];
        if (row >= rows || col >= cols) {
          d[4] = 1;
          return d;
        }
        const { zero, full } = calib[row][col];
        d[4] = 0;
        d.set([zero & 0xff, zero >> 8, full & 0xff, full >> 8], 5);
        new DataView(d.buffer).setFloat32(9, zero ? 1.2 : 1, true);
        return d;
      }
      default:
        // analog_matrix_rx has no default case: unknown sub-commands come back as the request.
        return d;
    }
  });
}
