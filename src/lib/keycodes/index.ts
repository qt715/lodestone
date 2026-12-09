import type { CustomKeycode } from '../device/layout';
import { hex } from '../hid/transport';
import { qmkKeycodes } from './generated';

export const TRANSPARENT = 0x0001;
export const KEYCHRON_FIRST = 0x7e00;
export const MACRO_FIRST = 0x7700;

const byValue = new Map(qmkKeycodes.map((entry) => [entry[0], entry]));
const byName = new Map<string, number>();
for (const [code, name, , label, ...aliases] of qmkKeycodes) {
  for (const spelling of [name, ...aliases]) byName.set(spelling.toUpperCase(), code);
  if (label && !byName.has(label.toUpperCase())) byName.set(label.toUpperCase(), code);
}

const short: Readonly<Record<number, string>> = {
  0x00: 'None',
  0x01: 'Trns',
  0x28: 'Enter',
  0x2a: 'Bksp',
  0x2c: 'Space',
  0x39: 'Caps',
  0x46: 'PrtSc',
  0x47: 'ScrLk',
  0x49: 'Ins',
  0x4b: 'PgUp',
  0x4c: 'Del',
  0x4e: 'PgDn',
  0x4f: '→',
  0x50: '←',
  0x51: '↓',
  0x52: '↑',
  0xa8: 'Mute',
  0xa9: 'Vol+',
  0xaa: 'Vol−',
  0xab: 'Next',
  0xac: 'Prev',
  0xae: 'Play',
  0xbd: 'Bri+',
  0xbe: 'Bri−',
  0xe0: 'LCtrl',
  0xe1: 'LShift',
  0xe2: 'LAlt',
  0xe3: 'LGui',
  0xe4: 'RCtrl',
  0xe5: 'RShift',
  0xe6: 'RAlt',
  0xe7: 'RGui',
  0x7820: 'RGB On/Off',
  0x7821: 'RGB Next',
  0x7822: 'RGB Prev',
  0x7823: 'Hue+',
  0x7824: 'Hue−',
  0x7825: 'Sat+',
  0x7826: 'Sat−',
  0x7827: 'Light+',
  0x7828: 'Light−',
  0x7829: 'Speed+',
  0x782a: 'Speed−',
};
for (const [code, label] of Object.entries(short)) byName.set(label.toUpperCase(), Number(code));

const layerBases = { TO: 0x5200, MO: 0x5220, DF: 0x5240, TG: 0x5260, OSL: 0x5280, TT: 0x52c0, PDF: 0x52e0 } as const;
export type LayerFunction = keyof typeof layerBases;
export const layerFunctions = Object.keys(layerBases) as LayerFunction[];
export const modifierBits = { Ctrl: 1, Shift: 2, Alt: 4, GUI: 8 } as const;
const modifierNames = ['CTL', 'SFT', 'ALT', 'GUI'];
const chordAliases: Readonly<Record<string, number>> = {
  C: 1,
  S: 2,
  A: 4,
  G: 8,
  LCA: 5,
  LSA: 6,
  LSG: 10,
  RSG: 26,
  SGUI: 10,
  C_S: 3,
  LCS: 3,
  LCAG: 13,
  MEH: 7,
  HYPR: 15,
};

export type CompositeKeycode =
  | { kind: LayerFunction; layer: number }
  | { kind: 'LT'; layer: number; key: number }
  | { kind: 'LM'; layer: number; mods: number }
  | { kind: 'MT' | 'MODS'; mods: number; key: number }
  | { kind: 'OSM'; mods: number };

export function decodeComposite(code: number): CompositeKeycode | undefined {
  if (code >= 0x0100 && code <= 0x1fff) return { kind: 'MODS', mods: code >> 8, key: code & 0xff };
  if (code >= 0x2000 && code <= 0x3fff) return { kind: 'MT', mods: (code >> 8) & 0x1f, key: code & 0xff };
  if (code >= 0x4000 && code <= 0x4fff) return { kind: 'LT', layer: (code >> 8) & 0xf, key: code & 0xff };
  if (code >= 0x5000 && code <= 0x51ff) return { kind: 'LM', layer: (code >> 5) & 0xf, mods: code & 0x1f };
  if (code >= 0x52a0 && code <= 0x52bf) return { kind: 'OSM', mods: code & 0x1f };
  for (const kind of layerFunctions) {
    if ((code & 0xffe0) === layerBases[kind]) return { kind, layer: code & 0x1f };
  }
}

