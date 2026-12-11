<script lang="ts">
  import { onMount } from 'svelte';
  import Keyboard from '../../components/Keyboard.svelte';
  import { switchesFor } from '../../components/royuan/switches.svelte';
  import { formatDepth, mergeCalibrationProgress, switchSlot, toCounts } from '../../components/royuan/travel';
  import { keyId, type LayoutKey } from '../../device/layout';
  import { SLOTS } from '../../protocol/royuan';
  import { keyboard } from '../../state/keyboard.svelte';
  import { attempt, run, toasts } from '../../state/toast.svelte';

  const session = keyboard.royuan!;
  const definition = keyboard.definition!;
  const { api, model, unitMm } = session;
  const store = switchesFor(session);

  const COUNTDOWN_SEC = 3;
  const ZERO_SAMPLE_MS = 2000;
  // Column 254 is live press travel (resets to 0 on release); RoyuanLink already paces each 4-page read (~90 ms).
  const POLL_MS = 20;
  /** Vendor v4 driver marks a key calibrated once observed press travel reaches 3.0 mm. */
  const CAL_TARGET_COUNTS = toCounts(3.0, unitMm);
  /** Flag live rest ADC readings that are zero or more than this far from the board median. */
  const ADC_OUTLIER_DELTA = 300;

  type Phase = 'idle' | 'countdown' | 'zeroing' | 'pressing' | 'stopping' | 'done';
  let phase = $state<Phase>('idle');
  let remaining = $state(COUNTDOWN_SEC);
  let confirmPartial = $state(false);
  let progress = $state.raw<Uint16Array>(new Uint16Array(SLOTS));
  let adc = $state.raw<Uint16Array | null>(null);
  let loadingAdc = $state(false);
  let alive = true;
  let countdownTimer: ReturnType<typeof setInterval> | undefined;

  const matrixKeys = definition.keys.filter((k) => switchSlot(k) !== undefined);
  const total = matrixKeys.length;
  const active = $derived(phase === 'zeroing' || phase === 'pressing' || phase === 'stopping');
  const isKeyDone = (key: LayoutKey): boolean => {
    const slot = switchSlot(key);
    return slot !== undefined && (progress[slot] ?? 0) >= CAL_TARGET_COUNTS;
  };
  const doneCount = $derived(matrixKeys.filter(isKeyDone).length);

  const adcEntries = $derived.by(() => {
    if (!adc) return [];
    return matrixKeys.map((key) => ({ key, slot: switchSlot(key)!, value: adc![switchSlot(key)!] }));
  });
  const adcStats = $derived.by(() => {
    const sorted = adcEntries
      .map((e) => e.value)
      .filter((v) => v > 0)
      .sort((a, b) => a - b);
    return sorted.length ? { min: sorted[0], median: sorted[sorted.length >> 1], max: sorted[sorted.length - 1] } : null;
  });
  const isAdcOutlier = (value: number): boolean =>
    value === 0 || (adcStats !== null && Math.abs(value - adcStats.median) > ADC_OUTLIER_DELTA);
  const outliers = $derived(adcEntries.filter((e) => isAdcOutlier(e.value)));

  function sleep(ms: number): Promise<void> {
    const { promise, resolve } = Promise.withResolvers<void>();
    setTimeout(resolve, ms);
    return promise;
  }

  async function loadAdc() {
    loadingAdc = true;
    const raw = await attempt('Reading sensor ADC values', () => api.readRawAdc());
    if (alive && raw) adc = raw;
    loadingAdc = false;
  }

  async function pollProgress() {
    while (alive && phase === 'pressing') {
      const next = await attempt('Reading calibration progress', () => api.readCalibrationProgress());
      if (!alive || phase !== 'pressing') return;
      if (next) progress = mergeCalibrationProgress(progress, next);
      await sleep(POLL_MS);
    }
  }

  function begin() {
    phase = 'countdown';
    remaining = COUNTDOWN_SEC;
    confirmPartial = false;
    progress = new Uint16Array(SLOTS);
    countdownTimer = setInterval(() => {
      if (--remaining > 0) return;
      clearInterval(countdownTimer);
      void startZeroPass();
    }, 1000);
  }

  async function startZeroPass() {
    phase = 'zeroing';
    keyboard.calibrating = true;
    const startedZero = await run('Starting rest-position calibration', () => api.setZeroCalibration(true));
    if (!startedZero || !alive) {
      keyboard.calibrating = false;
      if (alive) phase = 'idle';
      return;
    }
    await sleep(ZERO_SAMPLE_MS);
    const savedZero = await run('Saving rest positions', () => api.setZeroCalibration(false));
    if (!savedZero || !alive) {
      keyboard.calibrating = false;
      if (alive) phase = 'idle';
      return;
    }
    const startedMax = await run('Starting full-travel calibration', () => api.setMaxCalibration(true));
    if (!startedMax || !alive) {
      keyboard.calibrating = false;
      if (alive) phase = 'idle';
      return;
    }
    phase = 'pressing';
    void pollProgress();
  }

  function abortCountdown() {
    clearInterval(countdownTimer);
    phase = adc ? 'done' : 'idle';
  }

  async function saveMaxCalibration() {
    if (phase !== 'pressing') return;
    if (doneCount < total && !confirmPartial) {
      confirmPartial = true;
      return;
    }
    confirmPartial = false;
    phase = 'stopping';
    const saved = await run('Saving full-travel calibration', () => api.setMaxCalibration(false));
    keyboard.calibrating = false;
    if (!alive) return;
    if (saved) {
      phase = 'done';
      toasts.push(
        doneCount === total
          ? 'Calibration saved'
          : `Calibration saved (${doneCount}/${total} keys pressed); re-run if unpressed keys behave oddly`,
        'success',
      );
      await loadAdc();
    } else {
      phase = 'pressing';
      void pollProgress();
    }
  }

  onMount(() => {
    void store.reload(definition);
    void loadAdc();
    return () => {
      alive = false;
      clearInterval(countdownTimer);
      // Do not blindly send 0x1E off on unmount: on RongYuan firmware that commits an unpressed table to flash.
      keyboard.calibrating = false;
    };
  });

  function pressStyle(key: LayoutKey): string | undefined {
    return isKeyDone(key) ? '--cap-fill: color-mix(in srgb, var(--success) 40%, var(--cap)); --cap-border: var(--success)' : undefined;
  }

  function resultClass(key: LayoutKey): string | undefined {
    const slot = switchSlot(key);
    if (!adc || slot === undefined) return undefined;
    return isAdcOutlier(adc[slot]) ? 'outlier' : undefined;
  }
