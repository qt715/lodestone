import { REPORT_SIZE } from '../../hid/transport';
import { VIA_CHANNEL, type HSV } from '../../protocol/rgb';
import { compileShowIf, type Condition } from './show-if';

interface Node {
  label: string;
  when?: Condition;
}

export interface Menu extends Node {
  kind: 'menu';
  children: MenuNode[];
}

export type Control = Node & {
  id: string;
  channel: number;
  valueId: number;
  address: number[];
} & (
    | { kind: 'range'; min: number; max: number }
    | { kind: 'dropdown'; options: { label: string; value: number }[] }
    | { kind: 'toggle'; off: number; on: number }
    | { kind: 'color' | 'keycode' }
  );
export type MenuNode = Menu | Control;
export type MenuValue = number | HSV;

const rgbMatrixEffects = [
  'All Off',
  'Solid Color',
  'Alphas Mods',
  'Gradient Up/Down',
  'Gradient Left/Right',
  'Breathing',
  'Band Sat.',
  'Band Val.',
  'Pinwheel Sat.',
  'Pinwheel Val.',
  'Spiral Sat.',
  'Spiral Val.',
  'Cycle All',
  'Cycle Left/Right',
  'Cycle Up/Down',
  'Rainbow Moving Chevron',
  'Cycle Out/In',
  'Cycle Out/In Dual',
  'Cycle Pinwheel',
  'Cycle Spiral',
  'Dual Beacon',
  'Rainbow Beacon',
  'Rainbow Pinwheels',
  'Raindrops',
  'Jellybean Raindrops',
  'Hue Breathing',
  'Hue Pendulum',
  'Hue Wave',
  'Pixel Rain',
  'Pixel Flow',
  'Pixel Fractal',
  'Typing Heatmap',
  'Digital Rain',
  'Solid Reactive Simple',
  'Solid Reactive',
  'Solid Reactive Wide',
  'Solid Reactive Multi Wide',
  'Solid Reactive Cross',
  'Solid Reactive Multi Cross',
  'Solid Reactive Nexus',
  'Solid Reactive Multi Nexus',
  'Splash',
  'Multi Splash',
  'Solid Splash',
  'Solid Multi Splash',
];
const rgbLightEffects = [
  'All Off',
  'Solid Color',
  ...['Breathing', 'Rainbow Mood', 'Rainbow Swirl', 'Snake', 'Knight'].flatMap((label, i) =>
    Array.from({ length: [4, 3, 6, 6, 3][i] }, (_, n) => `${label} ${n + 1}`),
  ),
  'Christmas',
  ...Array.from({ length: 10 }, (_, n) => `Gradient ${n + 1}`),
  'RGB Test',
  'Alternating',
  ...Array.from({ length: 6 }, (_, n) => `Twinkle ${n + 1}`),
];

function standardSection(
  module: 'backlight' | 'rgblight' | 'rgb_matrix',
  channel: number,
  label: string,
  effects: string[],
  skipColor: number[] = [],
) {
  const effect = `{id_qmk_${module}_effect}`;
  const content = [
    { label: 'Brightness', type: 'range', options: [0, 255], content: [`id_qmk_${module}_brightness`, channel, 1] },
    { label: 'Effect', type: 'dropdown', options: effects, content: [`id_qmk_${module}_effect`, channel, 2] },
  ] as { label: string; type: string; options?: unknown[]; content: unknown[]; showIf?: string }[];
  if (module !== 'backlight')
    content.push({
      label: 'Effect speed',
      type: 'range',
      options: [0, 255],
      showIf: `${effect} != 0`,
      content: [`id_qmk_${module}_effect_speed`, channel, 3],
    });
  if (module === 'rgblight' || module === 'rgb_matrix')
    content.push({
      label: 'Color',
      type: 'color',
      showIf: [0, ...skipColor].map((value) => `${effect} != ${value}`).join(' && '),
      content: [`id_qmk_${module}_color`, channel, 4],
    });
  return { label, content };
}

