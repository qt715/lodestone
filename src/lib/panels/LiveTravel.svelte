<script lang="ts">
  import { onMount } from 'svelte';
  import Keyboard from '../components/Keyboard.svelte';
  import TravelGraph, { type GraphSample } from '../components/he/TravelGraph.svelte';
  import { legends } from '../components/he/legends.svelte';
  import { TravelPoller, type PollerStats } from '../components/he/poller';
  import { ADVANCED_LABEL, MODE_LABEL, TriggerModel, isRapid, mm, travelFill } from '../components/he/travel';
  import { keyId, type LayoutKey } from '../device/layout';
  import { AdvancedMode, resolveKeyConfig, type MatrixPos, type RealtimeTravel } from '../protocol/analog';
  import { keyboard } from '../state/keyboard.svelte';
  import { profiles } from '../state/profiles.svelte';
  import { toasts } from '../state/toast.svelte';

  const definition = keyboard.definition!;
  const analog = keyboard.analog!;
  const HISTORY_MS = 6000;

  // Latest reading per key; not reactive on purpose: samples arrive hundreds of times a second and the
  // view only needs them once per frame (see `frame`).
  const latest = new Map<string, RealtimeTravel>();
  let frame = $state(0);
  let dirty = false;

  let selected = $state(new Set<string>());
  const focusKey = $derived(definition.keys.find((k) => selected.has(keyId(k))));
  let samples = $state.raw<GraphSample[]>([]);
  let focusReading = $state.raw<RealtimeTravel | null>(null);
  let stats = $state<PollerStats | null>(null);
  let stopped = $state<string | null>(null);
  let poller: TravelPoller | null = null;

  // The keyboard runs its active profile, not the one open in the Performance editor.
  const running = $derived(profiles.list[profiles.active]);
  const focusConfig = $derived(focusKey && running ? running.keys[focusKey.row][focusKey.col] : undefined);
  const focusResolved = $derived(focusConfig && running ? resolveKeyConfig(running, focusConfig) : undefined);
  const focusAdvanced = $derived(focusConfig && focusConfig.advanced !== AdvancedMode.None ? focusConfig.advanced : undefined);
  let model: TriggerModel | null = null;

  $effect(() => {
    // New key or new settings: restart the threshold replay and the graph.
    model = focusResolved && focusAdvanced === undefined ? new TriggerModel(focusResolved) : null;
    samples = [];
    focusReading = null;
  });

  function onSample(key: MatrixPos, reading: RealtimeTravel, at: number) {
    latest.set(keyId(key), reading);
    dirty = true;
    if (focusKey && key.row === focusKey.row && key.col === focusKey.col) {
      const t = model?.step(reading.travelRaw);
      samples.push({ at, travel: reading.travel, pressed: reading.pressed, press: t?.press, release: t?.release });
      while (samples.length && at - samples[0].at > HISTORY_MS) samples.shift();
      focusReading = reading;
    }
  }

  function start() {
    stopped = null;
    poller = new TravelPoller(analog, {
      keys: definition.keys.map(({ row, col }) => ({ row, col })),
      focus: () => focusKey ?? null,
      // Measured on the demo transport in Chromium: ~220 requests/s, i.e. ~2 board refreshes/s with
      // the selected key interleaved every 4th read (~45 Hz for its graph). Requests are awaited one
      // at a time, so other panels' commands wait behind at most one poll; the 33 ms floor only
      // matters on a faster transport, where refreshing the heatmap above the display rate buys nothing.
      focusEvery: 4,
      minSweepMs: 33,
      onSample,
      onError: (error) => {
        stopped = error instanceof Error ? error.message : String(error);
        toasts.push(`Live travel stopped: ${stopped}`, 'error');
      },
    });
    poller.start();
  }

  onMount(() => {
    void profiles.ensureLoaded();
    void legends.ensureLoaded().then(() => {
      if (selected.size === 0) {
        const w = [...legends.select((kc) => kc === 0x1a)][0];
        if (w) selected = new Set([w]);
      }
    });
    start();
    let raf = requestAnimationFrame(function tick() {
      raf = requestAnimationFrame(tick);
      if (dirty) {
        dirty = false;
        frame++;
      }
    });
    const statTimer = setInterval(() => poller && (stats = { ...poller.stats }), 500);
    return () => {
      poller?.stop();
      cancelAnimationFrame(raf);
      clearInterval(statTimer);
    };
  });

  function keyStyle(key: LayoutKey): string | undefined {
    void frame;
    const fill = travelFill(latest.get(keyId(key))?.travel ?? 0);
    return fill && `--cap-fill: ${fill}`;
  }

  function keyClass(key: LayoutKey): string | undefined {
    void frame;
    return latest.get(keyId(key))?.pressed ? 'live-pressed' : undefined;
  }

  const hz = (v: number) => (v >= 10 ? v.toFixed(0) : v.toFixed(1));
