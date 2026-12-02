/**
 * Pure helpers for the Advanced keys panel: DKS slot allocation and travel rules, SOCD slots,
 * gamepad target names and the analog curve. Behaviour notes cite the firmware sources in
 * keyboards/keychron/common/analog_matrix/ (action_okmc.c, action_socd.c, action_xinput.c, action_joystick.c).
 */
import {
  AdvancedMode,
  CURVE_POINTS,
  FULL_TRAVEL,
  GAMEPAD_AXES,
  GAMEPAD_BUTTON_0,
  SocdType,
  emptyDks,
  type CurvePoint,
  type DksAction,
  type DksConfig,
  type MatrixPos,
  type Profile,
  type SocdConfig,
} from '../../protocol/analog';

// ---- DKS (okmc) -----------------------------------------------------------------------------

/**
 * Action nibble values. report_action() walks bits 0..2 in order and sends release, press, release
 * with a report (and 1 ms) between steps, so a tap ends released and a re-press is release + tap.
 */
export const DksAct = {
  None: 0b000,
  Release: 0b001,
  Press: 0b010,
  Tap: 0b110,
  RePress: 0b111,
} as const;

/** Click order of an event cell, like Wooting's DKS editor. */
export const DKS_CYCLE = [DksAct.None, DksAct.Press, DksAct.Tap, DksAct.RePress, DksAct.Release] as const;

export const DKS_ACT_INFO: Record<number, { label: string; help: string }> = {
  [DksAct.None]: { label: 'None', help: 'Nothing happens at this point' },
  [DksAct.Press]: { label: 'Press', help: 'Press and hold until a later release, or until the key comes fully up' },
  [DksAct.Tap]: { label: 'Tap', help: 'Press and release right away (releases the keycode if it is already held)' },
  [DksAct.RePress]: { label: 'Re-tap', help: 'Release if held, then press and release: always a fresh keystroke' },
  [DksAct.Release]: { label: 'Release', help: 'Release the keycode if it is held' },
};

export function nextDksAct(current: number, step: 1 | -1 = 1): number {
  const i = DKS_CYCLE.indexOf(current as (typeof DKS_CYCLE)[number]);
  // Values Keychron Launcher never writes (e.g. 0b011) restart the cycle instead of trapping the cell.
  if (i < 0) return DKS_CYCLE[step === 1 ? 1 : 0];
  return DKS_CYCLE[(i + step + DKS_CYCLE.length) % DKS_CYCLE.length];
}

/** Events in the order a full press passes them; fields of DksAction and of the travel config. */
export const DKS_EVENTS = ['shallowAct', 'deepAct', 'deepDeact', 'shallowDeact'] as const satisfies readonly (keyof DksAction)[];
export type DksEvent = (typeof DKS_EVENTS)[number];

/**
 * Hold state of one keycode around each event column: `before[i]` is whether it is held when event i
 * fires, `after[i]` once that event's action ran. The shallow release is the key coming fully up, after
 * which shallow_deactuate() releases every keycode (release_okmc_keys), whatever its action was.
 */
export function dksHoldSpans(action: DksAction): { before: boolean[]; after: boolean[] } {
  const before: boolean[] = [];
  const after: boolean[] = [];
  let held = false;
  for (const ev of DKS_EVENTS) {
    before.push(held);
    const a = action[ev];
    if (a === DksAct.Press) held = true;
    else if (a & 0b101) held = false; // any release step, including the trailing one of tap/re-press
    after.push(ev === 'shallowDeact' ? false : held);
  }
  return { before, after };
}

/**
 * okmc_action() only behaves when the points are ordered:
 * - the key releases at travel < min(shallow release, shallow act - 1); with shallow act 1 that is
 *   travel < 0, so the binding would never release: shallow act starts at 2, shallow release at 1;
 * - deep release must sit above the shallow release and below the deep press, or the deep-release
 *   state is skipped or never entered.
 */
export const DKS_LIMITS = { min: 1, max: FULL_TRAVEL } as const;