const backlight = standardSection('backlight', VIA_CHANNEL.Backlight, 'Backlight', ['Off', 'Breathing']);
const underglow = standardSection('rgblight', VIA_CHANNEL.RgbLight, 'Underglow', rgbLightEffects, [35]);
const builtIn: Readonly<Record<string, unknown>> = {
  qmk_backlight: { label: 'Lighting', content: [backlight] },
  qmk_rgblight: { label: 'Lighting', content: [underglow] },
  qmk_backlight_rgblight: { label: 'Lighting', content: [backlight, underglow] },
  qmk_rgb_matrix: {
    label: 'Lighting',
    content: [standardSection('rgb_matrix', VIA_CHANNEL.RgbMatrix, 'RGB matrix', rgbMatrixEffects, [24, 28, 29, 32])],
  },
  qmk_audio: {
    label: 'Audio',
    content: [
      {
        label: 'General',
        content: [
          { label: 'Audio', type: 'toggle', content: ['id_qmk_audio_enable', VIA_CHANNEL.Audio, 1] },
          { label: 'Clicky sound', type: 'toggle', content: ['id_qmk_audio_clicky_enable', VIA_CHANNEL.Audio, 2] },
        ],
      },
    ],
  },
};

const uint16 = (n: unknown): n is number => typeof n === 'number' && Number.isInteger(n) && n >= 0 && n <= 0xffff;

export function parseMenus(items: readonly unknown[], include: (control: Control) => boolean = () => true): MenuNode[] {
  function parse(item: unknown): MenuNode[] {
    if (typeof item === 'string') item = Object.hasOwn(builtIn, item) ? builtIn[item] : null;
    if (item === null || typeof item !== 'object') return [];
    const { content, label, options, showIf, type } = item as Record<string, unknown>;
    if (!Array.isArray(content)) return [];
    const title = typeof label === 'string' ? label : '';
    const when = typeof showIf === 'string' ? compileShowIf(showIf) : undefined;
    if (type === undefined) {
      const children = content.flatMap(parse);
      return children.length ? [{ kind: 'menu', label: title, when, children }] : [];
    }
    const [id, channel, valueId, ...address] = content;
    if (typeof id !== 'string' || ![channel, valueId, ...address].every((n) => uint16(n) && n <= 255)) return [];
    const base = { label: title || id, when, id, channel, valueId, address };
    const config = Array.isArray(options) ? options : [];
    let control: Control;
    switch (type) {
      case 'keycode':
        control = { ...base, kind: 'keycode' };
        break;
      case 'color':
        control = { ...base, kind: 'color' };
        break;
      case 'range': {
        const [min, max] = config;
        if (!uint16(min) || !uint16(max) || min > max) return [];
        control = { ...base, kind: 'range', min, max };
        break;
      }
      case 'toggle':
        control = { ...base, kind: 'toggle', off: uint16(config[0]) ? config[0] : 0, on: uint16(config[1]) ? config[1] : 1 };
        break;
      case 'dropdown': {
        const choices = config.flatMap((entry: unknown, i) =>
          typeof entry === 'string'
            ? [{ label: entry, value: i }]
            : Array.isArray(entry) && typeof entry[0] === 'string' && uint16(entry[1])
              ? [{ label: entry[0], value: entry[1] }]
              : [],
        );
        if (!choices.length) return [];
        control = { ...base, kind: 'dropdown', options: choices };
        break;
      }
      default:
        return [];
    }
    const size = control.kind === 'color' || isWide(control) ? 2 : 1;
    return 3 + address.length + size <= REPORT_SIZE && include(control) ? [control] : [];
  }
  return items.flatMap(parse);
}

function isWide(control: Control): boolean {
  switch (control.kind) {
    case 'keycode':
      return true;
    case 'range':
      return control.max > 255;
    case 'toggle':
      return control.off > 255 || control.on > 255;
    case 'dropdown':
      return control.options.some(({ value }) => value > 255);
    default:
      return false;
  }
}

export function decodeMenuValue(control: Control, bytes: Uint8Array): MenuValue {
  if (control.kind === 'color') return [bytes[0], bytes[1], 255];
  return isWide(control) ? (bytes[0] << 8) | bytes[1] : bytes[0];
}

export function encodeMenuValue(control: Control, value: MenuValue): number[] {
  if (typeof value !== 'number') return [value[0], value[1]];
  return isWide(control) ? [value >>> 8, value & 0xff] : [value];
}