export function encodeComposite(action: CompositeKeycode): number | undefined {
  const fits = (value: number, max: number) => Number.isInteger(value) && value >= 0 && value <= max;
  if ('mods' in action && (!fits(action.mods, 31) || !(action.mods & 0xf))) return;
  if ('key' in action && !fits(action.key, 0xff)) return;
  if ('layer' in action && !fits(action.layer, action.kind === 'LT' || action.kind === 'LM' ? 15 : 31)) return;
  switch (action.kind) {
    case 'MODS':
      return (action.mods << 8) | action.key;
    case 'MT':
      return 0x2000 | (action.mods << 8) | action.key;
    case 'LT':
      return 0x4000 | (action.layer << 8) | action.key;
    case 'LM':
      return 0x5000 | (action.layer << 5) | action.mods;
    case 'OSM':
      return 0x52a0 | action.mods;
    default:
      return layerBases[action.kind] | action.layer;
  }
}

function modLabel(mods: number): string {
  const side = mods & 0x10 ? 'R' : 'L';
  return modifierNames.flatMap((name, index) => (mods & (1 << index) ? [side + name] : [])).join('+') || '0';
}

export function keycodeLabel(code: number, custom?: readonly CustomKeycode[]): string {
  const customEntry = custom?.[code - KEYCHRON_FIRST];
  if (customEntry) return customEntry.shortName || customEntry.name;
  if (code >= MACRO_FIRST && code < MACRO_FIRST + 128) return `M${code - MACRO_FIRST}`;
  const action = decodeComposite(code);
  if (action) {
    switch (action.kind) {
      case 'LT':
        return `LT${action.layer}(${keycodeLabel(action.key)})`;
      case 'LM':
        return `LM${action.layer}(${modLabel(action.mods)})`;
      case 'MT':
        return `MT(${modLabel(action.mods)},${keycodeLabel(action.key)})`;
      case 'MODS':
        return `${modLabel(action.mods)}(${keycodeLabel(action.key)})`;
      case 'OSM':
        return `OSM(${modLabel(action.mods)})`;
      default:
        return `${action.kind}(${action.layer})`;
    }
  }
  const entry = byValue.get(code);
  return short[code] ?? (entry?.[3] || entry?.[4] || entry?.[1] || `0x${hex(code, 4)}`);
}

function parseModifiers(input: string): number | undefined {
  if (/^(?:0X[0-9A-F]+|\d+)$/.test(input)) return Number(input);
  let mods = 0;
  let side: number | undefined;
  for (const spelling of input.split(/[|+]/).map((part) => part.trim().replace(/^MOD_/, ''))) {
    const match = /^([LR])(CTL|CTRL|SFT|SHIFT|ALT|GUI|WIN|CMD|OPT)$/.exec(spelling);
    if (!match) return;
    const bit = /CTL|CTRL/.test(match[2]) ? 1 : /SFT|SHIFT/.test(match[2]) ? 2 : /ALT|OPT/.test(match[2]) ? 4 : 8;
    const right = match[1] === 'R' ? 16 : 0;
    if (side !== undefined && right !== side) return;
    side = right;
    mods |= bit;
  }
  return mods | (side ?? 0);
}

