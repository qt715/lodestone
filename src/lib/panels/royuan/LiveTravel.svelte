<script lang="ts">
  import { onMount } from 'svelte';
  import Keyboard from '../../components/Keyboard.svelte';
  import TravelGraph, { type GraphSample } from '../../components/he/TravelGraph.svelte';
  import { travelFill } from '../../components/he/travel';
  import { watchTravel, type StreamStatus } from '../../components/royuan/stream';
  import { switchesFor } from '../../components/royuan/switches.svelte';
  import {
    formatDepth,
    isPlain,
    rapidOf,
    RapidGuides,
    StreamGapDetector,
    switchSlot,
    toCounts,
    toTenths,
  } from '../../components/royuan/travel';
  import { keyId, type LayoutKey } from '../../device/layout';
  import { SLOTS, SWITCH } from '../../protocol/royuan';
  import { appearance, travelUnitSuffix } from '../../state/appearance.svelte';
  import { keyboard } from '../../state/keyboard.svelte';

  const session = keyboard.royuan!;
  const definition = keyboard.definition!;
  const {
    api,
    model: { fullTravel },
    unitMm,
  } = session;
  const full = toCounts(fullTravel, unitMm);
  const store = switchesFor(session);
  const table = $derived(store.profile === keyboard.royuanProfile ? store.table : undefined);
  let selected = $state(new Set<string>());
  const focus = $derived(definition.keys.find((k) => selected.has(keyId(k))));
  const focusSlot = $derived(focus ? switchSlot(focus) : undefined);
  const plain = $derived(table && focusSlot !== undefined && isPlain(table, focusSlot));
  const actuation = $derived(plain ? table![SWITCH.ACTUATION][focusSlot!] : undefined);
  const rapid = $derived(plain && rapidOf(table![SWITCH.MODE][focusSlot!]));
  const press = $derived(rapid ? Math.max(1, table![SWITCH.RT_PRESS][focusSlot!]) : undefined);
  const release = $derived(rapid ? Math.max(1, table![SWITCH.RT_RELEASE][focusSlot!]) : undefined);

  const latest = new Int32Array(SLOTS).fill(-1);
  let dirty = false;
  let frame = $state(0);
  let samples = $state.raw<GraphSample[]>([]);
  let guides = new RapidGuides();
  let gapDetector = new StreamGapDetector();
  let lastSample = 0;
  let status = $state<StreamStatus>('paused');
  let error = $state<string>();
  let stop: (() => void) | undefined;

  function resetGraph() {
    samples = [];
    guides = new RapidGuides();
    gapDetector = new StreamGapDetector();
    lastSample = 0;
  }

  $effect(() => {
    void focusSlot;
    void actuation;
    void press;
    void release;
    resetGraph();
  });

  function start() {
    stop?.();
    stop = watchTravel(
      api,
      (slot, travel) => {
        latest[slot] = travel;
        dirty = true;
        if (slot === focusSlot) appendSample(performance.now(), true);
      },
      (state, reason) => {
        status = state;
        error = reason;
        if (state !== 'streaming') {
          latest.fill(-1);
          dirty = true;
          resetGraph();
        }
      },
    );
  }

  function appendSample(at: number, isReport: boolean) {
    if (focusSlot === undefined || latest[focusSlot] < 0) return;
    const counts = latest[focusSlot];
    const gap = isReport ? gapDetector.step(at, counts, unitMm) : false;
    const t = press !== undefined && release !== undefined ? guides.step(counts, press, release, full) : undefined;
    const toGraph = (value: number | undefined) => (value === undefined ? undefined : toTenths(value, unitMm));
    samples.push({
      at,
      travel: toTenths(counts, unitMm),
      pressed: false,
      press: toGraph(t?.press),
      release: toGraph(t?.release),
      ...(gap ? { gap: true } : undefined),
    });
    while (samples.length > 1 && at - samples[1].at > 6000) samples.shift();
    lastSample = at;
  }

  onMount(() => {
    void store.reload(definition).then(() => {
      if (!selected.size) {
        const w = [...store.codes].find(([, code]) => code === 0x1a);
        if (w) selected = new Set([w[0]]);
      }
    });
    start();
    let raf = requestAnimationFrame(function tick(at) {
      raf = requestAnimationFrame(tick);
      if (dirty) {
        dirty = false;
        frame++;
      }
      // Reports only arrive when moving. A quiet key is held at its last depth, not released.
      if (status === 'streaming' && at - lastSample >= 33) appendSample(at, false);
    });
    return () => {
      stop?.();
      cancelAnimationFrame(raf);
    };
  });

  const reading = (slot: number | undefined) => {
    void frame;
    return slot === undefined || latest[slot] < 0 ? undefined : latest[slot];
  };
  function keyStyle(key: LayoutKey): string | undefined {
    const travel = reading(switchSlot(key));
    if (travel === undefined) return undefined;
    const fill = travelFill((travel / full) * 40);
    return fill && `--cap-fill: ${fill}`;
  }
  const text = (count: number) => formatDepth(count, unitMm, fullTravel, appearance.travelUnit);
  const formatted = (count: number) => `${text(count)} ${travelUnitSuffix()}`;
