<script lang="ts">
  import { onMount } from 'svelte';
  import Keyboard from '../../components/Keyboard.svelte';
  import TravelControls from '../../components/he/TravelControls.svelte';
  import type { LiveReading } from '../../components/he/TravelTrack.svelte';
  import type { TravelPreset } from '../../components/he/presets';
  import { depthColor } from '../../components/he/travel';
  import { watchTravel, type StreamStatus } from '../../components/royuan/stream';
  import { switchesFor } from '../../components/royuan/switches.svelte';
  import {
    formatDepth,
    fromTenths,
    isPlain,
    rapidOf,
    summarize,
    switchSlot,
    toCounts,
    toTenths,
    type DepthColumn,
  } from '../../components/royuan/travel';
  import { keyId, type LayoutKey } from '../../device/layout';
  import { BasicMode } from '../../protocol/analog';
  import { SWITCH } from '../../protocol/royuan';
  import { appearance, travelUnitSuffix } from '../../state/appearance.svelte';
  import { keyboard } from '../../state/keyboard.svelte';

  const session = keyboard.royuan!;
  const definition = keyboard.definition!;
  const { api, model, unitMm } = session;
  const { fullTravel } = model;
  const full = toCounts(fullTravel, unitMm);
  const span = toTenths(full, unitMm);
  const step = Number((unitMm * 10).toFixed(4));
  const actMinCounts = toCounts(model.actuation.min, unitMm);
  const actMaxCounts = toCounts(model.actuation.max, unitMm);
  const rtMaxCounts = toCounts(2, unitMm);
  const dzMaxCounts = toCounts(1, unitMm);
  const modes = [BasicMode.Regular, BasicMode.RapidContinuous];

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
  const activeKey = $derived(picked.length === 1 ? picked[0] : undefined);
  const activeSlot = $derived(activeKey ? switchSlot(activeKey) : undefined);

  let liveCounts = $state<number>();
  let status = $state<StreamStatus>('paused');
  let streamError = $state<string>();

  onMount(() => {
    void store.reload(definition);
  });

  $effect(() => {
    const slot = activeSlot;
    liveCounts = undefined;
    streamError = undefined;
    if (slot === undefined) return;
    return watchTravel(
      api,
      (s, v) => {
        if (s === slot) liveCounts = v;
      },
      (state, error) => {
        status = state;
        streamError = error;
        if (state !== 'streaming') liveCounts = undefined;
      },
    );
  });

  const live = $derived<LiveReading | null>(liveCounts === undefined ? null : { travel: toTenths(liveCounts, unitMm), pressed: false });
  const liveStatus = $derived(
    !activeKey
      ? 'Select one key to see it live'
      : streamError
        ? `Live view stopped: ${streamError}`
        : status === 'paused'
          ? 'Paused while hidden'
          : status === 'starting'
            ? 'Starting stream…'
            : liveCounts === undefined
              ? `Move ${store.label(activeKey)} to see it live`
              : store.label(activeKey),
  );

  function setSelection(ids: Iterable<string>) {
    const wanted = new Set(ids);
    selected = new Set(editable.map(keyId).filter((id) => wanted.has(id)));
  }

  async function switchProfile(index: number) {
    if (busy || keyboard.royuanProfile === index) return;
    selected = new Set();
    await store.reload(definition, index);
  }

  const clampCounts = (tenths: number, min: number, max: number) => Math.min(max, Math.max(min, fromTenths(tenths, unitMm)));

  function depthEdit(column: DepthColumn, min: number, max: number, link = false) {
    const profile = keyboard.royuanProfile;
    const target = slots;
    return (tenths: number) => store.edit(profile, target, { column, value: clampCounts(tenths, min, max), linked: link });
  }

  function applyPreset(p: TravelPreset): Promise<void> {
    const rapid = p.mode !== BasicMode.Regular;
    return store.edit(keyboard.royuanProfile, slots, {
      preset: {
        rapid,
        actuation: clampCounts(p.actuation, actMinCounts, actMaxCounts),
        press: rapid ? clampCounts(p.rtPress, 1, rtMaxCounts) : undefined,
        release: rapid ? clampCounts(p.rtRelease, 1, rtMaxCounts) : undefined,
      },
    });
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
          <TravelControls
            {modes}
            mode={summary.rapid === undefined ? undefined : summary.rapid ? BasicMode.RapidContinuous : BasicMode.Regular}
            actuation={summary.actuation === undefined ? undefined : toTenths(summary.actuation, unitMm)}
            rtPress={summary.press === undefined ? undefined : toTenths(summary.press, unitMm)}
            rtRelease={summary.release === undefined ? undefined : toTenths(summary.release, unitMm)}
            linked={summary.linked}
            {span}
            {step}
            actuationMin={toTenths(actMinCounts, unitMm)}
            actuationMax={toTenths(actMaxCounts, unitMm)}
            sensitivityMin={toTenths(1, unitMm)}
            sensitivityMax={toTenths(rtMaxCounts, unitMm)}
            bottomDeadZone={summary.deadZone === undefined ? undefined : toTenths(summary.deadZone, unitMm)}
            bottomDeadZoneMax={toTenths(dzMaxCounts, unitMm)}
            showRelease={false}
            livePressedKnown={false}
            disabled={busy}
            {live}
            {liveStatus}
            onmode={(m) => store.edit(keyboard.royuanProfile, slots, { rapid: m !== BasicMode.Regular })}
            onactuation={depthEdit(SWITCH.ACTUATION, actMinCounts, actMaxCounts)}
            onpress={(v, link) => depthEdit(SWITCH.RT_PRESS, 1, rtMaxCounts, link)(v)}
            onrelease={depthEdit(SWITCH.RT_RELEASE, 1, rtMaxCounts)}
            onlink={() => store.edit(keyboard.royuanProfile, slots, { link: true })}
            onbottomdeadzone={depthEdit(SWITCH.BOTTOM_DEAD_ZONE, 0, dzMaxCounts)}
            onpreset={applyPreset}
          />
        {/key}
      {/if}
    </div>
  {/if}
</section>

<style>
  header,
  .toolbar,
  .key-legend,
  .scope,
  .profiles,
  .quick {
    display: flex;
    align-items: center;
    flex-wrap: wrap;
    gap: 8px;
  }
  header,
  .toolbar,
  .scope {
    justify-content: space-between;
  }
  .profiles .btn.active {
    border-color: var(--accent);
    color: var(--accent);
  }
  .dot {
    width: 6px;
    height: 6px;
    border-radius: 50%;
    background: var(--success);
  }
  .loading {
    align-items: flex-start;
  }
  .btn.small {
    padding: 4px 10px;
    font-size: 12px;
  }
  .key-legend {
    font-size: 11px;
    color: var(--fg-muted);
  }
  .ramp {
    width: 56px;
    height: 7px;
    border-radius: 4px;
    background: linear-gradient(to right, var(--travel-0), var(--travel-1), var(--travel-2), var(--travel-3));
  }
  .legend {
    font-size: 10px;
    color: var(--fg-muted);
    max-width: 100%;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .meta {
    display: flex;
    align-items: baseline;
    gap: 3px;
  }
  .val {
    font-size: 11px;
    font-variant-numeric: tabular-nums;
  }
  .tag {
    font-size: 9px;
    line-height: 1.1;
    padding: 1px 3px;
    border-radius: 3px;
    background: color-mix(in oklab, var(--accent) 22%, transparent);
    color: var(--accent);
  }
  .tag.adv {
    background: color-mix(in oklab, var(--fg-muted) 20%, transparent);
    color: var(--fg-muted);
  }
  :global(.key.ry-depth) {
    border-color: color-mix(in oklab, var(--depth-color, var(--border)) 45%, var(--border));
  }
  :global(.key.ry-advanced) {
    opacity: 0.65;
  }
  .hint {
    margin: 0;
    font-size: 12px;
  }
  .editor {
    container-type: inline-size;
    container-name: editor;
    gap: 18px;
  }
  .scope {
    align-items: flex-start;
  }
  .scope h2 {
    display: flex;
    align-items: center;
    gap: 8px;
    margin: 2px 0 4px;
  }
  .scope p {
    margin: 0;
    font-size: 13px;
  }
  .eyebrow {
    font-size: 11px;
    text-transform: uppercase;
    letter-spacing: 0.06em;
  }
</style>
