<script lang="ts">
  import { onMount } from 'svelte';
  import Keyboard from '../../components/Keyboard.svelte';
  import { depthColor } from '../../components/he/travel';
  import DepthControl from '../../components/royuan/DepthControl.svelte';
  import { watchTravel, type StreamStatus } from '../../components/royuan/stream';
  import { switchesFor } from '../../components/royuan/switches.svelte';
  import { formatDepth, isPlain, rapidOf, summarize, switchSlot, toCounts, type DepthColumn } from '../../components/royuan/travel';
  import { keyId, type LayoutKey } from '../../device/layout';
  import { SWITCH } from '../../protocol/royuan';
  import { appearance, travelUnitSuffix } from '../../state/appearance.svelte';
  import { keyboard } from '../../state/keyboard.svelte';

  const session = keyboard.royuan!;
  const definition = keyboard.definition!;
  const { api, model, unitMm } = session;
  const { fullTravel } = model;
  const full = toCounts(fullTravel, unitMm);
  const store = switchesFor(session);
  const table = $derived(store.profile === keyboard.royuanProfile ? store.table : undefined);
  const busy = $derived(store.pending > 0);
  let selected = $state(new Set<string>());
  const editable = $derived(
    definition.keys.filter((key) => {
      const slot = switchSlot(key);
      return table && slot !== undefined && isPlain(table, slot);
    }),
  );
  const picked = $derived(editable.filter((k) => selected.has(keyId(k))));
  const targets = $derived(picked.length ? picked : editable);
  const slots = $derived(targets.map((k) => switchSlot(k)!));
  const summary = $derived(table && summarize(table, slots));
  const scopeId = $derived(`${keyboard.royuanProfile}:${picked.length ? picked.map(keyId).join('|') : '*'}`);
  let unlinkedScope = $state<string>();
  const linked = $derived(unlinkedScope !== scopeId && (summary?.linked ?? false));
  const activeKey = $derived(picked.length === 1 ? picked[0] : undefined);
  const activeSlot = $derived(activeKey ? switchSlot(activeKey) : undefined);
  let live = $state<number>();
  let status = $state<StreamStatus>('paused');
  let streamError = $state<string>();

  onMount(() => {
    void store.reload(definition);
  });

  $effect(() => {
    const slot = activeSlot;
    live = undefined;
    streamError = undefined;
    if (slot === undefined) return;
    return watchTravel(
      api,
      (s, v) => {
        if (s === slot) live = v;
      },
      (state, error) => {
        status = state;
        streamError = error;
        if (state !== 'streaming') live = undefined;
      },
    );
  });

  function setSelection(ids: Iterable<string>) {
    const wanted = new Set(ids);
    selected = new Set(editable.map(keyId).filter((id) => wanted.has(id)));
  }

  async function switchProfile(index: number) {
    if (busy || keyboard.royuanProfile === index) return;
    selected = new Set();
    unlinkedScope = undefined;
    await store.reload(definition, index);
  }

  function depthEdit(column: DepthColumn, profile: number, target: readonly number[], link = false) {
    // Capture the scope for a slider gesture even if its idle timer finishes after the selection changes.
    return (value: number) => store.edit(profile, target, { column, value, linked: link });
  }

  async function toggleLink() {
    if (linked) {
      unlinkedScope = scopeId;
      return;
    }
    unlinkedScope = undefined;
    if (!summary?.linked) await store.edit(keyboard.royuanProfile, slots, { link: true });
  }

  const quickCodes = (predicate: (code: number) => boolean) => [...store.codes].filter(([, kc]) => predicate(kc)).map(([id]) => id);
  const text = (counts: number) => formatDepth(counts, unitMm, fullTravel, appearance.travelUnit);
  const formatted = (counts: number) => `${text(counts)} ${travelUnitSuffix()}`;
  const percent = (counts: number) => Math.min(100, Math.max(0, (counts / full) * 100));
  const advanced = (key: LayoutKey) => {
    const slot = switchSlot(key);
    return !!table && slot !== undefined && !isPlain(table, slot);
  };
  function keyStyle(key: LayoutKey): string | undefined {
    const slot = switchSlot(key);
    if (!table || slot === undefined || !isPlain(table, slot)) return undefined;
    const count = table[SWITCH.ACTUATION][slot];
    const color = depthColor((count / full) * 40);
    const depth = `max(${percent(count)}%, 3px)`;
    const fill = `color-mix(in oklab, ${color} 34%, transparent)`;
    const wash = `color-mix(in oklab, ${color} 12%, transparent)`;
    const base = key.color === '#cccccc' ? 'var(--cap)' : 'var(--cap-mod)';
    return `--cap-fill: linear-gradient(to bottom, ${fill} 0 ${depth}, ${color} ${depth} calc(${depth} + 1.5px), ${wash} calc(${depth} + 1.5px)), ${base}; --depth-color: ${color}`;
  }
