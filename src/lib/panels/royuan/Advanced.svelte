<script lang="ts">
  import { onMount } from 'svelte';
  import Keyboard from '../../components/Keyboard.svelte';
  import KeycodePicker from '../../components/KeycodePicker.svelte';
  import DksGrid from '../../components/royuan/advanced/DksGrid.svelte';
  import {
    canPair,
    isEmptyEntry,
    kindAt,
    MAX_MOD_TAP_MS,
    MIN_MOD_TAP_MS,
    newDraft,
    planAdvanced,
    planRemoval,
    snapPartner,
    validDraft,
    type Draft,
  } from '../../components/royuan/advanced/model';
  import { advancedFor } from '../../components/royuan/advanced/store.svelte';
  import { switchSlot, toCounts } from '../../components/royuan/travel';
  import { keyId, type LayoutKey } from '../../device/layout';
  import { keycodeLabel } from '../../keycodes';
  import { entryAt, KeyKind, MOD_TAP_UNIT_MS, type KeyEntry } from '../../protocol/royuan';
  import { keyboard } from '../../state/keyboard.svelte';
  import { toasts } from '../../state/toast.svelte';

  const session = keyboard.royuan!;
  const definition = keyboard.definition!;
  const { keycodes, model, unitMm } = session;
  const store = advancedFor(session);
  const table = $derived(store.profile === keyboard.royuanProfile ? store.table : undefined);
  const busy = $derived(store.pending > 0);
  const range = { min: toCounts(model.actuation.min, unitMm), max: toCounts(model.actuation.max, unitMm) };
  const keys = new Map<number, LayoutKey>();
  for (const key of definition.keys) {
    const slot = switchSlot(key);
    if (slot !== undefined) keys.set(slot, key);
  }

  const kinds = [
    { kind: KeyKind.DynamicKeystroke, name: 'Dynamic keystroke', tag: 'DKS', color: 'var(--travel-1)' },
    { kind: KeyKind.ModTap, name: 'Mod-tap', tag: 'MT', color: 'var(--travel-3)' },
    { kind: KeyKind.Toggle, name: 'Toggle', tag: 'TGL', color: 'var(--travel-0)' },
    { kind: KeyKind.Snap, name: 'Snap tap', tag: '⇄', color: 'var(--travel-2)' },
  ] as const;
  const info = (kind: number) => kinds.find((item) => item.kind === (kind === KeyKind.ToggleRepeat ? KeyKind.Toggle : kind));
  const isEditableKind = (kind: number): kind is Draft['kind'] => info(kind) !== undefined;
  const nameOf = (kind: number) => (kind === KeyKind.ToggleRepeat ? 'Toggle · repeat' : (info(kind)?.name ?? `Advanced kind ${kind}`));
  const code = (entry: KeyEntry) => keycodes.toKeycode(entry, 'base');
  const label = (entry: KeyEntry) => keycodeLabel(code(entry), keycodes.customKeycodes);
  const storable = (kc: number) => keycodes.toEntry(kc, 'base') !== undefined;
  function keycodeOf(key: LayoutKey): number | undefined {
    const slot = switchSlot(key);
    if (table && slot !== undefined) return code(entryAt(table.layers[0], slot));
  }
  function labelOf(slot: number): string {
    return table ? label(entryAt(table.layers[0], slot)) : `Key ${slot}`;
  }

  let selected = $state(new Set<string>());
  let target = $state<number | undefined>();
  let draft = $state<Draft | undefined>();
  let picking = $state<number | null>(null);
  let choosingPartner = $state(false);
  const currentKind = $derived(table && target !== undefined ? kindAt(table, target) : KeyKind.Plain);
  const records = $derived.by(() => {
    if (!table) return [];
    const records = [];
    for (const slot of keys.keys()) {
      const kind = kindAt(table, slot);
      if (kind === KeyKind.Plain) continue;
      const partner = snapPartner(table, slot);
      if (partner !== undefined && keys.has(partner) && partner < slot) continue;
      records.push({ slot, kind, partner });
    }
    return records;
  });
  const valid = $derived(!!table && target !== undefined && !!draft && validDraft(table, target, draft, range));
  const pickingEntry = $derived.by(() => {
    if (picking === null || !draft) return undefined;
    switch (draft.kind) {
      case KeyKind.DynamicKeystroke:
        return draft.entries[picking];
      case KeyKind.ModTap:
        return picking === 0 ? draft.hold : draft.tap;
      case KeyKind.Toggle:
      case KeyKind.ToggleRepeat:
        return draft.entry;
    }
  });

  onMount(() => {
    void store.reload();
  });

  function highlight() {
    const ids: string[] = [];
    const key = target !== undefined ? keys.get(target) : undefined;
    if (key) ids.push(keyId(key));
    const partner = draft?.kind === KeyKind.Snap && draft.partner !== undefined ? keys.get(draft.partner) : undefined;
    if (partner) ids.push(keyId(partner));
    selected = new Set(ids);
  }

  function select(slot?: number) {
    target = slot;
    picking = null;
    choosingPartner = false;
    const kind = table && slot !== undefined ? kindAt(table, slot) : KeyKind.Plain;
    draft = table && slot !== undefined && isEditableKind(kind) ? newDraft(table, slot, kind, range, unitMm) : undefined;
    highlight();
  }

  function chooseKind(kind: Draft['kind']) {
    if (!table || target === undefined || busy || currentKind !== KeyKind.Plain) return;
    draft = newDraft(table, target, kind, range, unitMm);
    picking = null;
    choosingPartner = kind === KeyKind.Snap;
    highlight();
  }

  function onSelection(ids: Set<string>) {
    if (busy || !table) {
      highlight();
      return;
    }
    const key = definition.keys.find((key) => ids.has(keyId(key)));
    const slot = key && switchSlot(key);
    if (slot === undefined) {
      highlight();
      return;
    }
    if (choosingPartner && target !== undefined && draft?.kind === KeyKind.Snap) {
      if (canPair(table, target, slot)) {
        draft.partner = slot;
        choosingPartner = false;
      } else if (target !== slot) {
        toasts.push('Remove the other key’s advanced binding before pairing it.', 'error');
      }
      highlight();
      return;
    }
    if (slot !== target) select(slot);
    else highlight();
  }

  async function switchProfile(index: number) {
    if (busy || keyboard.royuanProfile === index) return;
    select();
    await store.reload(index);
  }

  function keyStyle(key: LayoutKey): string | undefined {
    const slot = switchSlot(key);
    if (!table || slot === undefined) return undefined;
    const kind = kindAt(table, slot);
    if (kind !== KeyKind.Plain) return `--cap-fill: color-mix(in srgb, ${info(kind)?.color ?? 'var(--warning)'} 24%, var(--cap))`;
    if (choosingPartner && slot !== target) return '--cap-fill: color-mix(in srgb, var(--travel-2) 12%, var(--cap))';
  }

  function setKeycode(kc: number) {
    if (!draft || picking === null || busy) return;
    const entry = keycodes.toEntry(kc, 'base');
    if (!entry) return;
    switch (draft.kind) {
      case KeyKind.DynamicKeystroke:
        if (isEmptyEntry(entry)) draft.actions[picking] = 0;
        draft.entries[picking] = entry;
        break;
      case KeyKind.ModTap:
        if (picking === 0) draft.hold = entry;
        else draft.tap = entry;
        break;
      case KeyKind.Toggle:
      case KeyKind.ToggleRepeat:
        draft.entry = entry;
        break;
    }
    picking = null;
  }

  const chooseKeycode = (row: number) => {
    picking = picking === row ? null : row;
  };
  function editDepth(point: 'first' | 'second', value: number) {
    if (draft?.kind === KeyKind.DynamicKeystroke) draft[point] = toCounts(value, unitMm);
  }
  function setAction(row: number, byte: number) {
    if (draft?.kind === KeyKind.DynamicKeystroke) draft.actions[row] = byte;
  }

  async function save() {
    if (busy || !valid || !table || target === undefined || !draft) return;
    const slot = target;
    const plan = planAdvanced(table, slot, $state.snapshot(draft), range);
    await store.write(keyboard.royuanProfile, plan);
    // Readback can differ, including when an earlier keymap write succeeded before a later packet failed.
    select(slot);
  }

  async function remove(slot: number) {
    if (busy || !table) return;
    await store.write(keyboard.royuanProfile, planRemoval(table, slot));
    select(slot);
  }
