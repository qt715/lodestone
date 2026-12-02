<script lang="ts">
  import KeycodePicker from '../KeycodePicker.svelte';
  import { keycodeLabel } from '../../keycodes';
  import { AdvancedMode, type DksAction, type DksConfig, type MatrixPos, type Profile } from '../../protocol/analog';
  import { keyboard } from '../../state/keyboard.svelte';
  import { profiles } from '../../state/profiles.svelte';
  import { toasts } from '../../state/toast.svelte';
  import DksTravel from './DksTravel.svelte';
  import { DKS_ACT_INFO, DKS_EVENTS, DksAct, dksHoldSpans, dksSlotFor, isDksKeycode, newDks, nextDksAct, type DksEvent } from './model';

  interface Props {
    profileIndex: number;
    pos: MatrixPos;
    profile: Profile;
  }

  let { profileIndex, pos, profile }: Props = $props();

  const EVENT_INFO: Record<DksEvent, { name: string; arrow: string }> = {
    shallowAct: { name: 'Shallow press', arrow: '↓' },
    deepAct: { name: 'Deep press', arrow: '↓' },
    deepDeact: { name: 'Deep release', arrow: '↑' },
    shallowDeact: { name: 'Shallow release', arrow: '↑' },
  };

  const bound = $derived(profile.keys[pos.row][pos.col].advanced === AdvancedMode.Dks);
  const slot = $derived(dksSlotFor(profile, pos));
  const stored = $derived(bound && slot !== null ? profile.dks[slot] : null);
  /** Edit in flight, or a new binding that has no keycode yet (nothing to send until it has one). */
  let draft = $state<DksConfig | null>(null);
  const fresh = newDks();
  const cfg = $derived(draft ?? stored ?? fresh);
  let picking = $state<number | null>(null);
  let busy = $state(false);

  async function apply(next: DksConfig): Promise<void> {
    draft = next;
    if (!bound && next.keycodes.every((kc) => kc === 0)) return;
    const analog = keyboard.analog;
    if (!analog) return;
    if (slot === null) {
      toasts.push(`All ${profile.dks.length} dynamic keystroke slots of this profile are in use. Remove one first.`, 'error');
      return;
    }
    busy = true;
    const target = slot;
    const ok = await profiles.change(profileIndex, 'Saving dynamic keystroke', () => analog.setDks(profileIndex, pos, target, next));
    busy = false;
    // On failure an existing binding falls back to what the keyboard has; a new one keeps the draft to retry.
    if (draft === next && (ok || bound)) draft = null;
  }

  function setAction(row: number, ev: DksEvent, value: number) {
    const next = structuredClone($state.snapshot(cfg)) as DksConfig;
    next.actions[row] = { ...next.actions[row], [ev]: value };
    void apply(next);
  }

  function setKeycode(row: number, kc: number) {
    const next = structuredClone($state.snapshot(cfg)) as DksConfig;
    next.keycodes[row] = kc;
    // A first keycode on an empty row starts out held from the shallow press, which is what most bindings want.
    if (kc && !cfg.keycodes[row] && DKS_EVENTS.every((ev) => next.actions[row][ev] === DksAct.None)) {
      next.actions[row] = { shallowAct: DksAct.Press, deepAct: DksAct.None, deepDeact: DksAct.None, shallowDeact: DksAct.None };
    }
    if (!kc) next.actions[row] = { shallowAct: 0, deepAct: 0, deepDeact: 0, shallowDeact: 0 };
    picking = null;
    void apply(next);
  }

  function cycle(e: MouseEvent, row: number, ev: DksEvent, step: 1 | -1) {
    e.preventDefault();
    setAction(row, ev, nextDksAct(cfg.actions[row][ev], step));
  }

  const spans = $derived(cfg.actions.map((a: DksAction) => dksHoldSpans(a)));
  const label = (kc: number) => keycodeLabel(kc, keyboard.definition?.customKeycodes);