</script>

<section class="panel">
  <header>
    <h1>Performance</h1>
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
  {#if !table || !summary}
    <div class="card loading" aria-busy={busy}>
      <p class="muted">{busy ? 'Reading switch settings from the keyboard…' : 'Switch settings could not be read.'}</p>
      {#if !busy}<button type="button" class="btn" onclick={() => store.reload(definition)}>Retry</button>{/if}
    </div>
  {:else}
    <div class="card board-card">
      <div class="toolbar">
        <div class="quick" role="group" aria-label="Select keys">
          <button type="button" class="btn small" onclick={() => setSelection(editable.map(keyId))}>All</button>
          <button
            type="button"
            class="btn small"
            disabled={!store.codes.size}
            onclick={() => setSelection(quickCodes((kc) => [0x1a, 0x04, 0x16, 0x07].includes(kc)))}
          >
            WASD
          </button>
          <button
            type="button"
            class="btn small"
            disabled={!store.codes.size}
            onclick={() => setSelection(quickCodes((kc) => kc >= 4 && kc <= 0x1d))}
          >
            Letters
          </button>
          <button
            type="button"
            class="btn small"
            onclick={() => setSelection(editable.filter((k) => rapidOf(table![SWITCH.MODE][switchSlot(k)!])).map(keyId))}
          >
            Rapid trigger
          </button>
          <button type="button" class="btn small" disabled={!selected.size} onclick={() => (selected = new Set())}>None</button>
        </div>
        <div class="key-legend">
          <span class="ramp"></span> Actuation, shallow → deep
          {#if definition.keys.some(advanced)}<span class="tag adv">Advanced · read-only</span>{/if}
        </div>
      </div>
      <Keyboard
        {definition}
        mode="multi"
        bind:selected
        onselectionchange={setSelection}
        keycodeOf={(key) => store.codes.get(keyId(key))}
        {keyStyle}
        keyClass={(key) => (advanced(key) ? 'ry-advanced' : 'ry-depth')}
      >
        {#snippet keycap(key)}
          {@const slot = switchSlot(key)}
          <span class="legend">{store.label(key)}</span>
          {#if slot !== undefined}
            {#if advanced(key)}<span class="tag adv">ADV</span>
            {:else}
              <span class="meta">
                <span class="val mono">{text(table[SWITCH.ACTUATION][slot])}</span>
                {#if rapidOf(table[SWITCH.MODE][slot])}<span class="tag">RT</span>{/if}
              </span>
            {/if}
          {/if}
        {/snippet}
        {#snippet tooltip(key)}
          {@const slot = switchSlot(key)}
          <strong>{store.label(key)}</strong>
          {#if slot !== undefined}
            {#if advanced(key)}<div>Advanced key · not editable here</div>
            {:else}<div>
                Actuation {formatted(table[SWITCH.ACTUATION][slot])} · {rapidOf(table[SWITCH.MODE][slot]) ? 'Continuous RT' : 'Regular'}
              </div>{/if}
          {/if}
        {/snippet}
      </Keyboard>
      <p class="hint muted">
        Click or drag across keys; drag from empty space to box-select. Ctrl-click toggles, Shift-click adds. Changes are saved to the
        active profile.
      </p>
    </div>
    <div class="card editor">
      <div class="scope">
        <div>
          <span class="eyebrow muted">Editing</span>
          <h2>
            {picked.length ? `${picked.length} ${picked.length === 1 ? 'key' : 'keys'}` : `All plain keys (${targets.length})`}
            <span class="chip">Per key</span>
          </h2>
          <p class="muted">
            {picked.length ? 'Only the selected keys are changed.' : 'No global setting on this board; changes apply to each plain key.'}
          </p>
        </div>
        {#if busy}<span class="chip" aria-live="polite">Saving…</span>{/if}
      </div>
      {#if targets.length === 0}
        <p class="muted">There are no plain keys to edit in this profile.</p>
      {:else}
        {#key scopeId}
          <div class="controls">
            <div class="settings">
              <fieldset>
                <legend>
                  Rapid trigger {#if summary.rapid === undefined}<span class="chip">mixed</span>{/if}
                </legend>
                <div class="modes">
                  {#each [false, true] as on}
                    <label class="mode" class:checked={summary.rapid === on}>
                      <input
                        type="radio"
                        name="ry-rapid"
                        checked={summary.rapid === on}
                        disabled={busy}
                        onchange={() => store.edit(keyboard.royuanProfile, slots, { rapid: on })}
                      />
                      <span>
                        <strong>{on ? 'Continuous rapid trigger' : 'Regular'}</strong><small class="muted">
                          {on
                            ? 'After the first actuation, re-actuates on movement anywhere in the travel until the key is fully released.'
                            : 'Use the fixed actuation point.'}
                        </small>
                      </span>
                    </label>
                  {/each}
                </div>
              </fieldset>
              <DepthControl
                label="Actuation point"
                min={toCounts(model.actuation.min, unitMm)}
                max={toCounts(model.actuation.max, unitMm)}
                value={summary.actuation}
                {unitMm}
                {fullTravel}
                disabled={busy}
                onsettle={depthEdit(SWITCH.ACTUATION, keyboard.royuanProfile, slots)}
              />
              <DepthControl
                label="Bottom dead zone"
                min={0}
                max={toCounts(1, unitMm)}
                value={summary.deadZone}
                {unitMm}
                {fullTravel}
                disabled={busy}
                onsettle={depthEdit(SWITCH.BOTTOM_DEAD_ZONE, keyboard.royuanProfile, slots)}
              />
              <p class="muted hint">
                Rapid trigger ignores movement this close to the bottom. A switch slammed to the bottom bounces back 0.2-0.6 mm, which rapid
                trigger otherwise reads as a release while you are still holding the key; 0.70 mm covered the bounce on a NJ98-CP V4S.
              </p>
              {#if summary.rapid !== false}
                <div class="rt-head">
                  <h3>Rapid trigger sensitivity</h3>
                  <button type="button" class="btn small" aria-pressed={linked} disabled={busy} onclick={toggleLink}>
                    {linked ? 'Linked' : 'Link press & release'}
                  </button>
                </div>
                <DepthControl
                  label="Press sensitivity"
                  min={1}
                  max={toCounts(2, unitMm)}
                  value={summary.press}
                  {unitMm}
                  {fullTravel}
                  disabled={busy}
                  onsettle={depthEdit(SWITCH.RT_PRESS, keyboard.royuanProfile, slots, linked)}
                />
                <DepthControl
                  label="Release sensitivity"
                  min={1}
                  max={toCounts(2, unitMm)}
                  value={summary.release}
                  {unitMm}
                  {fullTravel}
                  disabled={busy}
                  onsettle={depthEdit(SWITCH.RT_RELEASE, keyboard.royuanProfile, slots, linked)}
                />
                <p class="muted hint">The distance the key moves before rapidly pressing or releasing again.</p>
              {/if}
            </div>
            <div class="switch-view">
              <h3>Switch travel</h3>
              <span class="mono readout">{live === undefined ? '–' : formatted(live)}</span>
              <div class="rail" role="img" aria-label="Switch travel and actuation depth">
                <span class="fill" style:height="{live === undefined ? 0 : percent(live)}%"></span>
                {#if summary.deadZone}<span class="dead" style:height="{percent(summary.deadZone)}%"></span>{/if}
                {#if summary.actuation !== undefined}<span class="mark" style:top="{percent(summary.actuation)}%" title="Actuation point"
                  ></span>{/if}
                {#if live !== undefined}<span class="position" style:top="{percent(live)}%"></span>{/if}
                <span class="top mono">{formatted(0)}</span><span class="bottom mono">{formatted(full)}</span>
              </div>
              <p class="muted hint">
                {!activeKey
                  ? 'Select one key to see it live.'
                  : streamError
                    ? `Live travel unavailable: ${streamError}`
                    : status === 'paused'
                      ? 'Paused while hidden.'
                      : status === 'starting'
                        ? 'Starting stream…'
                        : live === undefined
                          ? `Move ${store.label(activeKey)} to see its travel.`
                          : store.label(activeKey)}
              </p>
              <p class="hint muted">The accent line marks actuation; the shaded bottom band marks the dead zone.</p>
            </div>
          </div>
        {/key}
      {/if}
    </div>
  {/if}
</section>

<style>
  header,
  .toolbar,
  .key-legend,
  .quick,
  .profiles,
  .scope,
  .rt-head {
    display: flex;
    align-items: center;
    flex-wrap: wrap;
    gap: 8px;
  }
  .toolbar,
  .scope,
  .rt-head {
    justify-content: space-between;
  }
  .profiles .active {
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
  .btn.small {
    padding: 4px 10px;
    font-size: 12px;
  }
  .key-legend,
  .hint {
    font-size: 12px;
    color: var(--fg-muted);
  }
  .ramp {
    width: 65px;
    height: 8px;
    border-radius: 3px;
    background: linear-gradient(to right, var(--travel-0), var(--travel-1), var(--travel-2), var(--travel-3));
  }
  .legend {
    max-width: 100%;
    overflow: hidden;
    white-space: nowrap;
    text-overflow: ellipsis;
    font-size: 10px;
    color: var(--fg-muted);
  }
  .meta {
    display: flex;
    align-items: center;
    gap: 3px;
  }
  .val {
    font-size: 11px;
    font-weight: 600;
  }
  .tag {
    font-size: 9px;
    font-weight: 600;
    color: var(--accent);
    background: var(--accent-soft);
    padding: 0 3px;
    border-radius: 3px;
  }
  .tag.adv {
    color: var(--warning);
    background: color-mix(in srgb, var(--warning) 20%, transparent);
  }
  .board-card :global(.key.ry-depth) {
    --cap-border: color-mix(in oklab, var(--depth-color) 60%, var(--cap-edge, var(--border)));
  }
  .board-card :global(.key.ry-advanced) {
    --cap-fill: repeating-linear-gradient(135deg, var(--cap-mod) 0 5px, color-mix(in srgb, var(--warning) 12%, var(--cap-mod)) 5px 8px);
    cursor: not-allowed;
  }
  .hint,
  .scope p {
    margin: 0;
  }
  .scope {
    border-bottom: 1px solid var(--border);
    padding-bottom: 14px;
  }
  .scope h2 {
    display: flex;
    align-items: center;
    gap: 8px;
    margin: 4px 0;
  }
  .scope p {
    font-size: 12px;
  }
  .eyebrow {
    font-size: 11px;
    text-transform: uppercase;
    font-weight: 600;
    letter-spacing: 0.06em;
  }
  .editor {
    container: ry-editor / inline-size;
    gap: 18px;
  }
  .controls {
    display: grid;
    grid-template-columns: minmax(0, 1fr) minmax(180px, 240px);
    gap: 30px;
  }
  .settings {
    display: flex;
    flex-direction: column;
    gap: 16px;
  }
  fieldset {
    padding: 0;
    margin: 0;
    border: 0;
    min-width: 0;
  }
  legend {
    font-size: 13px;
    font-weight: 600;
    margin-bottom: 8px;
  }
  .modes {
    display: flex;
    gap: 8px;
    flex-wrap: wrap;
  }
  .mode {
    display: flex;
    flex: 1 1 150px;
    align-items: flex-start;
    gap: 8px;
    padding: 10px;
    cursor: pointer;
    border: 1px solid var(--border);
    border-radius: var(--radius-sm);
  }
  .mode.checked {
    border-color: var(--accent);
    background: var(--accent-soft);
  }
  .mode span {
    display: grid;
    gap: 2px;
  }
  .mode small {
    font-size: 11px;
  }
  .rt-head {
    border-top: 1px solid var(--border);
    padding-top: 14px;
  }
  .switch-view {
    padding: 12px;
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 12px;
    text-align: center;
    background: var(--bg-raised);
    border-radius: var(--radius);
  }
  .readout {
    font-size: 20px;
  }
  .rail {
    height: 220px;
    width: 36px;
    position: relative;
    border: 1px solid var(--border);
    border-radius: var(--radius-sm);
    background: var(--bg);
  }
  .rail > span {
    position: absolute;
  }
  .fill {
    left: 0;
    right: 0;
    top: 0;
    background: color-mix(in srgb, var(--travel-1) 40%, transparent);
    border-radius: var(--radius-sm);
  }
  .dead {
    bottom: 0;
    left: 0;
    right: 0;
    background: repeating-linear-gradient(135deg, transparent 0 3px, var(--border) 3px 5px);
  }
  .mark,
  .position {
    left: -5px;
    right: -5px;
    border-top: 2px solid var(--accent);
  }
  .position {
    border-color: var(--travel-1);
    border-width: 3px;
  }
  .top,
  .bottom {
    left: calc(100% + 8px);
    font-size: 10px;
    white-space: nowrap;
    color: var(--fg-muted);
  }
  .top {
    top: -5px;
  }
  .bottom {
    bottom: -5px;
  }
  @container ry-editor (max-width: 580px) {
    .controls {
      grid-template-columns: 1fr;
    }
  }
</style>