</script>

<svelte:window
  onkeydown={(event) => {
    if (event.key === 'Escape' && choosingPartner) {
      choosingPartner = false;
      highlight();
    }
  }}
/>

<section class="panel">
  <header>
    <h1>Advanced keys</h1>
    <div class="profiles" role="group" aria-label="Active profile">
      {#each Array(model.profiles) as _, index (index)}
        <button
          type="button"
          class="btn"
          class:active={keyboard.royuanProfile === index}
          aria-pressed={keyboard.royuanProfile === index}
          disabled={busy}
          onclick={() => switchProfile(index)}
        >
          Profile {index + 1}
          {#if keyboard.royuanProfile === index}<span class="dot" title="Active on the keyboard"></span>{/if}
        </button>
      {/each}
    </div>
  </header>

  {#if !table}
    <div class="card loading" aria-busy={busy}>
      <p class="muted">{busy ? 'Reading advanced keys from the keyboard…' : 'Advanced keys could not be read.'}</p>
      {#if !busy}<button class="btn" onclick={() => store.reload()}>Retry</button>{/if}
    </div>
  {:else}
    <div class="card" class:partner-picking={choosingPartner}>
      {#if choosingPartner}
        <p class="notice" role="status">
          Pick a plain key to pair with <strong>{labelOf(target!)}</strong>. Remove an existing advanced binding before pairing that key.
        </p>
      {/if}
      <Keyboard
        {definition}
        mode={busy ? 'none' : 'single'}
        bind:selected
        onselectionchange={onSelection}
        {keycodeOf}
        {keyStyle}
        maxUnit={54}
      >
        {#snippet keycap(key)}
          {@const slot = switchSlot(key)}
          {@const kind = slot === undefined ? KeyKind.Plain : kindAt(table, slot)}
          <span class="legend">{slot === undefined ? keyId(key) : labelOf(slot)}</span>
          {#if kind !== KeyKind.Plain}<span class="tag" style:color={info(kind)?.color}>{info(kind)?.tag ?? 'ADV'}</span>{/if}
        {/snippet}
        {#snippet tooltip(key)}
          {@const slot = switchSlot(key)}
          {#if slot !== undefined}
            <strong>{labelOf(slot)}</strong>
            <div>{kindAt(table, slot) === KeyKind.Plain ? 'Regular key' : nameOf(kindAt(table, slot))}</div>
          {/if}
        {/snippet}
      </Keyboard>
      <div class="legend-row">
        {#each kinds as item (item.kind)}
          <span class="swatch" style:--c={item.color}>{item.name}</span>
        {/each}
      </div>
    </div>

    <div class="columns">
      <section class="card editor" aria-busy={busy}>
        {#if target === undefined}
          <h2>Key</h2>
          <p class="muted">Select a key on the keyboard to give it a dynamic keystroke, mod-tap, toggle or snap tap binding.</p>
        {:else}
          <header class="editor-head">
            <h2>{labelOf(target)}</h2>
            {#if currentKind !== KeyKind.Plain}
              <button class="btn" disabled={busy} onclick={() => remove(target!)}>Remove</button>
            {/if}
          </header>
          {#if currentKind === KeyKind.Plain}
            <label class="field">
              Type
              <select
                disabled={busy}
                value={draft?.kind === KeyKind.ToggleRepeat ? KeyKind.Toggle : (draft?.kind ?? 0)}
                onchange={(event) => {
                  const kind = Number(event.currentTarget.value);
                  if (isEditableKind(kind)) chooseKind(kind);
                  else select(target);
                }}
              >
                <option value="0">Choose advanced key type</option>
                {#each kinds as item (item.kind)}<option value={item.kind}>{item.name}</option>{/each}
              </select>
            </label>
          {:else}
            <p class="type"><strong>{nameOf(currentKind)}</strong></p>
          {/if}

          {#if draft?.kind === KeyKind.DynamicKeystroke}
            <div class="depths">
              <label class="field">
                First point (mm)
                <input
                  type="number"
                  min={model.actuation.min}
                  max={model.actuation.max}
                  step="0.01"
                  disabled={busy}
                  value={Number((draft.first * unitMm).toFixed(2))}
                  oninput={(event) => editDepth('first', event.currentTarget.valueAsNumber)}
                />
              </label>
              <label class="field">
                Second point (mm)
                <input
                  type="number"
                  min={model.actuation.min}
                  max={model.actuation.max}
                  step="0.01"
                  disabled={busy}
                  value={Number((draft.second * unitMm).toFixed(2))}
                  oninput={(event) => editDepth('second', event.currentTarget.valueAsNumber)}
                />
              </label>
            </div>
            {#if !valid}<p class="muted">
                The first point must be shallower than the second, both between {model.actuation.min.toFixed(2)} and {model.actuation.max.toFixed(
                  2,
                )} mm.
              </p>{/if}
            <DksGrid {draft} {label} {unitMm} {picking} disabled={busy} onpick={chooseKeycode} onaction={setAction} />
          {:else if draft?.kind === KeyKind.ModTap}
            <p class="muted">Tapping briefly sends the tap key. Holding past the threshold sends the hold key instead.</p>
            <div class="depths">
              <label class="field">
                Hold key (base)
                <button class="btn mono" class:active={picking === 0} disabled={busy} onclick={() => chooseKeycode(0)}>
                  {label(draft.hold)}
                </button>
              </label>
              <label class="field">
                Tap key
                <button class="btn mono" class:active={picking === 1} disabled={busy} onclick={() => chooseKeycode(1)}>
                  {label(draft.tap)}
                </button>
              </label>
            </div>
            <label class="field time">
              Hold time (ms)
              <input
                type="number"
                min={MIN_MOD_TAP_MS}
                max={MAX_MOD_TAP_MS}
                step={MOD_TAP_UNIT_MS}
                disabled={busy}
                bind:value={draft.time}
              />
            </label>
          {:else if draft?.kind === KeyKind.Toggle || draft?.kind === KeyKind.ToggleRepeat}
            <p class="muted">One press latches the key down; the next releases it.</p>
            <label class="field time">
              Latched key (base)
              <button class="btn mono" class:active={picking === 0} disabled={busy} onclick={() => chooseKeycode(0)}>
                {label(draft.entry)}
              </button>
            </label>
            <label class="repeat">
              <input
                type="checkbox"
                checked={draft.kind === KeyKind.ToggleRepeat}
                disabled={busy}
                onchange={(event) => {
                  if (draft?.kind === KeyKind.Toggle || draft?.kind === KeyKind.ToggleRepeat)
                    draft.kind = event.currentTarget.checked ? KeyKind.ToggleRepeat : KeyKind.Toggle;
                }}
              /> Repeat while latched
            </label>
          {:else if draft?.kind === KeyKind.Snap}
            <p class="muted">When both keys are held, the last pressed key takes priority.</p>
            {#if draft.partner !== undefined}
              <div class="pair">
                <span class="cap mono">{labelOf(target)}</span> ⇄ <span class="cap mono">{labelOf(draft.partner)}</span>
              </div>
            {:else if currentKind === KeyKind.Snap}
              <p class="muted">No matching partner was found. Remove this binding to clear it.</p>
            {/if}
            {#if currentKind === KeyKind.Plain}
              <button class="btn" disabled={busy} onclick={() => (choosingPartner = !choosingPartner)}>
                {choosingPartner ? 'Cancel picking' : draft.partner === undefined ? 'Pick partner' : 'Change partner'}
              </button>
            {/if}
          {:else if currentKind !== KeyKind.Plain}
            <p class="muted">This advanced key type is not editable. Remove it to restore regular behavior.</p>
          {/if}

          {#if pickingEntry && picking !== null}
            <div class="picker">
              <div class="picker-head">
                <strong>Choose keycode</strong><button class="btn" disabled={busy} onclick={() => (picking = null)}>Done</button>
              </div>
              <KeycodePicker value={code(pickingEntry)} onchange={setKeycode} filter={storable} composites={false} disabled={busy} />
            </div>
          {/if}
          {#if draft && !(currentKind === KeyKind.Snap && draft.kind === KeyKind.Snap)}
            <div class="actions">
              <button class="btn" disabled={busy} onclick={() => select(target)}>Cancel</button>
              <button class="btn primary" disabled={busy || !valid || choosingPartner} onclick={save}>{busy ? 'Saving…' : 'Save'}</button>
            </div>
          {/if}
        {/if}
      </section>

      <section class="card list">
        <header class="editor-head">
          <h2>Bindings <span class="muted mono">{records.length}</span></h2>
          <button class="btn primary" disabled={busy} onclick={() => select()}>Add</button>
        </header>
        {#if records.length === 0}
          <p class="muted">No advanced keys in this profile yet. Pick a key to add one.</p>
        {:else}
          <ul>
            {#each records as record (record.slot)}
              <li class:active={target === record.slot || (target === record.partner && target !== undefined)}>
                <button class="binding" disabled={busy} onclick={() => select(record.slot)}>
                  <span class="pair">
                    <span class="cap mono">{labelOf(record.slot)}</span>{#if record.partner !== undefined}
                      ⇄ <span class="cap mono">{labelOf(record.partner)}</span>{/if}
                  </span>
                  <span class="binding-type" style:color={info(record.kind)?.color}>{nameOf(record.kind)}</span>
                </button>
                <button
                  class="remove"
                  disabled={busy}
                  aria-label="Remove {labelOf(record.slot)} binding"
                  title="Remove binding"
                  onclick={() => remove(record.slot)}
                >
                  ×
                </button>
              </li>
            {/each}
          </ul>
        {/if}
      </section>
    </div>
  {/if}
</section>

<style>
  header,
  .profiles,
  .legend-row,
  .depths,
  .pair,
  .picker-head,
  .actions {
    display: flex;
    align-items: center;
    flex-wrap: wrap;
    gap: 8px;
  }
  .profiles .active,
  .btn.active {
    background: var(--accent-soft);
    border-color: var(--accent);
  }
  .dot {
    display: inline-block;
    width: 6px;
    height: 6px;
    border-radius: 50%;
    background: var(--success);
    margin-left: 5px;
  }
  .loading {
    min-height: 120px;
    justify-content: center;
    align-items: flex-start;
  }
  .legend {
    font-weight: 600;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .tag {
    font-size: 10px;
    font-weight: 700;
  }
  .legend-row {
    font-size: 12px;
    color: var(--fg-muted);
    gap: 16px;
  }
  .swatch::before {
    content: '';
    display: inline-block;
    width: 9px;
    height: 9px;
    border-radius: 2px;
    background: var(--c);
    margin-right: 5px;
  }
  .notice {
    margin: 0;
    padding: 8px 12px;
    border-left: 3px solid var(--travel-2);
    background: color-mix(in srgb, var(--travel-2) 8%, transparent);
    border-radius: var(--radius-sm);
    font-size: 13px;
  }
  .partner-picking {
    border-color: var(--travel-2);
  }
  .columns {
    display: grid;
    grid-template-columns: minmax(0, 1fr) minmax(225px, 315px);
    gap: 12px;
    align-items: start;
  }
  .editor-head,
  .picker-head {
    justify-content: space-between;
  }
  .editor-head h2,
  .type {
    margin: 0;
  }
  .editor h2 {
    font-size: 17px;
  }
  .editor p,
  .list p {
    margin: 0;
  }
  .depths .field {
    flex: 1;
    min-width: 105px;
  }
  .time {
    max-width: 210px;
  }
  .repeat {
    display: flex;
    align-items: center;
    gap: 8px;
  }
  .picker {
    display: flex;
    flex-direction: column;
    gap: 10px;
    padding-top: 12px;
    border-top: 1px solid var(--border);
  }
  .actions {
    justify-content: flex-end;
    padding-top: 4px;
  }
  .list ul {
    list-style: none;
    padding: 0;
    margin: 0;
    display: flex;
    flex-direction: column;
    gap: 6px;
  }
  .list li {
    display: flex;
    align-items: center;
    border: 1px solid var(--border);
    border-radius: var(--radius-sm);
    background: var(--bg-raised);
  }
  .list li.active {
    border-color: var(--accent);
  }
  .binding {
    background: transparent;
    border: 0;
    text-align: left;
    flex: 1;
    padding: 8px;
    display: flex;
    flex-direction: column;
    gap: 4px;
    font: inherit;
    cursor: pointer;
    color: var(--fg);
    min-width: 0;
  }
  .binding-type {
    font-size: 12px;
  }
  .cap {
    min-width: 30px;
    padding: 3px 8px;
    text-align: center;
    border: 1px solid var(--cap-edge);
    border-radius: var(--cap-radius);
    background: var(--cap-sheen), var(--cap);
    box-shadow: var(--cap-shadow);
    color: var(--cap-fg);
    font-size: 12px;
  }
  .remove {
    border: 0;
    background: transparent;
    color: var(--fg-muted);
    cursor: pointer;
    padding: 6px 12px;
    font-size: 17px;
  }
  .remove:hover {
    color: var(--danger);
  }
  @media (max-width: 1000px) {
    .columns {
      grid-template-columns: 1fr;
    }
  }
</style>
