<script lang="ts">
  import { onMount } from 'svelte';
  import Keyboard from '../components/Keyboard.svelte';
  import ProfileBar from '../components/he/ProfileBar.svelte';
  import TravelControls from '../components/he/TravelControls.svelte';
  import type { LiveReading } from '../components/he/TravelTrack.svelte';
  import { legends } from '../components/he/legends.svelte';
  import { TravelPoller } from '../components/he/poller';
  import { presetPatch, type TravelPreset } from '../components/he/presets';
  import {
    ADVANCED_LABEL,
    MODE_LABEL,
    MODE_SHORT,
    USE_GLOBAL,
    depthColor,
    globalSetting,
    isRapid,
    overridesGlobal,
    planKeyWrites,
    pressPatch,
    summarize,
    type TravelPatch,
  } from '../components/he/travel';
  import { toDisplayText } from '../components/he/vertical';
  import { keyId, type LayoutKey } from '../device/layout';
  import {
    AdvancedMode,
    BasicMode,
    FULL_TRAVEL,
    resolveKeyConfig,
    type KeyConfig,
    type MatrixPos,
    type ResolvedKeyConfig,
  } from '../protocol/analog';
  import { appearance, formatTravel } from '../state/appearance.svelte';
  import { keyboard } from '../state/keyboard.svelte';
  import { profiles } from '../state/profiles.svelte';

  const definition = keyboard.definition!;
  const analog = keyboard.analog!;

  let selected = $state(new Set<string>());

  onMount(() => {
    void profiles.ensureLoaded();
    void legends.ensureLoaded();
  });

  const profile = $derived(profiles.current);
  const profileName = $derived(profile?.name || `Profile ${profiles.editing + 1}`);
  const modes = $derived(
    keyboard.continuousRapidTrigger
      ? [BasicMode.Regular, BasicMode.Rapid, BasicMode.RapidContinuous]
      : [BasicMode.Regular, BasicMode.Rapid],
  );
  const stored = (key: MatrixPos): KeyConfig | undefined => profile?.keys[key.row]?.[key.col];
  const isAdvanced = (key: MatrixPos) => (stored(key)?.advanced ?? AdvancedMode.None) !== AdvancedMode.None;

  const editable = $derived(definition.keys.filter((k) => !isAdvanced(k)));
  const selectedKeys = $derived(definition.keys.filter((k) => selected.has(keyId(k)) && !isAdvanced(k)));
  const summary = $derived(profile ? summarize(profile, selectedKeys) : undefined);
  const global = $derived(profile ? globalSetting(profile) : undefined);
  const resolved = $derived.by(() => {
    const out = new Map<string, ResolvedKeyConfig>();
    if (profile) for (const k of definition.keys) out.set(keyId(k), resolveKeyConfig(profile, profile.keys[k.row][k.col]));
    return out;
  });
  const overriddenCount = $derived(editable.filter((k) => overridesGlobal(stored(k)!)).length);
  const advancedCount = $derived(definition.keys.length - editable.length);
  const scope = $derived(summary && summary.count > 0 ? 'keys' : 'global');

  /** Keys in an advanced mode are edited on the Advanced keys page; never let them into the selection. */
  function setSelection(ids: Iterable<string>) {
    const editableIds = new Set(editable.map(keyId));
    selected = new Set([...ids].filter((id) => editableIds.has(id)));
  }

  // Changes run one after another: each write is planned from the profile as re-read after the
  // previous one, so a quick second edit never re-sends values the first one just replaced.
  let queue: Promise<unknown> = Promise.resolve();
  function serial(op: () => Promise<unknown>): Promise<unknown> {
    queue = queue.then(op, op);
    return queue;
  }

  function changeGlobal(what: string, patch: TravelPatch): Promise<unknown> {
    const index = profiles.editing;
    return serial(async () => {
      const p = profiles.list[index];
      if (!p) return;
      const g = { ...p.global, ...patch };
      await profiles.change(index, what, () => analog.setTravel(index, g.mode, g.actuation, g.rtPress, g.rtRelease, 'global'));
    });
  }

  function changeKeys(what: string, patch: TravelPatch | ((r: ResolvedKeyConfig) => TravelPatch)): Promise<unknown> {
    const index = profiles.editing;
    const keys = selectedKeys.map(({ row, col }) => ({ row, col }));
    if (keys.length === 0) return Promise.resolve();
    return serial(async () => {
      const p = profiles.list[index];
      if (!p) return;
      const writes = planKeyWrites(p, keys, patch);
      await profiles.change(index, what, async () => {
        for (const w of writes) await analog.setTravel(index, w.mode, w.actuation, w.rtPress, w.rtRelease, w.keys);
      });
    });
  }

  function applyPreset(p: TravelPreset): Promise<unknown> {
    return scope === 'global'
      ? changeGlobal(`Applying “${p.name}” to all keys`, presetPatch(p, 'global'))
      : changeKeys(`Applying “${p.name}”`, presetPatch(p, 'keys'));
  }

  // ---- live travel of the one selected key ----

  const liveKey = $derived(selectedKeys.length === 1 ? selectedKeys[0] : undefined);
  let live = $state<LiveReading | null>(null);
  let liveError = $state<string | null>(null);

  $effect(() => {
    const key = liveKey;
    live = null;
    liveError = null;
    if (!key) return;
    const poller = new TravelPoller(analog, {
      keys: [{ row: key.row, col: key.col }],
      focus: () => null,
      // One key needs no faster than the display refresh; the rest of the time the transport is free for edits.
      minSweepMs: 16,
      onSample: (_, reading) => {
        if (live?.travel !== reading.travel || live.pressed !== reading.pressed)
          live = { travel: reading.travel, pressed: reading.pressed };
      },
      onError: (error) => {
        live = null;
        liveError = error instanceof Error ? error.message : String(error);
      },
    });
    // The poller itself pauses while the tab is hidden; leaving the page or the key stops it.
    poller.start();
    return () => poller.stop();
  });

  const liveStatus = $derived(
    liveError ? `Live view stopped: ${liveError}` : selectedKeys.length !== 1 ? 'Select one key to see it live' : undefined,
  );

  // ---- board ----

  const quick = $derived([
    { label: 'All', ids: () => editable.map(keyId) },
    { label: 'WASD', ids: () => legends.wasd(), needsLegends: true },
    { label: 'Letters', ids: () => legends.letters(), needsLegends: true },
    { label: 'Customised', ids: () => editable.filter((k) => overridesGlobal(stored(k)!)).map(keyId) },
  ]);

  function keyClass(key: LayoutKey): string {
    const s = stored(key);
    const classes = [];
    if (s) classes.push(s.advanced !== AdvancedMode.None ? 'he-adv' : overridesGlobal(s) ? 'he-own' : 'he-global');
    if (live?.pressed && liveKey === key) classes.push('pressed');
    return classes.join(' ');
  }

  /**
   * Keys with their own setting are washed in the shallow→deep ramp colour of their actuation point and filled
   * from the top down to that depth, so shallow and deep keys read apart at a glance.
   */
  function depthStyle(key: LayoutKey): string | undefined {
    const s = stored(key);
    const r = resolved.get(keyId(key));
    if (!s || !r || s.advanced !== AdvancedMode.None || !overridesGlobal(s)) return undefined;
    const color = depthColor(r.actuation);
    const depth = `max(${(r.actuation / FULL_TRAVEL) * 100}%, 3px)`;
    const fill = `color-mix(in oklab, ${color} 34%, transparent)`;
    const wash = `color-mix(in oklab, ${color} 12%, transparent)`;
    const base = key.color !== '#cccccc' ? 'var(--cap-mod)' : 'var(--cap)';
    const gradient = `linear-gradient(to bottom, ${fill} 0 ${depth}, ${color} ${depth} calc(${depth} + 1.5px), ${wash} calc(${depth} + 1.5px))`;
    return `--cap-fill: ${gradient}, ${base}; --depth-color: ${color}`;
  }

  const LEGEND_STOPS = [0, 1, 2, 3].map((i) => `var(--travel-${i})`).join(', ');
