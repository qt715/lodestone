import { describe, expect, test } from 'bun:test';
import {
  decodeDksAction,
  encodeDksAction,
  KeyKind,
  LAYER_SIZE,
  MODE_RAPID_TRIGGER,
  NO_PARTNER,
  SLOTS,
  SWITCH,
  type KeyEntry,
} from '../../../protocol/royuan';
import {
  ADVANCED_COLUMNS,
  canPair,
  dksGrid,
  editDksGrid,
  newDraft,
  planAdvanced,
  planRemoval,
  snapPartner,
  validDraft,
  type AdvancedTable,
} from './model';

const range = { min: 10, max: 330 };
const a: KeyEntry = [0, 0, 4, 0];
const d: KeyEntry = [0, 0, 7, 0];
const ctrl: KeyEntry = [0, 0, 0xe0, 0];
const zero: KeyEntry = [0, 0, 0, 0];
const firstSlot = 13;
const secondSlot = 14;

function table(): AdvancedTable {
  const columns = Object.fromEntries(ADVANCED_COLUMNS.map((column) => [column, new Uint16Array(SLOTS)])) as AdvancedTable['columns'];
  columns[SWITCH.ACTUATION].fill(200);
  columns[SWITCH.SNAP_PARTNER].fill(NO_PARTNER);
  columns[SWITCH.MODE][firstSlot] = MODE_RAPID_TRIGGER;
  const layers = Array.from({ length: 4 }, () => new Uint8Array(LAYER_SIZE));
  layers[0].set(a, firstSlot * 4);
  layers[0].set(d, secondSlot * 4);
  return { columns, layers, actions: Array.from({ length: 4 }, () => new Uint8Array(SLOTS)) };
}

describe('DKS grid', () => {
  test('every possible tap and hold round trips and occupies the correct event cells', () => {
    expect(dksGrid(0)).toEqual(['none', 'none', 'none', 'none']);
    for (let start = 0; start < 4; start++) {
      for (let end = start; end < 4; end++) {
        let byte = editDksGrid(0, start);
        if (end !== start) byte = editDksGrid(byte, end);
        expect(decodeDksAction(byte)).toEqual({ start, end });
        const expected = Array.from({ length: 4 }, (_, i) =>
          i < start || i > end ? 'none' : start === end ? 'tap' : i === start ? 'down' : i === end ? 'up' : 'held',
        );
        expect(dksGrid(byte)).toEqual(expected);
        expect(editDksGrid(byte, start)).toBe(0);
      }
    }
  });
  test('a second click shallower than the tap makes a hold spanning them in chronological order', () => {
    expect(editDksGrid(editDksGrid(0, 3), 1)).toBe(0x2c);
    expect(dksGrid(0x2c)).toEqual(['none', 'down', 'held', 'up']);
  });
});

