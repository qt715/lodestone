<script lang="ts">
  import { onMount } from 'svelte';
  import Keyboard from '../components/Keyboard.svelte';
  import { legends } from '../components/he/legends.svelte';
  import { CALIBRATION_RANGE, isCalibrationOutlier, isDone } from '../components/he/travel';
  import { keyId, type LayoutKey } from '../device/layout';
  import { CalibrationState, type CalibratedValue } from '../protocol/analog';
  import { keyboard } from '../state/keyboard.svelte';
  import { attempt, run, toasts } from '../state/toast.svelte';

  const definition = keyboard.definition!;
  const analog = keyboard.analog!;
  const COUNTDOWN = 3;
  const POLL_MS = 150;
  // calibrated bits from analog_matrix.c
  const CALI_ZERO_TRAVEL = 0x01;
  const CALI_FULL_TRAVEL = 0x02;

  type Phase = 'idle' | 'countdown' | 'pressing' | 'stopping' | 'done';
  let phase = $state<Phase>('idle');
  let remaining = $state(COUNTDOWN);
  let doneRows = $state.raw<number[]>([]);
  let calibratedBits = $state<number | null>(null);
  let values = $state.raw<Map<string, CalibratedValue> | null>(null);
  let loadingValues = $state(false);
  let alive = true;
  let countdownTimer: ReturnType<typeof setInterval> | undefined;

  const active = $derived(phase === 'pressing' || phase === 'stopping');
  const doneCount = $derived(definition.keys.filter((k) => isDone(doneRows, k)).length);
  const total = definition.keys.length;

  const spans = $derived(
    values ? definition.keys.flatMap((k) => (values!.has(keyId(k)) ? [{ key: k, ...values!.get(keyId(k))! }] : [])) : [],
  );
  const outliers = $derived(spans.filter((s) => isCalibrationOutlier(s.zero, s.full)));
  const spanStats = $derived.by(() => {
    const sorted = spans.map((s) => s.zero - s.full).sort((a, b) => a - b);
    return sorted.length ? { min: sorted[0], median: sorted[sorted.length >> 1], max: sorted[sorted.length - 1] } : null;
  });

  async function loadValues() {
    loadingValues = true;
    const out = new Map<string, CalibratedValue>();
    for (const k of definition.keys) {
      const v = await attempt(`Reading calibration of key ${keyId(k)}`, () => analog.getCalibratedValue(k));
      if (!v || !alive) break;
      out.set(keyId(k), v);
    }
    if (alive) values = out;
    loadingValues = false;
  }

  /** Polls the firmware until it leaves the manual pass (it ends by itself ~3 s after the last key). */
  async function follow() {
    while (alive && (phase === 'pressing' || phase === 'stopping')) {
      const status = await attempt('Reading calibration state', () => analog.getCalibrationStatus());
      if (!status) {
        phase = 'idle';
        return;
      }
      calibratedBits = status.calibrated;
      if (status.state === CalibrationState.ZeroTravelManual || status.state === CalibrationState.FullTravelManual) {
        doneRows = status.doneRows;
      } else if (status.state === CalibrationState.Off) {
        keyboard.calibrating = false;
        const stopped = phase === 'stopping';
        phase = 'done';
        toasts.push(
          stopped ? 'Calibration stopped; keys you did not press keep their previous bottom-out values' : 'Calibration saved',
          'success',
        );
        await loadValues();
        return;
      }
      const pause = Promise.withResolvers<void>();
      setTimeout(pause.resolve, POLL_MS);
      await pause.promise;
    }
  }

  function begin() {
    phase = 'countdown';
    remaining = COUNTDOWN;
    doneRows = [];
    countdownTimer = setInterval(async () => {
      if (--remaining > 0) return;
      clearInterval(countdownTimer);
      // The firmware samples the resting position right after this command, hence the countdown first.
      keyboard.calibrating = true;
      if (!(await run('Starting calibration', () => analog.calibrate(CalibrationState.ZeroTravelManual)))) {
        keyboard.calibrating = false;
        phase = 'idle';
        return;
      }
      // Navigated away while the start was in flight: the cleanup already ran, so end the pass here.
      if (!alive)
        return void analog.calibrate(CalibrationState.SaveAndExit).then(
          () => (keyboard.calibrating = false),
          () => undefined,
        );
      phase = 'pressing';
      void follow();
    }, 1000);
  }

  function abortCountdown() {
    clearInterval(countdownTimer);
    phase = values ? 'done' : 'idle';
  }

  async function stop() {
    if (await run('Stopping calibration', () => analog.calibrate(CalibrationState.SaveAndExit))) phase = 'stopping';
  }

  onMount(() => {
    void legends.ensureLoaded();
    void (async () => {
      const status = await attempt('Reading calibration state', () => analog.getCalibrationStatus());
      if (!status || !alive) return;
      calibratedBits = status.calibrated;
      if (status.state === CalibrationState.ZeroTravelManual || status.state === CalibrationState.FullTravelManual) {
        // A pass is already running (page reloaded mid-calibration): pick it up.
        keyboard.calibrating = true;
        doneRows = status.doneRows;
        phase = 'pressing';
        void follow();
      } else {
        await loadValues();
      }
    })();
    return () => {
      alive = false;
      clearInterval(countdownTimer);
      // Leaving mid-pass would leave the keyboard unable to type; end it the way Stop does.
      // Skipped when the transport is already gone: keyboard.detach() ends the pass before closing it.
      if (keyboard.calibrating && keyboard.transport) {
        void analog.calibrate(CalibrationState.SaveAndExit).then(
          () => (keyboard.calibrating = false),
          () => undefined,
        );
      }
    };
  });

  function pressStyle(key: LayoutKey): string | undefined {
    return isDone(doneRows, key)
      ? '--cap-fill: color-mix(in srgb, var(--success) 40%, var(--cap)); --cap-border: var(--success)'
      : undefined;
  }

  function resultClass(key: LayoutKey): string | undefined {
    const v = values?.get(keyId(key));
    return v && isCalibrationOutlier(v.zero, v.full) ? 'outlier' : undefined;
  }