</script>

<div class="dks" aria-busy={busy}>
  {#if !bound}
    <p class="notice">Choose a keycode to bind this key. It keeps its normal function until then.</p>
  {/if}

  <DksTravel value={cfg} oncommit={(t) => apply({ ...$state.snapshot(cfg), ...t } as DksConfig)} />

  <div class="grid" role="grid" aria-label="Dynamic keystroke actions">
    <div class="head" role="row">
      <span class="corner" role="columnheader">Keycode</span>
      {#each DKS_EVENTS as ev (ev)}
        <span class="event" role="columnheader">
          <span class="arrow" class:deep={ev.startsWith('deep')}>{EVENT_INFO[ev].arrow}</span>
          <span>{EVENT_INFO[ev].name}</span>
          <span class="mono muted">{(cfg[ev] / 10).toFixed(1)} mm</span>
        </span>
      {/each}
      <span></span>
    </div>
    {#each cfg.keycodes as kc, row (row)}
      <div class="line" role="row" class:empty={!kc}>
        <button
          class="kc"
          class:active={picking === row}
          class:invalid={kc !== 0 && !isDksKeycode(kc)}
          onclick={() => (picking = picking === row ? null : row)}
          title={kc && !isDksKeycode(kc)
            ? 'Dynamic keystroke only sends basic keys and modifiers; this keycode is ignored'
            : 'Choose keycode'}
        >
          {#if kc}<span class="mono">{label(kc)}</span>{:else}<span class="muted">+ Keycode</span>{/if}
        </button>
        {#each DKS_EVENTS as ev, i (ev)}
          {@const act = cfg.actions[row][ev]}
          <span class="cell" class:in={spans[row].before[i]} class:out={spans[row].after[i]} role="gridcell">
            <button
              class="act a{act}"
              disabled={!kc}
              aria-label="{EVENT_INFO[ev].name}: {DKS_ACT_INFO[act]?.label ?? 'Unknown'}"
              title="{DKS_ACT_INFO[act]?.help ?? `Action 0b${act.toString(2)}`}. Click for next, right-click for previous."
              onclick={(e) => cycle(e, row, ev, 1)}
              oncontextmenu={(e) => cycle(e, row, ev, -1)}
            >
              {act === DksAct.None ? '' : (DKS_ACT_INFO[act]?.label ?? `0b${act.toString(2)}`)}
            </button>
          </span>
        {/each}
        {#if kc}
          <button class="remove" aria-label="Remove keycode {label(kc)}" title="Remove keycode" onclick={() => setKeycode(row, 0)}>
            ×
          </button>
        {:else}
          <span></span>
        {/if}
      </div>
    {/each}
  </div>

  {#if picking !== null}
    <div class="picker">
      <div class="row picker-head">
        <strong>Keycode {picking + 1}</strong>
        <span class="muted">Basic keys and modifiers only: dynamic keystroke sends nothing else.</span>
        <button class="btn close" onclick={() => (picking = null)}>Done</button>
      </div>
      <KeycodePicker
        value={cfg.keycodes[picking]}
        onchange={(next) => picking !== null && setKeycode(picking, next)}
        filter={isDksKeycode}
      />
    </div>
  {/if}

  <p class="foot muted">
    <span>
      Hold bars show how long each keycode stays down. Shallow release only fires after a deep press; coming fully up always releases every
      keycode of the binding.
    </span>
    {#if bound && slot !== null}<span class="mono">slot {slot + 1}/{profile.dks.length}</span>{/if}
  </p>
</div>

<style>
  .dks {
    display: flex;
    flex-direction: column;
    gap: 14px;
  }
  .notice {
    margin: 0;
    padding: 8px 12px;
    border-left: 3px solid var(--accent);
    background: color-mix(in srgb, var(--accent) 8%, transparent);
    border-radius: 0 var(--radius-sm) var(--radius-sm) 0;
    font-size: 13px;
  }
  .grid {
    display: flex;
    flex-direction: column;
    gap: 4px;
  }
  .head,
  .line {
    display: grid;
    grid-template-columns: 132px repeat(4, minmax(0, 1fr)) 26px;
    align-items: center;
    column-gap: 0;
  }
  .head {
    font-size: 12px;
    padding-bottom: 4px;
    border-bottom: 1px solid var(--border);
  }
  .corner {
    color: var(--fg-muted);
  }
  .event {
    display: flex;
    flex-direction: column;
    align-items: center;
    line-height: 1.3;
  }
  .arrow {
    color: var(--travel-0);
    font-weight: 700;
  }
  .arrow.deep {
    color: var(--travel-3);
  }
  .kc {
    font: inherit;
    font-size: 13px;
    height: 34px;
    margin-right: 10px;
    padding: 0 10px;
    text-align: left;
    border: 1px solid var(--border);
    border-radius: var(--radius-sm);
    background: var(--cap);
    color: var(--fg);
    cursor: pointer;
    overflow: hidden;
    white-space: nowrap;
    text-overflow: ellipsis;
  }
  .kc:hover {
    border-color: var(--fg-muted);
  }
  .kc.active {
    border-color: var(--accent);
    box-shadow: 0 0 0 1px var(--accent);
  }
  .kc.invalid {
    border-color: var(--warning);
  }
  .empty .kc {
    background: transparent;
    border-style: dashed;
  }
  /* The hold band: left half lit when held going into the event, right half when held after it. */
  .cell {
    position: relative;
    display: flex;
    justify-content: center;
    height: 34px;
    align-items: center;
  }
  .cell::before,
  .cell::after {
    content: '';
    position: absolute;
    top: calc(50% - 5px);
    height: 10px;
    width: 50%;
    background: color-mix(in srgb, var(--accent) 45%, transparent);
    opacity: 0;
  }
  .cell::before {
    left: 0;
  }
  .cell::after {
    right: 0;
  }
  .cell.in::before,
  .cell.out::after {
    opacity: 1;
  }
  .act {
    position: relative;
    z-index: 1;
    min-width: 64px;
    height: 26px;
    padding: 0 8px;
    font: inherit;
    font-size: 12px;
    font-weight: 600;
    border-radius: 13px;
    border: 1px dashed var(--border);
    background: var(--bg-raised);
    color: var(--fg);
    cursor: pointer;
  }
  .act:hover:not(:disabled) {
    border-color: var(--fg-muted);
  }
  /* Rows without a keycode do nothing in the firmware, so they show only the "+ Keycode" slot. */
  .act:disabled {
    visibility: hidden;
  }
  .act.a2 {
    border: 1px solid var(--accent);
    background: var(--accent);
    color: var(--accent-fg);
  }
  .act.a6,
  .act.a7 {
    border: 1px solid var(--accent);
    color: var(--accent);
  }
  .act.a1 {
    border: 1px solid var(--fg-muted);
    color: var(--fg-muted);
  }
  .remove {
    width: 24px;
    height: 24px;
    justify-self: end;
    border: 0;
    border-radius: 4px;
    background: transparent;
    color: var(--fg-muted);
    font-size: 16px;
    cursor: pointer;
  }
  .remove:hover {
    background: var(--surface-hover);
    color: var(--danger);
  }
  .picker {
    display: flex;
    flex-direction: column;
    gap: 10px;
    padding: 12px;
    border: 1px solid var(--border);
    border-radius: var(--radius-sm);
    background: var(--bg-raised);
  }
  .picker-head {
    font-size: 13px;
  }
  .close {
    margin-left: auto;
    padding: 4px 12px;
  }
  .foot {
    display: flex;
    justify-content: space-between;
    gap: 16px;
    margin: 0;
    font-size: 12px;
  }
  .foot .mono {
    flex: none;
  }
</style>