export function normalizeDksTravel<T extends Pick<DksConfig, DksEvent>>(t: T, changed: DksEvent): T {
  const r = { ...t };
  const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, Math.round(v)));
  // The changed point keeps its value where possible; the others move out of its way.
  switch (changed) {
    case 'shallowAct':
      r.shallowAct = clamp(r.shallowAct, 2, FULL_TRAVEL - 1);
      r.deepAct = clamp(r.deepAct, r.shallowAct + 1, FULL_TRAVEL);
      r.shallowDeact = clamp(r.shallowDeact, 1, r.shallowAct - 1);
      r.deepDeact = clamp(r.deepDeact, r.shallowDeact, r.deepAct - 1);
      break;
    case 'deepAct':
      r.deepAct = clamp(r.deepAct, 3, FULL_TRAVEL);
      r.shallowAct = clamp(r.shallowAct, 2, r.deepAct - 1);
      r.shallowDeact = clamp(r.shallowDeact, 1, r.shallowAct - 1);
      r.deepDeact = clamp(r.deepDeact, r.shallowDeact, r.deepAct - 1);
      break;
    case 'shallowDeact':
      r.shallowDeact = clamp(r.shallowDeact, 1, FULL_TRAVEL - 3);
      r.shallowAct = clamp(r.shallowAct, r.shallowDeact + 1, FULL_TRAVEL - 1);
      r.deepAct = clamp(r.deepAct, r.shallowAct + 1, FULL_TRAVEL);
      r.deepDeact = clamp(r.deepDeact, r.shallowDeact, r.deepAct - 1);
      break;
    case 'deepDeact':
      r.deepDeact = clamp(r.deepDeact, 1, FULL_TRAVEL - 1);
      r.deepAct = clamp(r.deepAct, Math.max(3, r.deepDeact + 1), FULL_TRAVEL);
      r.shallowDeact = clamp(r.shallowDeact, 1, Math.min(r.deepDeact, r.deepAct - 2));
      r.shallowAct = clamp(r.shallowAct, r.shallowDeact + 1, r.deepAct - 1);
      break;
  }
  return r;
}

/** A new binding: 1.5 mm / 3.6 mm (Wooting's defaults); rows get actions once they get a keycode. */
export function newDks(): DksConfig {
  return { ...emptyDks(), shallowAct: 15, shallowDeact: 12, deepAct: 36, deepDeact: 33 };
}

/** report_action() only sends basic keycodes (KC_A..KC_EXSEL) and modifiers (KC_LCTL..KC_RGUI). */
export function isDksKeycode(kc: number): boolean {
  return (kc >= 0x04 && kc <= 0xa4) || (kc >= 0xe0 && kc <= 0xe7);
}

/**
 * DKS slot for a key: its own when it already is a DKS key, else the first slot no DKS key of the
 * profile points at. null when all slots are taken. Slots of keys switched to another mode are free:
 * the firmware never reads a slot that no key references.
 */
export function dksSlotFor(profile: Profile, key: MatrixPos, slotCount = profile.dks.length): number | null {
  const own = profile.keys[key.row]?.[key.col];
  if (own?.advanced === AdvancedMode.Dks && own.advancedData < slotCount) return own.advancedData;
  const used = new Set<number>();
  for (const row of profile.keys) for (const k of row) if (k.advanced === AdvancedMode.Dks) used.add(k.advancedData);
  for (let i = 0; i < slotCount; i++) if (!used.has(i)) return i;
  return null;
}

// ---- SOCD -----------------------------------------------------------------------------------

export const SOCD_TYPES: { type: SocdType; label: string; help: string }[] = [
  {
    type: SocdType.LastKeystroke,
    label: 'Last keystroke',
    help: 'The key pressed most recently wins. Letting go of it brings the other key back if it is still held (snap tap).',
  },
  {
    type: SocdType.DeeperTravel,
    label: 'Deeper travel',
    help: 'The key pressed further down wins. When both are bottomed out (past 3.8 mm) both register.',
  },
  {
    type: SocdType.DeeperTravelSingle,
    label: 'Deeper travel, single',
    help: 'The key pressed further down wins. When both are bottomed out (past 3.8 mm) the key that went down first stays the only one.',
  },
  { type: SocdType.Key1, label: 'Key 1 priority', help: 'While both are held, only key 1 registers.' },
  { type: SocdType.Key2, label: 'Key 2 priority', help: 'While both are held, only key 2 registers.' },
  { type: SocdType.Neutral, label: 'Neutral', help: 'While both are held, neither registers.' },
];

export interface SocdPair extends SocdConfig {
  slot: number;
}

export function socdPairs(profile: Profile): SocdPair[] {
  return profile.socd.flatMap((s, slot) => (s.type === SocdType.None ? [] : [{ ...s, slot }]));
}

export function freeSocdSlot(profile: Profile): number | null {
  const i = profile.socd.findIndex((s) => s.type === SocdType.None);
  return i < 0 ? null : i;
}

// ---- Gamepad --------------------------------------------------------------------------------

/** keyboards/keychron/k2_he/config.h: JOYSTICK_BUTTON_COUNT 16; register_joystick_button() drops higher ones. */
export const GAMEPAD_BUTTONS = 16;

