import {
  decodeDksAction,
  DKS_EVENTS,
  encodeDksAction,
  entryAt,
  KeyKind,
  MODE_RAPID_TRIGGER,
  MOD_TAP_UNIT_MS,
  NO_PARTNER,
  SLOTS,
  SUB_LAYERS,
  SWITCH,
  type KeyEntry,
  type SlotWrite,
} from '../../../protocol/royuan';
import { kindOf } from '../travel';

export const ADVANCED_COLUMNS = [SWITCH.MODE, SWITCH.ACTUATION, SWITCH.DKS_START, SWITCH.MOD_TAP_TIME, SWITCH.SNAP_PARTNER] as const;
export type AdvancedColumn = (typeof ADVANCED_COLUMNS)[number];
export interface AdvancedTable {
  columns: Record<AdvancedColumn, Uint16Array>;
  layers: Uint8Array[];
  actions: Uint8Array[];
}

export const EMPTY_ENTRY: KeyEntry = [0, 0, 0, 0];
export const isEmptyEntry = (entry: KeyEntry) => entry.every((byte) => byte === 0);
export const kindAt = (table: AdvancedTable, slot: number) => kindOf(table.columns[SWITCH.MODE][slot]);

export function snapPartner(table: AdvancedTable, slot: number): number | undefined {
  const partner = table.columns[SWITCH.SNAP_PARTNER][slot];
  if (
    kindAt(table, slot) === KeyKind.Snap &&
    partner < SLOTS &&
    partner !== slot &&
    kindAt(table, partner) === KeyKind.Snap &&
    table.columns[SWITCH.SNAP_PARTNER][partner] === slot
  )
    return partner;
}

export function canPair(table: AdvancedTable, slot: number, partner: number): boolean {
  return slot !== partner && kindAt(table, slot) === KeyKind.Plain && kindAt(table, partner) === KeyKind.Plain;
}

export type DksDraft = { kind: KeyKind.DynamicKeystroke; first: number; second: number; entries: KeyEntry[]; actions: number[] };
export type ModTapDraft = { kind: KeyKind.ModTap; hold: KeyEntry; tap: KeyEntry; time: number };
export type ToggleDraft = { kind: KeyKind.Toggle | KeyKind.ToggleRepeat; entry: KeyEntry };
export type SnapDraft = { kind: KeyKind.Snap; partner?: number };
export type Draft = DksDraft | ModTapDraft | ToggleDraft | SnapDraft;
export type DepthRange = { min: number; max: number };
export const MIN_MOD_TAP_MS = 50;
export const MAX_MOD_TAP_MS = 1000;

export function newDraft(table: AdvancedTable, slot: number, kind: Draft['kind'], range: DepthRange, unitMm: number): Draft {
  const existing = kindAt(table, slot);
  const entry = entryAt(table.layers[0], slot);
  switch (kind) {
    case KeyKind.DynamicKeystroke: {
      const second = table.columns[SWITCH.ACTUATION][slot];
      if (existing === kind)
        return {
          kind,
          first: table.columns[SWITCH.DKS_START][slot],
          second,
          entries: table.layers.map((layer) => entryAt(layer, slot)),
          actions: table.actions.map((layer) => layer[slot]),
        };
      const deep = Math.max(range.min + 1, Math.min(range.max, second));
      const first = Math.max(range.min, Math.min(deep - 1, Math.round(1 / unitMm)));
      return {
        kind,
        first,
        second: deep,
        entries: [entry, EMPTY_ENTRY, EMPTY_ENTRY, EMPTY_ENTRY],
        actions: [isEmptyEntry(entry) ? 0 : encodeDksAction({ start: 0, end: 3 }), 0, 0, 0],
      };
    }
    case KeyKind.ModTap:
      return {
        kind,
        hold: entry,
        tap: existing === kind ? entryAt(table.layers[1], slot) : entry,
        time: existing === kind ? table.columns[SWITCH.MOD_TAP_TIME][slot] * MOD_TAP_UNIT_MS : 200,
      };
    case KeyKind.Toggle:
    case KeyKind.ToggleRepeat:
      return { kind, entry };
    case KeyKind.Snap:
      return { kind, partner: snapPartner(table, slot) };
  }
}