</script>

<section class="panel">
  <header>
    <h1>Live travel</h1>
    <div class="row">
      {#if status === 'error'}
        <span class="chip error">Stopped</span><button type="button" class="btn" onclick={start}>Resume</button>
      {:else}<span class="chip" class:live={status === 'streaming'}>
          {status === 'streaming' ? 'Streaming' : status === 'paused' ? 'Paused' : 'Starting…'}
        </span>{/if}
      <span class="chip">Profile {keyboard.royuanProfile + 1}</span>
    </div>
  </header>
  <div class="card">
    <Keyboard {definition} mode="single" bind:selected {keyStyle}>
      {#snippet keycap(key)}
        {@const count = reading(switchSlot(key))}
        <span class="legend">{store.label(key)}</span>
        <span class="val mono" class:zero={!count}>{count === undefined ? '–' : text(count)}</span>
      {/snippet}
    </Keyboard>
    <div class="scale">
      <span>{formatted(0)}</span><span class="ramp"></span><span>{formatted(full)}</span>
      {#if keyboard.royuanMock}<span class="demo">Demo keyboard: W, A, S, D and Space move on their own.</span>{/if}
    </div>
    {#if error}<p class="note error">Could not stream travel: {error}</p>{/if}
  </div>
  <div class="card">
    {#if focus && focusSlot !== undefined}
      {@const count = reading(focusSlot)}
      <div class="card-head">
        <h2>{store.label(focus)}</h2>
        {#if table && !plain}<span class="chip">Advanced key</span>
        {:else if actuation !== undefined}
          <span class="chip">{rapid ? 'Continuous RT' : 'Regular'}</span>
          <span class="muted settings">
            Actuation {formatted(actuation)}{#if press !== undefined && release !== undefined}
              · Press {formatted(press)} / Release {formatted(release)}{/if}
          </span>
        {/if}
        <div class="graph-legend">
          <span><i class="ln travel"></i>travel</span>
          {#if actuation !== undefined}<span><i class="ln act"></i>actuation</span>{/if}
          {#if rapid}<span><i class="ln press"></i>RT press</span><span><i class="ln release"></i>RT release</span>{/if}
        </div>
      </div>
      <TravelGraph {samples} actuation={actuation === undefined ? undefined : toTenths(actuation, unitMm)} />
      <dl class="details mono">
        <div>
          <dt>matrix</dt>
          <dd>{focus.row},{focus.col}</dd>
        </div>
        <div>
          <dt>travel</dt>
          <dd>{count === undefined ? '–' : formatted(count)}</dd>
        </div>
        <div>
          <dt>raw counts</dt>
          <dd>{count ?? '–'}</dd>
        </div>
      </dl>
      {#if rapid}
        <p class="note muted">
          Rapid trigger lines are sensitivity guides from observed turning points, not reported trigger thresholds. This stream reports
          travel, not the key's pressed state; dashed segments mark gaps where the keyboard skipped reports.
        </p>
      {:else if actuation !== undefined}
        <p class="note muted">
          This stream reports travel, not the key's pressed state; dashed segments mark gaps where the keyboard skipped reports.
        </p>
      {/if}
      {#if count === undefined}<p class="note muted">Move the selected key to start recording its travel.</p>{/if}
    {:else}
      <p class="muted note">Click a key to graph its travel and see its raw travel counts.</p>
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
    font-size: 12px;
    color: var(--fg);
    font-variant-numeric: tabular-nums;
  }
  .val.zero {
    color: var(--fg-muted);
    opacity: 0.6;
  }
  .scale {
    display: flex;
    align-items: center;
    flex-wrap: wrap;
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
  .demo {
    margin-left: auto;
  }
  .error {
    color: var(--danger);
    border-color: var(--danger);
  }
  .live {
    color: var(--success);
    border-color: var(--success);
  }
  .card-head {
    display: flex;
    align-items: center;
    flex-wrap: wrap;
    gap: 10px;
  }
  .settings {
    font-size: 12px;
  }
  .graph-legend {
    margin-left: auto;
    display: flex;
    gap: 12px;
    flex-wrap: wrap;
    font-size: 11px;
    color: var(--fg-muted);
  }
  .graph-legend span {
    display: inline-flex;
    align-items: center;
    gap: 5px;
  }
  .ln {
    display: inline-block;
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
  .ln.press {
    background: var(--travel-2);
  }
  .ln.release {
    background: var(--travel-0);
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
  .note {
    margin: 0;
    font-size: 12px;
  }
</style>
