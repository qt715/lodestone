import { expect, test } from 'bun:test';
import { decodeMenuValue, encodeMenuValue, parseMenus } from './menus';
import { compileShowIf } from './show-if';

test('VIA visibility follows live values, grouping and operator precedence', () => {
  const condition = compileShowIf(' {id_effect} != 0 && ({id_effect} < 4 || {id_effect} == 0x12) && !{id_disabled} ');
  expect(condition.test({ id_effect: 0, id_disabled: 0 })).toBe(false);
  expect(condition.test({ id_effect: 2, id_disabled: 0 })).toBe(true);
  expect(condition.test({ id_effect: 18, id_disabled: 0 })).toBe(true);
  expect(condition.test({ id_effect: 18, id_disabled: 1 })).toBe(false);
  expect(condition.test({ id_effect: 18 })).toBe(false);
  expect(compileShowIf('1 || 0 && 0').test({})).toBe(true);
  expect(compileShowIf('{id_effect} != 0 || {other[1]} == 2').test({ 'other[1]': 2 })).toBe(true);
  expect(compileShowIf('{id_effect} != 0; alert(1)').test({ id_effect: 2 })).toBe(false);
  expect(compileShowIf('({id_effect} != 0').test({ id_effect: 2 })).toBe(false);
});

test('custom controls honor definition addresses and VIA hue/saturation and 16-bit formats', () => {
  const nodes = parseMenus([
    { label: 'Color', type: 'color', content: ['id_color', 0, 2, 4] },
    { label: 'Binding', type: 'keycode', content: ['id_binding', 0, 8] },
    { label: 'High range', type: 'range', options: [0, 1000], content: ['id_range', 5, 1] },
    { label: 'Effect', type: 'dropdown', options: ['Off', ['Sparse', 24]], content: ['id_effect', 3, 2] },
  ]);
  const [color, binding, range, dropdown] = nodes;
  if (color.kind !== 'color' || binding.kind !== 'keycode' || range.kind !== 'range' || dropdown.kind !== 'dropdown')
    throw new Error('Expected four VIA controls');
  expect(color).toMatchObject({ channel: 0, valueId: 2, address: [4] });
  expect(decodeMenuValue(color, Uint8Array.of(180, 40, 0))).toEqual([180, 40, 255]);
  expect(encodeMenuValue(color, [33, 140, 255])).toEqual([33, 140]);
  expect(decodeMenuValue(binding, Uint8Array.of(0x7e, 0x03))).toBe(0x7e03);
  expect(encodeMenuValue(binding, 0x5221)).toEqual([0x52, 0x21]);
  expect(encodeMenuValue(range, 1000)).toEqual([0x03, 0xe8]);
  expect(dropdown.options).toEqual([
    { label: 'Off', value: 0 },
    { label: 'Sparse', value: 24 },
  ]);
});
