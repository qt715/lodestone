<script lang="ts">
  import { onMount } from 'svelte';
  import Keyboard from '../components/Keyboard.svelte';
  import ProfileBar from '../components/he/ProfileBar.svelte';
  import TravelControls from '../components/he/TravelControls.svelte';
  import { legends } from '../components/he/legends.svelte';
  import {
    ADVANCED_LABEL,
    MODE_SHORT,
    USE_GLOBAL,
    globalSetting,
    mm,
    overridesGlobal,
    planKeyWrites,
    pressPatch,
    summarize,
    type TravelPatch,
  } from '../components/he/travel';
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

  const quick = $derived([
    { label: 'All', ids: () => editable.map(keyId) },
    { label: 'WASD', ids: () => legends.wasd(), needsLegends: true },
    { label: 'Letters', ids: () => legends.letters(), needsLegends: true },
    { label: 'Customised', ids: () => editable.filter((k) => overridesGlobal(stored(k)!)).map(keyId) },
  ]);

  function keyClass(key: LayoutKey): string {
    const s = stored(key);
    if (!s) return '';
    if (s.advanced !== AdvancedMode.None) return 'he-adv';
    return overridesGlobal(s) ? 'he-own' : 'he-global';
  }

  function depthStyle(key: LayoutKey): string | undefined {
    const r = resolved.get(keyId(key));
    return r ? `--act: ${r.actuation / FULL_TRAVEL}` : undefined;
  }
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
        <div class="row">
          <span class="select-label">Select</span>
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
          <span><i class="sw global"></i>Global setting</span>
          <span><i class="sw own"></i>Own setting · {overriddenCount}</span>
          {#if advancedCount}<span><i class="sw adv"></i><a href="#/advanced">Advanced keys</a> · {advancedCount}</span>{/if}
        </div>
      </div>
      <div class="board">
        <Keyboard {definition} mode="multi" bind:selected onselectionchange={(s) => setSelection(s)} {keyClass} keyStyle={depthStyle}>
          {#snippet keycap(key)}
            {@const s = stored(key)}
            {@const r = resolved.get(keyId(key))}
            <span class="legend">{legends.label(key)}</span>
            {#if s && s.advanced !== AdvancedMode.None}
              <span class="adv-tag">{ADVANCED_LABEL[s.advanced as AdvancedMode]}</span>
            {:else if r}
              <span class="val">{mm(r.actuation)}</span>
              {#if MODE_SHORT[r.mode]}
                <span class="mode-tag" class:crt={r.mode === BasicMode.RapidContinuous} class:inherited={s?.mode === BasicMode.Global}>
                  {MODE_SHORT[r.mode]}
                </span>
              {/if}
              <span class="depth" aria-hidden="true"></span>
            {/if}
          {/snippet}
        </Keyboard>
      </div>
      <p class="hint muted">
        Click a key, drag across keys, Ctrl-click to toggle, Shift-click to add. Changes are saved to the keyboard as you make them.
      </p>
    </div>

    <div class="editors">
      <div class="card">
        <div class="card-head">
          <h2>Global</h2>
          <span class="muted">Every key without its own setting in “{profile.name || `Profile ${profiles.editing + 1}`}”</span>
        </div>
        <TravelControls
          {modes}
          mode={global.mode}
          actuation={global.actuation}
          rtPress={global.rtPress}
          rtRelease={global.rtRelease}
          linked={global.linked}
          onmode={(m) => changeGlobal('Setting global mode', { mode: m })}
          onactuation={(v) => changeGlobal('Setting global actuation', { actuation: v })}
          onpress={(v) => changeGlobal('Setting global sensitivity', pressPatch('global', v, global.linked))}
          onrelease={(v) => changeGlobal('Setting global release sensitivity', { rtRelease: v })}
          onlink={() => changeGlobal('Linking release sensitivity', { rtRelease: 0 })}
        />
      </div>

      <div class="card">
        {#if summary.count === 0}
          <div class="card-head"><h2>Selected keys</h2></div>
          <div class="empty">
            <p>
              Select keys on the board to give them their own actuation point or rapid trigger, for example a light WASD with continuous
              rapid trigger and a deeper, safer Esc.
            </p>
            <div class="row">
              <button type="button" class="btn" disabled={legends.codes.size === 0} onclick={() => setSelection(legends.wasd())}>
                Select WASD
              </button>
              <button
                type="button"
                class="btn"
                disabled={overriddenCount === 0}
                onclick={() => setSelection(editable.filter((k) => overridesGlobal(stored(k)!)).map(keyId))}
              >
                Select customised keys
              </button>
            </div>
          </div>
        {:else}
          <div class="card-head">
            <h2>{summary.count} {summary.count === 1 ? 'key' : 'keys'}</h2>
            <span class="muted">
              {summary.overridden === 0
                ? 'following the global setting'
                : summary.overridden === summary.count
                  ? 'with their own setting'
                  : `${summary.overridden} with their own setting`}
            </span>
            <button
              type="button"
              class="btn small reset"
              disabled={summary.overridden === 0}
              onclick={() => changeKeys('Restoring global setting', USE_GLOBAL)}
            >
              Use global
            </button>
          </div>
          <TravelControls
            {modes}
            mode={summary.mode}
            actuation={summary.actuation}
            rtPress={summary.rtPress}
            rtRelease={summary.rtRelease}
            linked={summary.linked}
            inherits={summary.inherits}
            onmode={(m) => changeKeys('Setting key mode', { mode: m })}
            onactuation={(v) => changeKeys('Setting actuation', { actuation: v })}
            onpress={(v) => changeKeys('Setting sensitivity', pressPatch('keys', v, summary.linked))}
            onrelease={(v) => changeKeys('Setting release sensitivity', { rtRelease: v })}
            onlink={() => changeKeys('Linking release sensitivity', (r) => ({ rtRelease: r.rtPress }))}
          />
        {/if}
      </div>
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
  .select-label {
    font-size: 12px;
    color: var(--fg-muted);
  }
  .btn.small {
    padding: 4px 10px;
    font-size: 12px;
  }
  .key-legend {
    display: flex;
    gap: 14px;
    font-size: 12px;
    color: var(--fg-muted);
  }
  .key-legend span {
    display: inline-flex;
    align-items: center;
    gap: 6px;
  }
  .sw {
    width: 12px;
    height: 12px;
    border-radius: 3px;
    border: 1px solid var(--border);
    background: var(--cap);
  }
  .sw.global {
    border-color: var(--fg-muted);
  }
  .sw.own {
    border-color: var(--accent);
    background: color-mix(in srgb, var(--accent) 22%, var(--cap));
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

  /* Keycap content (rendered inside Keyboard's buttons). */
  .legend {
    font-size: 10px;
    color: var(--fg-muted);
    max-width: 100%;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .val {
    font-family: 'JetBrains Mono', ui-monospace, monospace;
    font-size: 12px;
    font-variant-numeric: tabular-nums;
    color: var(--fg-muted);
  }
  .mode-tag,
  .adv-tag {
    font-size: 9px;
    font-weight: 600;
    letter-spacing: 0.04em;
    padding: 0 4px;
    border-radius: 3px;
    background: color-mix(in srgb, var(--accent) 22%, transparent);
    color: var(--accent);
  }
  .mode-tag.crt {
    background: color-mix(in srgb, var(--travel-3) 22%, transparent);
    color: var(--travel-3);
  }
  .mode-tag.inherited {
    background: transparent;
    color: var(--fg-muted);
    opacity: 0.75;
  }
  .adv-tag {
    background: color-mix(in srgb, var(--warning) 20%, transparent);
    color: var(--warning);
  }
  /* Actuation depth gauge on the cap's right edge. */
  .depth {
    position: absolute;
    right: 4px;
    top: 6px;
    bottom: 8px;
    width: 2px;
    border-radius: 1px;
    background: linear-gradient(
      to bottom,
      color-mix(in srgb, var(--fg-muted) 55%, transparent) 0 calc(var(--act) * 100%),
      color-mix(in srgb, var(--fg-muted) 14%, transparent) calc(var(--act) * 100%)
    );
  }
  .board :global(.key.he-own .depth) {
    background: linear-gradient(
      to bottom,
      var(--accent) 0 calc(var(--act) * 100%),
      color-mix(in srgb, var(--accent) 20%, transparent) calc(var(--act) * 100%)
    );
  }
  .board :global(.key.he-own) {
    --cap-fill: color-mix(in srgb, var(--accent) 16%, var(--cap));
    --cap-border: color-mix(in srgb, var(--accent) 55%, var(--border));
  }
  .board :global(.key.he-own .val) {
    color: var(--fg);
  }
  .board :global(.key.he-adv) {
    --cap-fill: repeating-linear-gradient(135deg, var(--cap-mod) 0 5px, color-mix(in srgb, var(--warning) 12%, var(--cap-mod)) 5px 8px);
    cursor: not-allowed;
  }

  .editors {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(380px, 1fr));
    gap: 16px;
    align-items: start;
  }
  .card-head {
    display: flex;
    align-items: baseline;
    gap: 10px;
    flex-wrap: wrap;
  }
  .card-head .muted {
    font-size: 12px;
  }
  .card-head .reset {
    margin-left: auto;
  }
  .empty {
    display: flex;
    flex-direction: column;
    gap: 12px;
    color: var(--fg-muted);
  }
  .empty p {
    margin: 0;
    max-width: 52ch;
  }
</style>