</script>

<section class="panel">
  <header>
    <h1>Calibration</h1>
    {#if calibratedBits !== null}
      <div class="row">
        <span class="chip" class:ok={calibratedBits & CALI_ZERO_TRAVEL}>{calibratedBits & CALI_ZERO_TRAVEL ? '✓' : '–'} rest position</span>
        <span class="chip" class:ok={calibratedBits & CALI_FULL_TRAVEL}>{calibratedBits & CALI_FULL_TRAVEL ? '✓' : '–'} bottom-out</span>
      </div>
    {/if}
  </header>

  <div class="card wizard">
    <ol class="steps">
      <li class:current={phase === 'countdown'} class:past={active || phase === 'done'}><span>1</span>Hands off</li>
      <li class:current={active} class:past={phase === 'done'}><span>2</span>Press every key</li>
      <li class:current={phase === 'done'}><span>3</span>Check results</li>
    </ol>

    {#if phase === 'idle' || phase === 'done'}
      <div class="body">
        <p>
          Calibration teaches the keyboard where each switch rests and where it bottoms out, so actuation points and rapid trigger distances
          are accurate. Run it after swapping switches or if keys trigger too early or too late.
        </p>
        <p class="warn">Typing is disabled while calibration runs. The keyboard lights up purple and turns each finished key green.</p>
        <div class="row">
          <button type="button" class="btn primary" onclick={begin}>{phase === 'done' ? 'Calibrate again' : 'Start calibration'}</button>
        </div>
      </div>
    {:else if phase === 'countdown'}
      <div class="body countdown">
        <div class="count" aria-live="assertive">{remaining}</div>
        <div>
          <h2>Take your hands off the keyboard</h2>
          <p class="muted">The rest position of every key is measured when the count reaches zero. Nothing has been sent yet.</p>
        </div>
        <button type="button" class="btn" onclick={abortCountdown}>Cancel</button>
      </div>
    {:else}
      <div class="body">
        <div class="progress-head">
          <h2>{phase === 'stopping' ? 'Finishing…' : 'Press every key all the way down, one at a time'}</h2>
          <span class="mono count-small" aria-live="polite">{doneCount} / {total}</span>
        </div>
        <div class="bar" role="progressbar" aria-valuemin="0" aria-valuemax={total} aria-valuenow={doneCount}>
          <div style:width="{(doneCount / total) * 100}%"></div>
        </div>
        <Keyboard {definition} keyStyle={pressStyle}>
          {#snippet keycap(key)}
            <span class="legend">{legends.label(key)}</span>
            {#if isDone(doneRows, key)}<span class="tick">✓</span>{/if}
          {/snippet}
        </Keyboard>
        <div class="row">
          <p class="muted grow">
            Typing is disabled until calibration ends. It finishes by itself a few seconds after the last key. Stopping early saves the keys
            you pressed; the others keep their previous values. Leaving this page stops calibration the same way.
          </p>
          <button type="button" class="btn" disabled={phase === 'stopping'} onclick={stop}>Stop and save</button>
        </div>
      </div>
    {/if}
  </div>

  {#if !active && phase !== 'countdown'}
    <div class="card">
      <div class="card-head">
        <h2>Calibrated values</h2>
        {#if spanStats}
          <span class="muted mono">span min {spanStats.min} · median {spanStats.median} · max {spanStats.max}</span>
        {/if}
        <button type="button" class="btn small" disabled={loadingValues} onclick={loadValues}>
          {loadingValues ? 'Reading…' : 'Reload'}
        </button>
      </div>
      {#if values}
        <p class="muted explain">
          Each key shows its sensor reading at rest (zero) and bottomed out (full). A span (zero − full) outside {CALIBRATION_RANGE.min}–{CALIBRATION_RANGE.max}
          is flagged: recalibrate, and if it stays flagged check that switch.
        </p>
        <Keyboard {definition} keyClass={resultClass}>
          {#snippet keycap(key)}
            {@const v = values?.get(keyId(key))}
            <span class="legend">{legends.label(key)}</span>
            {#if v}
              <span class="vals mono">{v.zero}<br />{v.full}</span>
            {/if}
          {/snippet}
        </Keyboard>
        {#if outliers.length}
          <table class="mono">
            <thead><tr><th>Key</th><th>Matrix</th><th>Zero</th><th>Full</th><th>Span</th></tr></thead>
            <tbody>
              {#each outliers as o (keyId(o.key))}
                <tr>
                  <td>{legends.label(o.key) || '–'}</td>
                  <td>{keyId(o.key)}</td>
                  <td>{o.zero}</td>
                  <td>{o.full}</td>
                  <td class="bad">{o.zero - o.full}</td>
                </tr>
              {/each}
            </tbody>
          </table>
        {:else}
          <p class="good">All {spans.length} keys are within range.</p>
        {/if}
      {:else}
        <p class="muted">{loadingValues ? 'Reading calibration values…' : 'No values read yet.'}</p>
      {/if}
    </div>
  {/if}
</section>

<style>
  .chip.ok {
    color: var(--success);
    border-color: color-mix(in srgb, var(--success) 45%, var(--border));
  }
  .steps {
    display: flex;
    gap: 6px;
    margin: 0;
    padding: 0;
    list-style: none;
    font-size: 12px;
    color: var(--fg-muted);
  }
  .steps li {
    display: flex;
    align-items: center;
    gap: 8px;
    padding: 4px 12px 4px 4px;
    border-radius: 999px;
    border: 1px solid var(--border);
  }
  .steps li span {
    display: inline-grid;
    place-items: center;
    width: 20px;
    height: 20px;
    border-radius: 50%;
    background: var(--bg-raised);
    font-weight: 600;
  }
  .steps li.current {
    color: var(--fg);
    border-color: var(--accent);
  }
  .steps li.current span {
    background: var(--accent);
    color: var(--accent-fg);
  }
  .steps li.past span {
    background: color-mix(in srgb, var(--success) 25%, var(--bg-raised));
    color: var(--success);
  }
  .body {
    display: flex;
    flex-direction: column;
    gap: 12px;
  }
  .body p {
    margin: 0;
    max-width: 75ch;
  }
  .warn {
    color: var(--warning);
    font-size: 13px;
  }
  .countdown {
    flex-direction: row;
    align-items: center;
    gap: 20px;
    padding: 8px 0;
  }
  .count {
    font-size: 56px;
    font-weight: 700;
    line-height: 1;
    width: 64px;
    text-align: center;
    color: var(--accent);
    font-variant-numeric: tabular-nums;
  }
  .countdown .btn {
    margin-left: auto;
  }
  .progress-head {
    display: flex;
    align-items: baseline;
    justify-content: space-between;
    gap: 12px;
  }
  .count-small {
    font-size: 16px;
  }
  .bar {
    height: 6px;
    border-radius: 3px;
    background: var(--bg-raised);
    overflow: hidden;
  }
  .bar div {
    height: 100%;
    background: var(--success);
    transition: width 0.2s cubic-bezier(0.25, 1, 0.5, 1);
  }
  .grow {
    flex: 1;
    font-size: 12px;
  }
  .legend {
    font-size: 10px;
    color: var(--fg-muted);
    max-width: 100%;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .tick {
    color: var(--success);
    font-weight: 700;
  }
  .vals {
    font-size: 10px;
    line-height: 1.2;
    font-variant-numeric: tabular-nums;
  }
  .card-head {
    display: flex;
    align-items: baseline;
    gap: 12px;
    flex-wrap: wrap;
  }
  .card-head .btn {
    margin-left: auto;
  }
  .btn.small {
    padding: 4px 10px;
    font-size: 12px;
  }
  .explain {
    margin: 0;
    font-size: 12px;
  }
  .card :global(.key.outlier) {
    --cap-fill: color-mix(in srgb, var(--danger) 22%, var(--cap));
    --cap-border: var(--danger);
  }
  table {
    border-collapse: collapse;
    width: max-content;
  }
  th,
  td {
    padding: 4px 14px 4px 0;
    text-align: left;
  }
  th {
    font-weight: 500;
    color: var(--fg-muted);
  }
  .bad {
    color: var(--danger);
  }
  .good {
    margin: 0;
    color: var(--success);
  }
</style>