export function parseKeycode(input: string, custom?: readonly CustomKeycode[]): number | undefined {
  const text = input.trim().toUpperCase();
  if (/^0X[\dA-F]{1,4}$/.test(text)) return Number(text);
  const customIndex = custom?.findIndex(({ name, title, shortName }) =>
    [name, title, shortName].some((value) => value.toUpperCase() === text),
  );
  if (customIndex !== undefined && customIndex >= 0) return KEYCHRON_FIRST + customIndex;
  const direct = byName.get(text);
  if (direct !== undefined) return direct;
  const macro = /^M(\d{1,3})$/.exec(text);
  if (macro && Number(macro[1]) < 128) return MACRO_FIRST + Number(macro[1]);

  const call = /^([A-Z][A-Z0-9_+|]*)\s*\((.*)\)$/.exec(text);
  if (!call) return;
  const [, name, args] = call;
  const divide = args.indexOf(',');
  const first = (divide === -1 ? args : args.slice(0, divide)).trim();
  const second = divide === -1 ? undefined : args.slice(divide + 1).trim();
  const layer = /^\d+$/.test(first) ? Number(first) : NaN;
  const suffix = /^(LT|LM)(\d+)$/.exec(name);
  if (suffix) {
    const target = Number(suffix[2]);
    return suffix[1] === 'LT'
      ? encodeComposite({ kind: 'LT', layer: target, key: parseKeycode(args, custom) ?? NaN })
      : encodeComposite({ kind: 'LM', layer: target, mods: parseModifiers(args) ?? NaN });
  }
  if (name === 'LT' && second !== undefined) return encodeComposite({ kind: 'LT', layer, key: parseKeycode(second, custom) ?? NaN });
  if (name === 'LM' && second !== undefined) return encodeComposite({ kind: 'LM', layer, mods: parseModifiers(second) ?? NaN });
  if (name === 'MT' && second !== undefined)
    return encodeComposite({ kind: 'MT', mods: parseModifiers(first) ?? NaN, key: parseKeycode(second, custom) ?? NaN });
  if (name === 'OSM' && second === undefined) return encodeComposite({ kind: 'OSM', mods: parseModifiers(first) ?? NaN });
  if (layerFunctions.includes(name as LayerFunction) && second === undefined)
    return encodeComposite({ kind: name as LayerFunction, layer });
  const tap = /^([LR](?:CTL|SFT|ALT|GUI))_T$/.exec(name);
  const mods = chordAliases[name] ?? parseModifiers(tap?.[1] ?? name);
  if (mods === undefined) return;
  const key = parseKeycode(args, custom);
  if (key === undefined) return;
  if (key < 0x100) return encodeComposite({ kind: tap ? 'MT' : 'MODS', mods, key });
  if (tap) return;
  const nested = decodeComposite(key);
  if (nested?.kind !== 'MODS' || (nested.mods & 16) !== (mods & 16)) return;
  return encodeComposite({ kind: 'MODS', mods: nested.mods | mods, key: nested.key });
}

export const categories = ['Basic', 'Modifiers', 'Media & System', 'Mouse', 'Layers', 'Lighting', 'Keychron', 'Special'] as const;
export type Category = (typeof categories)[number];
export interface KeycodeOption {
  code: number;
  name: string;
  label: string;
  aliases: readonly string[];
  category: Category;
}

function pickerCategory(code: number, group: string): Category | undefined {
  switch (group) {
    case 'basic':
    case 'internal':
      return 'Basic';
    case 'modifiers':
      return 'Modifiers';
    case 'media':
    case 'system':
      return 'Media & System';
    case 'mouse':
      return 'Mouse';
    case 'underglow':
      // Keychron routes the legacy lighting actions to RGB matrix, but does not build standalone effects.
      return code <= 0x782a ? 'Lighting' : undefined;
    case 'rgb_matrix':
      return 'Lighting';
    case 'macro':
      return code < MACRO_FIRST + 16 ? 'Special' : undefined;
    case 'magic':
    case 'joystick':
      return 'Special';
    // Include core quantum controls, not feature-gated functions whose handlers are absent.
    case 'quantum':
      return [0x7c00, 0x7c01, 0x7c02, 0x7c03, 0x7c16].includes(code) ? 'Special' : undefined;
  }
}

const pickerOptions = qmkKeycodes.flatMap(([code, name, group, label, ...aliases]): KeycodeOption[] => {
  const category = pickerCategory(code, group);
  return category ? [{ code, name, label: label || keycodeLabel(code), aliases, category }] : [];
});

export function keycodeOptions(custom?: readonly CustomKeycode[]): readonly KeycodeOption[] {
  if (!custom?.length) return pickerOptions;
  return [
    ...pickerOptions,
    ...custom.map(({ name, title, shortName, category }, i): KeycodeOption => ({
      code: KEYCHRON_FIRST + i,
      name,
      label: shortName || name,
      aliases: [title, `QK_KB_${i}`],
      category: category ?? 'Keychron',
    })),
  ];
}