</script>

<section class="panel">
  <header>
    <h1>Live travel</h1>
    <div class="row">
      {#if stopped}
        <span class="chip stopped">stopped</span>
        <button type="button" class="btn" onclick={start}>Resume</button>
      {:else if stats && stats.requestsPerSecond > 0}
        <span class="chip mono" title="Each key needs its own request; the selected key is read more often.">
          {definition.keys.length} keys · board {hz(stats.sweepsPerSecond)} Hz{#if focusKey}{` · selected ${hz(stats.focusPerSecond + stats.sweepsPerSecond)} Hz`}{/if}{` · ${stats.requestsPerSecond.toFixed(0)} req/s`}
        </span>
      {:else}
        <span class="chip">starting…</span>
      {/if}
    </div>
  </header>

  <div class="card">
    <Keyboard {definition} mode="single" bind:selected {keyStyle} {keyClass}>
      {#snippet keycap(key)}
        {@const r = (void frame, latest.get(keyId(key)))}
        <span class="legend">{legends.label(key)}</span>
        <span class="val" class:zero={!r?.travel}>{r ? mm(r.travel) : '–'}</span>
      {/snippet}
    </Keyboard>
    <div class="scale" aria-hidden="true">
      <span>0.0</span><span class="ramp"></span><span>4.0 mm</span>
      <span class="pressed-swatch"></span><span>pressed</span>
      {#if keyboard.mock}<span class="demo">Demo keyboard: W, A, S, D and Space move on their own.</span>{/if}
    </div>
  </div>

  <div class="card">
    {#if focusKey}
      <div class="card-head">
        <h2>{legends.label(focusKey) || `Key ${keyId(focusKey)}`}</h2>
        {#if focusAdvanced !== undefined}
          <span class="chip">{ADVANCED_LABEL[focusAdvanced]} · thresholds set on Advanced keys</span>
        {:else if focusResolved}
          <span class="chip">{MODE_LABEL[focusResolved.mode]}</span>
          <span class="muted">
            {`actuation ${mm(focusResolved.actuation)} mm`}{isRapid(focusResolved.mode)
              ? ` · press ${mm(focusResolved.rtPress)} / release ${mm(focusResolved.rtRelease)} mm`
              : ''}
          </span>
        {/if}
        <span class="graph-legend">
          <span><i class="ln travel"></i>travel</span>
          <span><i class="ln act"></i>actuation</span>
          {#if focusResolved && focusAdvanced === undefined}
            <span><i class="ln release"></i>releases at</span>
            <span><i class="ln press"></i>presses at</span>
          {/if}
          <span><i class="ln pressed"></i>pressed</span>
        </span>
      </div>
      <TravelGraph {samples} actuation={focusAdvanced === undefined ? focusResolved?.actuation : undefined} />
      <dl class="details mono">
        <div>
          <dt>matrix</dt>
          <dd>{focusKey.row},{focusKey.col}</dd>
        </div>
        <div>
          <dt>travel</dt>
          <dd>{focusReading ? `${mm(focusReading.travel)} mm` : '–'}</dd>
        </div>
        <div>
          <dt>raw travel</dt>
          <dd>{focusReading?.travelRaw ?? '–'}</dd>
        </div>
        <div>
          <dt>ADC</dt>
          <dd>{focusReading?.adc ?? '–'}</dd>
        </div>
        <div>
          <dt>zero</dt>
          <dd>{focusReading?.zero ?? '–'}</dd>
        </div>
        <div>
          <dt>full</dt>
          <dd>{focusReading?.full ?? '–'}</dd>
        </div>
        <div>
          <dt>span</dt>
          <dd>{focusReading ? focusReading.zero - focusReading.full : '–'}</dd>
        </div>
        <div>
          <dt>state</dt>
          <dd class:on={focusReading?.pressed}>{focusReading ? (focusReading.pressed ? 'pressed' : 'released') : '–'}</dd>
        </div>
      </dl>
      {#if focusResolved && focusAdvanced === undefined}
        <p class="note muted">
          Press and release lines are replayed from the samples shown with the firmware's trigger rules; the keyboard scans far faster, so
          the shaded pressed state it reports is authoritative.
        </p>
      {/if}
    {:else}
      <p class="muted empty">Click a key to graph its travel and see its raw sensor values.</p>
    {/if}
  </div>
</section>

<style>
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
    color: var(--fg);
  }
  .val.zero {
    color: var(--fg-muted);
    opacity: 0.6;
  }
  .card :global(.key.live-pressed) {
    --cap-border: var(--success);
    box-shadow:
      inset 0 0 0 1px var(--success),
      inset 0 -3px 0 rgb(0 0 0 / 0.25);
  }
  .scale {
    display: flex;
    align-items: center;
    gap: 8px;
    font-size: 11px;
    color: var(--fg-muted);
    font-variant-numeric: tabular-nums;
  }
  .ramp {
    width: 120px;
    height: 8px;
    border-radius: 4px;
    background: linear-gradient(to right, var(--cap), var(--travel-0) 15%, var(--travel-1), var(--travel-2), var(--travel-3));
  }
  .pressed-swatch {
    margin-left: 12px;
    width: 12px;
    height: 12px;
    border-radius: 3px;
    border: 1.5px solid var(--success);
  }
  .demo {
    margin-left: auto;
  }
  .stopped {
    color: var(--danger);
    border-color: var(--danger);
  }
  .card-head {
    display: flex;
    align-items: center;
    gap: 10px;
    flex-wrap: wrap;
  }
  .card-head .muted {
    font-size: 12px;
  }
  .graph-legend {
    margin-left: auto;
    display: flex;
    gap: 12px;
    font-size: 11px;
    color: var(--fg-muted);
  }
  .graph-legend span {
    display: inline-flex;
    align-items: center;
    gap: 5px;
  }
  .ln {
    width: 14px;
    height: 2px;
    border-radius: 1px;
  }
  .ln.travel {
    background: var(--travel-1);
  }
  .ln.act {
    background: repeating-linear-gradient(to right, var(--accent) 0 4px, transparent 4px 6px);
  }
  .ln.release {
    background: var(--travel-0);
  }
  .ln.press {
    background: var(--travel-2);
  }
  .ln.pressed {
    height: 10px;
    background: color-mix(in srgb, var(--success) 25%, transparent);
  }
  .details {
    display: flex;
    flex-wrap: wrap;
    gap: 6px 22px;
    margin: 0;
  }
  .details div {
    display: flex;
    gap: 6px;
  }
  dt {
    color: var(--fg-muted);
  }
  dd {
    margin: 0;
    font-variant-numeric: tabular-nums;
    min-width: 4ch;
  }
  dd.on {
    color: var(--success);
  }
  .note {
    margin: 0;
    font-size: 11px;
  }
  .empty {
    margin: 0;
  }
</style>