export function validDraft(table: AdvancedTable, slot: number, draft: Draft, range: DepthRange): boolean {
  const existing = kindAt(table, slot);
  const toggle = (kind: number) => kind === KeyKind.Toggle || kind === KeyKind.ToggleRepeat;
  if (existing !== KeyKind.Plain && existing !== draft.kind && !(toggle(existing) && toggle(draft.kind))) return false;
  switch (draft.kind) {
    case KeyKind.DynamicKeystroke:
      return (
        Number.isInteger(draft.first) &&
        Number.isInteger(draft.second) &&
        draft.first >= range.min &&
        draft.first < draft.second &&
        draft.second <= range.max
      );
    case KeyKind.ModTap:
      return draft.time >= MIN_MOD_TAP_MS && draft.time <= MAX_MOD_TAP_MS && draft.time % MOD_TAP_UNIT_MS === 0;
    case KeyKind.Snap:
      return draft.partner !== undefined && draft.partner >= 0 && draft.partner < SLOTS && canPair(table, slot, draft.partner);
    default:
      return true;
  }
}

export interface KeyWrite {
  slot: number;
  sublayer: number;
  entry: KeyEntry;
}
export interface WritePlan {
  keys: KeyWrite[];
  columns: SlotWrite[];
  dks: { slot: number; actions: number[] }[];
}

function planner(table: AdvancedTable) {
  const plan: WritePlan = { keys: [], columns: [], dks: [] };
  const column = (column: AdvancedColumn, slot: number, value: number) => {
    if (table.columns[column][slot] !== value) plan.columns.push({ column, slot, value });
  };
  return {
    plan,
    column,
    kind(slot: number, kind: KeyKind) {
      column(SWITCH.MODE, slot, (table.columns[SWITCH.MODE][slot] & MODE_RAPID_TRIGGER) | kind);
    },
    key(slot: number, sublayer: number, entry: KeyEntry) {
      const old = entryAt(table.layers[sublayer], slot);
      if (old.some((byte, i) => byte !== entry[i])) plan.keys.push({ slot, sublayer, entry });
    },
    actions(slot: number, actions: number[]) {
      if (actions.some((byte, i) => table.actions[i][slot] !== byte)) plan.dks.push({ slot, actions });
    },
  };
}

export function planAdvanced(table: AdvancedTable, slot: number, draft: Draft, range: DepthRange): WritePlan {
  if (!validDraft(table, slot, draft, range)) throw new RangeError('Invalid advanced key settings');
  const p = planner(table);
  switch (draft.kind) {
    case KeyKind.DynamicKeystroke:
      draft.entries.forEach((entry, i) => p.key(slot, i, entry));
      p.column(SWITCH.DKS_START, slot, draft.first);
      p.column(SWITCH.ACTUATION, slot, draft.second);
      p.actions(slot, draft.actions);
      break;
    case KeyKind.ModTap:
      p.key(slot, 0, draft.hold);
      p.key(slot, 1, draft.tap);
      p.column(SWITCH.MOD_TAP_TIME, slot, draft.time / MOD_TAP_UNIT_MS);
      break;
    case KeyKind.Toggle:
    case KeyKind.ToggleRepeat:
      p.key(slot, 0, draft.entry);
      break;
    case KeyKind.Snap:
      p.kind(draft.partner!, KeyKind.Snap);
      p.column(SWITCH.SNAP_PARTNER, draft.partner!, slot);
      p.column(SWITCH.SNAP_PARTNER, slot, draft.partner!);
      break;
  }
  p.kind(slot, draft.kind);
  return p.plan;
}

export function planRemoval(table: AdvancedTable, slot: number): WritePlan {
  const p = planner(table);
  const partner = snapPartner(table, slot);
  for (const target of partner === undefined ? [slot] : [slot, partner]) {
    for (let i = 1; i < SUB_LAYERS; i++) p.key(target, i, EMPTY_ENTRY);
    p.actions(target, [0, 0, 0, 0]);
    p.column(SWITCH.SNAP_PARTNER, target, NO_PARTNER);
    p.kind(target, KeyKind.Plain);
  }
  return p.plan;
}

export function changedColumns(plan: WritePlan): AdvancedColumn[] {
  return ADVANCED_COLUMNS.filter((column) => plan.columns.some((write) => write.column === column));
}

export type DksCell = 'none' | 'tap' | 'down' | 'held' | 'up';
export function dksGrid(byte: number): DksCell[] {
  const { start, end } = decodeDksAction(byte);
  return Array.from({ length: DKS_EVENTS }, (_, i) => {
    if (start === null || i < start || i > end) return 'none';
    if (start === end) return 'tap';
    return i === start ? 'down' : i === end ? 'up' : 'held';
  });
}

// The first click places a tap (the anchor). A second event extends it into a hold; the anchor clears it.
export function editDksGrid(byte: number, event: number): number {
  const { start } = decodeDksAction(byte);
  if (start === null) return encodeDksAction({ start: event, end: event });
  if (event === start) return 0;
  return encodeDksAction({ start: Math.min(start, event), end: Math.max(start, event) });
}