</script>

<section class="panel">
  <header>
    <h1>Performance</h1>
    {#if profiles.list.length}<ProfileBar />{/if}
  </header>

  {#if !profile || !global || !summary}
    <div class="card loading" aria-busy="true">
      <p class="muted">
        {profiles.loading ? 'Reading profiles from the keyboard…' : 'Profiles could not be read. Reconnect the keyboard to try again.'}
      </p>
    </div>
  {:else}
    <div class="card board-card">
      <div class="toolbar">
        <div class="quick" role="group" aria-label="Select keys">
          {#each quick as q (q.label)}
            <button
              type="button"
              class="btn small"
              disabled={q.needsLegends && legends.codes.size === 0}
              onclick={() => setSelection(q.ids())}
            >
              {q.label}
            </button>
          {/each}
          <button type="button" class="btn small" disabled={selected.size === 0} onclick={() => (selected = new Set())}>None</button>
        </div>
        <div class="key-legend" aria-label="Legend">
          <span class="ramp-item">
            <span class="ramp-end mono">{toDisplayText(1, appearance.travelUnit)}</span>
            <i class="ramp" style:background="linear-gradient(to right, {LEGEND_STOPS})"></i>
            <span class="ramp-end mono">{toDisplayText(FULL_TRAVEL, appearance.travelUnit)}</span>
            <span>Own actuation, shallow → deep · {overriddenCount}</span>
          </span>
          <span><i class="sw global"></i>Global {formatTravel(global.actuation)}</span>
          {#if advancedCount}<span><i class="sw adv"></i><a href="#/advanced">Advanced keys</a> · {advancedCount}</span>{/if}
        </div>
      </div>
      <div class="board">
        <Keyboard
          {definition}
          mode="multi"
          bind:selected
          onselectionchange={(s) => setSelection(s)}
          {keyClass}
          keyStyle={depthStyle}
          keycodeOf={(k) => legends.codes.get(keyId(k))}
        >
          {#snippet keycap(key)}
            {@const s = stored(key)}
            {@const r = resolved.get(keyId(key))}
            <span class="legend">{legends.label(key)}</span>
            {#if s && s.advanced !== AdvancedMode.None}
              <span class="meta"><span class="adv-tag">{ADVANCED_LABEL[s.advanced as AdvancedMode]}</span></span>
            {:else if r}
              <span class="meta">
                <span class="val">{toDisplayText(r.actuation, appearance.travelUnit)}</span>
                {#if MODE_SHORT[r.mode]}
                  <span class="mode-tag" class:crt={r.mode === BasicMode.RapidContinuous} class:inherited={s?.mode === BasicMode.Global}>
                    {MODE_SHORT[r.mode]}
                  </span>
                {/if}
              </span>
            {/if}
          {/snippet}
          {#snippet tooltip(key)}
            {@const s = stored(key)}
            {@const r = resolved.get(keyId(key))}
            <strong>{legends.label(key) || `Key ${keyId(key)}`}</strong>
            {#if s && s.advanced !== AdvancedMode.None}
              <div>{ADVANCED_LABEL[s.advanced as AdvancedMode]}: edit on the Advanced keys page</div>
            {:else if s && r}
              <div>
                {MODE_LABEL[r.mode]} · actuates at {formatTravel(r.actuation)}{#if isRapid(r.mode)}
                  · RT {formatTravel(r.rtPress)}{r.rtRelease === r.rtPress ? '' : ` / ${formatTravel(r.rtRelease)}`}{/if}
              </div>
              <div class="muted">{overridesGlobal(s) ? 'Own setting' : 'Follows the global setting'}</div>
            {/if}
          {/snippet}
        </Keyboard>
      </div>
      <p class="hint muted">
        Click a key or drag across keys; drag from empty space to box-select. Ctrl-click toggles, Shift-click adds. Changes are saved to the
        keyboard as you make them.
      </p>
    </div>

    <div class="card editor">
      <div class="scope" class:keys={scope === 'keys'}>
        <div class="scope-main">
          <span class="eyebrow">Editing</span>
          {#if scope === 'global'}
            <h2>All keys <span class="badge">Global</span></h2>
            <p class="muted">
              Every key without its own setting in “{profileName}”{overriddenCount ? `; ${overriddenCount} keys have their own` : ''}.
              Select keys on the board to give them their own.
            </p>
          {:else}
            <h2>{summary.count} {summary.count === 1 ? 'key' : 'keys'} <span class="badge own">Per key</span></h2>
            <p class="muted">
              {summary.overridden === 0
                ? 'Following the global setting until you change something here.'
                : summary.overridden === summary.count
                  ? `${summary.count === 1 ? 'Has its' : 'All have their'} own setting.`
                  : `${summary.overridden} of them ${summary.overridden === 1 ? 'has its' : 'have their'} own setting.`}
            </p>
          {/if}
        </div>
        <div class="scope-actions">
          {#if scope === 'keys'}
            <button
              type="button"
              class="btn small"
              disabled={summary.overridden === 0}
              title="Remove these keys' own settings so they follow the global setting"
              onclick={() => changeKeys('Restoring global setting', USE_GLOBAL)}
            >
              Reset to global
            </button>
            <button type="button" class="btn small" onclick={() => (selected = new Set())}>← Back to all keys</button>
          {:else}
            <button type="button" class="btn small" disabled={legends.codes.size === 0} onclick={() => setSelection(legends.wasd())}>
              Select WASD
            </button>
          {/if}
        </div>
      </div>

      {#key `${profiles.editing}:${scope === 'global' ? 'global' : selectedKeys.map(keyId).join('|')}`}
        {#if scope === 'global'}
          <TravelControls
            {modes}
            mode={global.mode}
            actuation={global.actuation}
            rtPress={global.rtPress}
            rtRelease={global.rtRelease}
            linked={global.linked}
            {liveStatus}
            onmode={(m) => changeGlobal('Setting global mode', { mode: m })}
            onactuation={(v) => changeGlobal('Setting global actuation', { actuation: v })}
            onpress={(v) => changeGlobal('Setting global sensitivity', pressPatch('global', v, global.linked))}
            onrelease={(v) => changeGlobal('Setting global release sensitivity', { rtRelease: v })}
            onlink={() => changeGlobal('Linking release sensitivity', { rtRelease: 0 })}
            onpreset={applyPreset}
          />
        {:else}
          <TravelControls
            {modes}
            mode={summary.mode}
            actuation={summary.actuation}
            rtPress={summary.rtPress}
            rtRelease={summary.rtRelease}
            linked={summary.linked}
            inherits={summary.inherits}
            {live}
            {liveStatus}
            onmode={(m) => changeKeys('Setting key mode', { mode: m })}
            onactuation={(v) => changeKeys('Setting actuation', { actuation: v })}
            onpress={(v) => changeKeys('Setting sensitivity', pressPatch('keys', v, summary.linked))}
            onrelease={(v) => changeKeys('Setting release sensitivity', { rtRelease: v })}
            onlink={() => changeKeys('Linking release sensitivity', (r) => ({ rtRelease: r.rtPress }))}
            onpreset={applyPreset}
          />
        {/if}
      {/key}
    </div>
  {/if}
</section>

<style>
  .panel > header {
    flex-wrap: wrap;
  }
  .loading {
    min-height: 120px;
    justify-content: center;
  }
  .toolbar {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
    flex-wrap: wrap;
  }
  .quick {
    display: flex;
    gap: 6px;
    flex-wrap: wrap;
  }
  .btn.small {
    padding: 4px 10px;
    font-size: 12px;
  }
  .key-legend {
    display: flex;
    flex-wrap: wrap;
    gap: 6px 16px;
    font-size: 12px;
    color: var(--fg-muted);
  }
  .key-legend span {
    display: inline-flex;
    align-items: center;
    gap: 6px;
  }
  .ramp {
    width: 64px;
    height: 8px;
    border-radius: 2px;
  }
  .ramp-end {
    font-size: 10px;
  }
  .sw {
    width: 12px;
    height: 12px;
    border-radius: 3px;
    border: 1px solid var(--cap-edge, var(--border));
    background: var(--cap);
  }
  .sw.adv {
    background: repeating-linear-gradient(135deg, var(--cap-mod) 0 3px, color-mix(in srgb, var(--warning) 30%, var(--cap-mod)) 3px 5px);
  }
  .board {
    padding: 4px 0;
  }
  .hint {
    margin: 0;
    font-size: 12px;
  }

  /* Keycap content (rendered inside Keyboard's buttons): legend top-left, values along the bottom. */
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
    align-items: center;
    gap: 4px;
  }
  .val {
    font-family: var(--font-mono);
    font-size: 11px;
    font-variant-numeric: tabular-nums;
    color: var(--fg-muted);
  }
  .mode-tag,
  .adv-tag {
    font-size: 9px;
    font-weight: 600;
    letter-spacing: 0.04em;
    padding: 0 3px;
    border-radius: 3px;
    background: var(--accent-soft);
    color: var(--accent);
  }
  .mode-tag.crt {
    background: color-mix(in srgb, var(--travel-3) 22%, transparent);
    color: var(--travel-3);
  }
  .mode-tag.inherited {
    background: transparent;
    color: var(--fg-muted);
  }
  .adv-tag {
    background: color-mix(in srgb, var(--warning) 20%, transparent);
    color: var(--warning);
  }
  .board :global(.key.he-own) {
    --cap-border: color-mix(in oklab, var(--depth-color) 60%, var(--cap-edge, var(--border)));
  }
  .board :global(.key.he-own .val) {
    color: var(--fg);
    font-weight: 600;
  }
  .board :global(.key.he-adv) {
    --cap-fill: repeating-linear-gradient(135deg, var(--cap-mod) 0 5px, color-mix(in srgb, var(--warning) 12%, var(--cap-mod)) 5px 8px);
    cursor: not-allowed;
  }

  .editor {
    container: editor / inline-size;
    gap: 20px;
  }
  .scope {
    display: flex;
    align-items: flex-start;
    justify-content: space-between;
    gap: 16px;
    flex-wrap: wrap;
    padding-bottom: 16px;
    border-bottom: 1px solid var(--border);
  }
  .scope-main {
    display: flex;
    flex-direction: column;
    gap: 2px;
    min-width: 0;
  }
  .eyebrow {
    font-size: 11px;
    font-weight: 600;
    text-transform: uppercase;
    letter-spacing: 0.06em;
    color: var(--fg-muted);
  }
  .scope h2 {
    display: flex;
    align-items: center;
    gap: 8px;
    font-size: 18px;
  }
  .badge {
    font-size: 11px;
    font-weight: 500;
    letter-spacing: 0;
    padding: 1px 8px;
    border-radius: 999px;
    border: 1px solid var(--border);
    color: var(--fg-muted);
  }
  .badge.own {
    border-color: var(--accent);
    color: var(--accent);
    background: var(--accent-soft);
  }
  .scope p {
    margin: 2px 0 0;
    font-size: 12px;
    max-width: 70ch;
  }
  .scope-actions {
    display: flex;
    gap: 6px;
    flex-wrap: wrap;
  }
</style>