describe('advanced key plans', () => {
  test('DKS writes depths and actions with changed sub-layers only and preserves RT', () => {
    const t = table();
    t.layers[2].set(d, firstSlot * 4);
    // Sub-layer 2 is stale from a previous advanced binding, so clearing it is an actual change.
    const draft = {
      kind: KeyKind.DynamicKeystroke as const,
      first: 100,
      second: 300,
      entries: [a, d, zero, ctrl],
      actions: [1, 4, 0, 0x2c],
    };
    expect(planAdvanced(t, firstSlot, draft, range)).toEqual({
      keys: [
        { slot: firstSlot, sublayer: 1, entry: d },
        { slot: firstSlot, sublayer: 2, entry: zero },
        { slot: firstSlot, sublayer: 3, entry: ctrl },
      ],
      columns: [
        { slot: firstSlot, column: SWITCH.DKS_START, value: 100 },
        { slot: firstSlot, column: SWITCH.ACTUATION, value: 300 },
        { slot: firstSlot, column: SWITCH.MODE, value: MODE_RAPID_TRIGGER | KeyKind.DynamicKeystroke },
      ],
      dks: [{ slot: firstSlot, actions: [1, 4, 0, 0x2c] }],
    });
    for (const [first, second] of [
      [0, 300],
      [300, 200],
      [200, 200],
      [100, 331],
      [100.5, 300],
    ]) {
      expect(validDraft(t, firstSlot, { ...draft, first, second }, range)).toBe(false);
    }
  });
  test('new DKS has ordered in-range defaults even when plain actuation is at the minimum', () => {
    const t = table();
    t.columns[SWITCH.ACTUATION][firstSlot] = 10;
    const draft = newDraft(t, firstSlot, KeyKind.DynamicKeystroke, range, 0.01);
    expect(draft).toEqual({
      kind: KeyKind.DynamicKeystroke,
      first: 10,
      second: 11,
      entries: [a, zero, zero, zero],
      actions: [0x2f, 0, 0, 0],
    });
    expect(validDraft(t, firstSlot, draft, range)).toBe(true);
  });
  test('mod-tap hold and tap are separate sub-layers, times are ten-ms units', () => {
    const t = table();
    const defaultDraft = newDraft(t, firstSlot, KeyKind.ModTap, range, 0.01);
    expect(defaultDraft).toEqual({ kind: KeyKind.ModTap, hold: a, tap: a, time: 200 });
    const draft = { kind: KeyKind.ModTap as const, hold: ctrl, tap: d, time: 250 };
    expect(planAdvanced(t, firstSlot, draft, range)).toEqual({
      keys: [
        { slot: firstSlot, sublayer: 0, entry: ctrl },
        { slot: firstSlot, sublayer: 1, entry: d },
      ],
      columns: [
        { slot: firstSlot, column: SWITCH.MOD_TAP_TIME, value: 25 },
        { slot: firstSlot, column: SWITCH.MODE, value: 0x83 },
      ],
      dks: [],
    });
    expect(validDraft(t, firstSlot, { ...draft, time: 255 }, range)).toBe(false);
  });
  test('toggle/repeat can change without disturbing other columns or rewriting base', () => {
    const t = table();
    t.columns[SWITCH.MODE][firstSlot] = MODE_RAPID_TRIGGER | KeyKind.Toggle;
    const draft = { kind: KeyKind.ToggleRepeat as const, entry: a };
    expect(planAdvanced(t, firstSlot, draft, range)).toEqual({
      keys: [],
      columns: [{ slot: firstSlot, column: SWITCH.MODE, value: 0x85 }],
      dks: [],
    });
    expect(validDraft(t, firstSlot, { kind: KeyKind.ModTap, hold: a, tap: d, time: 200 }, range)).toBe(false);
  });
  test('snap tap writes both reciprocal slots in one plan, keeps the individual RT bits and rejects occupied slots', () => {
    const t = table();
    const draft = { kind: KeyKind.Snap as const, partner: secondSlot };
    expect(planAdvanced(t, firstSlot, draft, range)).toEqual({
      keys: [],
      dks: [],
      columns: [
        { slot: secondSlot, column: SWITCH.MODE, value: KeyKind.Snap },
        { slot: secondSlot, column: SWITCH.SNAP_PARTNER, value: firstSlot },
        { slot: firstSlot, column: SWITCH.SNAP_PARTNER, value: secondSlot },
        { slot: firstSlot, column: SWITCH.MODE, value: MODE_RAPID_TRIGGER | KeyKind.Snap },
      ],
    });
    expect(canPair(t, firstSlot, firstSlot)).toBe(false);
    t.columns[SWITCH.MODE][secondSlot] = MODE_RAPID_TRIGGER | KeyKind.Toggle;
    expect(validDraft(t, firstSlot, draft, range)).toBe(false);
    expect(() => planAdvanced(t, firstSlot, draft, range)).toThrow(RangeError);
  });
  test('removing a pair from either end restores both keys and leaves base keymap and depths untouched', () => {
    const t = table();
    t.columns[SWITCH.MODE][firstSlot] = MODE_RAPID_TRIGGER | KeyKind.Snap;
    t.columns[SWITCH.MODE][secondSlot] = KeyKind.Snap;
    t.columns[SWITCH.SNAP_PARTNER][firstSlot] = secondSlot;
    t.columns[SWITCH.SNAP_PARTNER][secondSlot] = firstSlot;
    t.layers[1].set(ctrl, firstSlot * 4);
    t.actions[2][secondSlot] = encodeDksAction({ start: 1, end: 3 });
    expect(snapPartner(t, secondSlot)).toBe(firstSlot);
    expect(planRemoval(t, secondSlot)).toEqual({
      keys: [{ slot: firstSlot, sublayer: 1, entry: zero }],
      dks: [{ slot: secondSlot, actions: [0, 0, 0, 0] }],
      columns: [
        { slot: secondSlot, column: SWITCH.SNAP_PARTNER, value: NO_PARTNER },
        { slot: secondSlot, column: SWITCH.MODE, value: KeyKind.Plain },
        { slot: firstSlot, column: SWITCH.SNAP_PARTNER, value: NO_PARTNER },
        { slot: firstSlot, column: SWITCH.MODE, value: MODE_RAPID_TRIGGER },
      ],
    });
  });
  test('removing a DKS binding clears its extra keycodes and actions without reverting its base key', () => {
    const t = table();
    t.columns[SWITCH.MODE][firstSlot] = KeyKind.DynamicKeystroke;
    t.layers[2].set(d, firstSlot * 4);
    t.actions[0][firstSlot] = 4;
    t.actions[2][firstSlot] = 0x2c;
    expect(planRemoval(t, firstSlot)).toEqual({
      keys: [{ slot: firstSlot, sublayer: 2, entry: zero }],
      columns: [{ slot: firstSlot, column: SWITCH.MODE, value: KeyKind.Plain }],
      dks: [{ slot: firstSlot, actions: [0, 0, 0, 0] }],
    });
  });
});