</script>

<section class="panel">
  <header>
    <h1>Calibration</h1>
    {#if phase === 'pressing' || phase === 'stopping'}
      <span class="chip ok mono">{doneCount} / {total} keys pressed</span>
    {:else if adcStats}
      <span class="chip ok">{total} sensors live</span>
    {/if}
  </header>

  <div class="card wizard">
    <ol class="steps">
      <li
        class:current={phase === 'countdown' || phase === 'zeroing'}
        class:past={phase === 'pressing' || phase === 'stopping' || phase === 'done'}
      >
        <span>1</span>Hands off
      </li>
      <li class:current={phase === 'pressing' || phase === 'stopping'} class:past={phase === 'done'}><span>2</span>Press every key</li>
      <li class:current={phase === 'done'}><span>3</span>Check sensors</li>
    </ol>

    {#if phase === 'idle' || phase === 'done'}
      <div class="body">
        <p>
          Calibration teaches the keyboard each switch's resting position and full-travel bottom-out, so actuation points and rapid trigger
          distances stay accurate. Run it after swapping switches or if keys trigger too early or too late.
        </p>
        <p class="warn">
          Press every key all the way down before clicking Finish &amp; save. Saving an incomplete pass writes zeroed bottom-out values for
          unpressed keys; unplugging before saving discards the pass safely.
        </p>
        <div class="row">
          <button type="button" class="btn primary" onclick={begin}>{phase === 'done' ? 'Calibrate again' : 'Start calibration'}</button>
        </div>
      </div>
    {:else if phase === 'countdown'}
      <div class="body countdown">
        <div class="count" aria-live="assertive">{remaining}</div>
        <div>
          <h2>Take your hands off the keyboard</h2>
          <p class="muted">Rest positions are measured when the count reaches zero. Nothing has been sent yet.</p>
        </div>
        <button type="button" class="btn" onclick={abortCountdown}>Cancel</button>
      </div>
    {:else if phase === 'zeroing'}
      <div class="body countdown">
        <div class="count" aria-live="polite">…</div>
        <div>
          <h2>Measuring rest positions</h2>
          <p class="muted">Keep your hands off the keyboard for two seconds while every switch's resting reading is recorded.</p>
        </div>
      </div>
    {:else}
      <div class="body">
        <div class="progress-head">
          <h2>{phase === 'stopping' ? 'Saving calibration…' : 'Press and hold each key all the way down until it turns green'}</h2>
          <span class="mono count-small" aria-live="polite">{doneCount} / {total}</span>
        </div>
        <div class="bar" role="progressbar" aria-valuemin="0" aria-valuemax={total} aria-valuenow={doneCount}>
          <div style:width="{(doneCount / total) * 100}%"></div>
        </div>
        <Keyboard {definition} keyStyle={pressStyle}>
          {#snippet keycap(key)}
            {@const slot = switchSlot(key)}
            {@const peak = slot !== undefined ? (progress[slot] ?? 0) : 0}
            <span class="legend">{store.label(key)}</span>
            {#if isKeyDone(key)}<span class="tick">✓</span>{/if}
            {#if !isKeyDone(key) && peak > 0}<span class="vals mono">{formatDepth(peak, unitMm, model.fullTravel, 'mm')}</span>{/if}
          {/snippet}
        </Keyboard>
        <div class="row">
          <p class="muted grow">
            {#if confirmPartial}
              Only {doneCount} of {total} keys reached bottom-out. Saving now will commit unpressed keys without bottom-out readings. Click again
              to save anyway, or finish pressing the remaining keys.
            {:else}
              Each key turns green once it reaches 3.0 mm. Unplugging before saving discards this pass and keeps your previous calibration.
            {/if}
          </p>
          {#if confirmPartial}
            <button type="button" class="btn" onclick={() => (confirmPartial = false)}>Keep pressing</button>
            <button type="button" class="btn danger" disabled={phase === 'stopping'} onclick={saveMaxCalibration}>Save anyway</button>
          {:else}
            <button
              type="button"
              class="btn"
              class:primary={doneCount === total}
              disabled={phase === 'stopping'}
              onclick={saveMaxCalibration}
            >
              Finish &amp; save
            </button>
          {/if}
        </div>
      </div>
    {/if}
  </div>

  {#if !active && phase !== 'countdown'}
    <div class="card">
      <div class="card-head">
        <h2>Live sensor readings</h2>
        {#if adcStats}
          <span class="muted mono">ADC min {adcStats.min} · median {adcStats.median} · max {adcStats.max}</span>
        {/if}
        <button type="button" class="btn small" disabled={loadingAdc} onclick={loadAdc}>
          {loadingAdc ? 'Reading…' : 'Reload'}
        </button>
      </div>
      {#if adc}
        <p class="muted explain">
          Each key shows its live resting Hall sensor ADC value. A key reading 0 or more than {ADC_OUTLIER_DELTA} away from the median is flagged:
          check that switch and recalibrate.
        </p>
        <Keyboard {definition} keyClass={resultClass}>
          {#snippet keycap(key)}
            {@const slot = switchSlot(key)}
            <span class="legend">{store.label(key)}</span>
            {#if slot !== undefined && adc}
              <span class="vals mono">{adc[slot]}</span>
            {/if}
          {/snippet}
        </Keyboard>
        {#if outliers.length}
          <table class="mono">
            <thead><tr><th>Key</th><th>Matrix</th><th>ADC</th></tr></thead>
            <tbody>
              {#each outliers as o (keyId(o.key))}
                <tr>
                  <td>{store.label(o.key) || '–'}</td>
                  <td>{keyId(o.key)}</td>
                  <td class="bad">{o.value}</td>
                </tr>
              {/each}
            </tbody>
          </table>
        {:else}
          <p class="good">All {adcEntries.length} sensors are within range.</p>
        {/if}
      {:else}
        <p class="muted">{loadingAdc ? 'Reading sensor values…' : 'No sensor values read yet.'}</p>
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
    gap: 24px;
    list-style: none;
    padding: 0 0 12px;
    margin: 0;
    border-bottom: 1px solid var(--border);
  }
  .steps li {
    display: inline-flex;
    align-items: center;
    gap: 8px;
    font-size: 13px;
    color: var(--fg-muted);
  }
  .steps li span {
    display: grid;
    place-items: center;
    width: 22px;
    height: 22px;
    border-radius: 50%;
    border: 1px solid var(--border);
    font-family: var(--font-mono);
    font-size: 11px;
  }
  .steps li.current {
    color: var(--fg);
    font-weight: 500;
  }
  .steps li.current span {
    border-color: var(--accent);
    background: var(--accent);
    color: var(--accent-fg);
  }
  .steps li.past {
    color: var(--success);
  }
  .steps li.past span {
    border-color: var(--success);
    color: var(--success);
  }
  .body {
    display: flex;
    flex-direction: column;
    gap: 14px;
  }
  .body p {
    margin: 0;
    max-width: 68ch;
  }
  .warn {
    color: var(--warning);
    font-size: 13px;
  }
  .countdown {
    flex-direction: row;
    align-items: center;
    gap: 20px;
  }
  .countdown > div:nth-child(2) {
    flex: 1;
  }
  .countdown h2 {
    margin: 0 0 4px;
  }
  .count {
    font-family: var(--font-mono);
    font-size: 40px;
    line-height: 1;
    font-weight: 600;
    color: var(--accent);
    min-width: 1.5ch;
    text-align: center;
  }
  .progress-head {
    display: flex;
    align-items: baseline;
    justify-content: space-between;
    gap: 12px;
  }
  .progress-head h2 {
    margin: 0;
  }
  .count-small {
    font-size: 13px;
    color: var(--fg-muted);
  }
  .bar {
    height: 6px;
    border-radius: 999px;
    background: var(--bg-raised);
    overflow: hidden;
  }
  .bar > div {
    height: 100%;
    background: var(--success);
    transition: width var(--duration) var(--ease);
  }
  .grow {
    flex: 1;
    font-size: 12px;
  }
  .card-head {
    display: flex;
    align-items: center;
    gap: 12px;
    flex-wrap: wrap;
  }
  .card-head h2 {
    margin: 0;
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
  .legend {
    font-size: 10px;
    color: var(--fg-muted);
    max-width: 100%;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .tick {
    font-size: 12px;
    color: var(--success);
  }
  .vals {
    font-size: 10px;
    line-height: 1.2;
    font-variant-numeric: tabular-nums;
  }
  :global(.key.outlier) {
    border-color: var(--danger);
    --cap-fill: color-mix(in srgb, var(--danger) 24%, var(--cap));
  }
  .good {
    margin: 0;
    font-size: 13px;
    color: var(--success);
  }
  table {
    border-collapse: collapse;
    font-size: 12px;
    width: max-content;
  }
  th,
  td {
    padding: 4px 12px 4px 0;
    text-align: left;
    border-bottom: 1px solid var(--border);
  }
  th {
    color: var(--fg-muted);
    font-weight: 500;
  }
  .bad {
    color: var(--danger);
  }
</style>