/** action_xinput.c xinput_buttons_map: joystick button n -> XInput button. */
const XINPUT_BUTTONS = [
  'A',
  'B',
  'X',
  'Y',
  'LB',
  'RB',
  'Back',
  'Start',
  'LS click',
  'RS click',
  'D-pad up',
  'D-pad down',
  'D-pad left',
  'D-pad right',
  'Guide',
  null,
];

/** XInput names of the half-axes; Z drives the triggers (without the curve) and RZ is not reported. */
const XINPUT_AXES = [
  'Left stick ←',
  'Left stick →',
  'Left stick ↓',
  'Left stick ↑',
  'Left trigger',
  'Right trigger',
  'Right stick ←',
  'Right stick →',
  'Right stick ↓',
  'Right stick ↑',
  null,
  null,
];

export interface GamepadTarget {
  target: number;
  label: string;
  /** Not reported in the given output mode; `note` says why. */
  inactive: boolean;
  note?: string;
}

export function gamepadTarget(target: number, xinput: boolean): GamepadTarget {
  if (target < GAMEPAD_AXES.length) {
    const x = XINPUT_AXES[target];
    if (!xinput) return { target, label: `Axis ${GAMEPAD_AXES[target]}`, inactive: false };
    return x
      ? { target, label: x, inactive: false }
      : { target, label: `Axis ${GAMEPAD_AXES[target]}`, inactive: true, note: 'DirectInput only' };
  }
  const n = target - GAMEPAD_BUTTON_0;
  if (n < 0) return { target, label: `Target ${target}`, inactive: true, note: 'the keyboard ignores it' };
  if (n >= GAMEPAD_BUTTONS) return { target, label: `Button ${n + 1}`, inactive: true, note: 'not reported by this keyboard' };
  const x = xinput ? XINPUT_BUTTONS[n] : undefined;
  if (x === null) return { target, label: `Button ${n + 1}`, inactive: true, note: 'no XInput equivalent' };
  return { target, label: x ?? `Button ${n + 1}`, inactive: false };
}

/** Short keycap tag. */
export function gamepadTag(target: number, xinput: boolean): string {
  if (target < GAMEPAD_AXES.length) {
    if (xinput && (target === 4 || target === 5)) return target === 4 ? 'LT' : 'RT';
    const name = GAMEPAD_AXES[target].split(' ');
    const dir = { left: '←', right: '→', down: '↓', up: '↑' }[name[1]] ?? name[1];
    if (xinput && target < 10) return `${target < 4 ? 'L' : 'R'}${dir}`;
    return `${name[0]}${dir}`;
  }
  const n = target - GAMEPAD_BUTTON_0;
  if (xinput && n >= 0 && n < 4) return XINPUT_BUTTONS[n] as string;
  return `B${n + 1}`;
}

// ---- Curve ----------------------------------------------------------------------------------

export const CURVE_Y_MAX = 127;

/** Move point i, keeping x non-decreasing (game_controller_set_curve requires it) and inside the ranges. */
export function moveCurvePoint(points: CurvePoint[], i: number, x: number, y: number): CurvePoint[] {
  const lo = i > 0 ? points[i - 1].x : 0;
  const hi = i < CURVE_POINTS - 1 ? points[i + 1].x : FULL_TRAVEL;
  const next = points.map((p) => ({ ...p }));
  next[i] = { x: Math.min(hi, Math.max(lo, Math.round(x))), y: Math.min(CURVE_Y_MAX, Math.max(0, Math.round(y))) };
  return next;
}

/**
 * The response as the firmware computes it: 0 up to the first point's travel, then straight segments,
 * then flat at the last point's output (travel_to_joystick_axis / travel_to_xinput_value).
 * Returned as polyline vertices in (travel, output).
 */
export function curveOutline(points: CurvePoint[]): CurvePoint[] {
  const [p0] = points;
  const out: CurvePoint[] = [
    { x: 0, y: 0 },
    { x: p0.x, y: 0 },
  ];
  for (const p of points) out.push({ x: p.x, y: p.y });
  out.push({ x: FULL_TRAVEL, y: points[points.length - 1].y });
  return out;
}

export const CURVE_PRESETS: { name: string; points: CurvePoint[] }[] = [
  {
    name: 'Linear',
    points: [
      { x: 0, y: 0 },
      { x: 10, y: 31 },
      { x: 30, y: 95 },
      { x: 40, y: 127 },
    ],
  },
  {
    name: 'Quick',
    points: [
      { x: 2, y: 20 },
      { x: 8, y: 80 },
      { x: 18, y: 118 },
      { x: 28, y: 127 },
    ],
  },
  {
    name: 'Precise',
    points: [
      { x: 3, y: 0 },
      { x: 20, y: 25 },
      { x: 32, y: 80 },
      { x: 38, y: 127 },
    ],
  },
];
