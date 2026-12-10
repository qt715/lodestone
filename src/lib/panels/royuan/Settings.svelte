<script lang="ts">
  import { onMount } from 'svelte';
  import { MAX_MINUTES, timerMinutes, timerSeconds } from '../../components/royuan/settings/timers';
  import { hex } from '../../hid/transport';
  import { RT_STABILITY_STEPS, type KeyboardOptions, type ReportRateHz, type SleepTimers } from '../../protocol/royuan';
  import { keyboard } from '../../state/keyboard.svelte';
  import { attempt, run, toasts } from '../../state/toast.svelte';

  const connected = keyboard.royuan!;
  const { api, model, deviceId, firmware } = connected;
  const device = keyboard.definition!;
  const fields: { key: keyof SleepTimers; label: string }[] = [
    { key: 'bluetooth', label: 'Bluetooth sleep' },
    { key: 'wireless', label: '2.4 GHz sleep' },
    { key: 'deepBluetooth', label: 'Bluetooth deep sleep' },
    { key: 'deepWireless', label: '2.4 GHz deep sleep' },
  ];

  let reportRate = $state<ReportRateHz>();
  let debounce = $state<number>();
  let options = $state<KeyboardOptions>();
  let timers = $state<SleepTimers>();
  let loading = $state(true);
  let savingRate = $state(false);
  let savingDebounce = $state(false);
  let savingOptions = $state(false);
  let savingSleep = $state(false);
  let savingProfile = $state(false);
  let confirmReset = $state(false);
  let resetting = $state(false);

  onMount(() => {
    void load();
  });

  async function load() {
    loading = true;
    await connected.operation(async () => {
      reportRate = await attempt('Read USB report rate', () => api.getReportRate());
      debounce = await attempt('Read debounce', () => api.getDebounce());
      options = await attempt('Read keyboard options', () => api.getOptions());
      timers = await attempt('Read sleep timers', () => api.getSleep());
    });
    loading = false;
  }

  async function updateRate(select: HTMLSelectElement) {
    const hz = Number(select.value) as ReportRateHz;
    if (savingRate || hz === reportRate) return;
    savingRate = true;
    const ok = await run('Set USB report rate', () => connected.operation(() => api.setReportRate(hz)));
    if (ok) reportRate = hz;
    else if (reportRate !== undefined) select.value = String(reportRate);
    savingRate = false;
  }

  async function updateDebounce(input: HTMLInputElement) {
    if (debounce === undefined || savingDebounce) return;
    const value = Math.min(50, Math.max(0, Math.round(input.valueAsNumber)));
    if (!Number.isFinite(value)) {
      input.value = String(debounce);
      return;
    }
    if (value !== debounce) {
      savingDebounce = true;
      const ok = await run('Set debounce', () => connected.operation(() => api.setDebounce(value)));
      if (ok) debounce = value;
      savingDebounce = false;
    }
    input.value = String(debounce);
  }

  async function updateOptions(patch: Partial<KeyboardOptions>) {
    if (!options || savingOptions) return;
    const next: KeyboardOptions = { ...options, ...patch };
    savingOptions = true;
    const ok = await run('Save keyboard options', () => connected.operation(() => api.setOptions(next)));
    if (ok) options = next;
    savingOptions = false;
  }

  async function updateTimer(field: keyof SleepTimers, input: HTMLInputElement) {
    if (!timers || savingSleep) return;
    const seconds = timerSeconds(input.valueAsNumber);
    if (seconds === undefined) {
      input.value = String(timerMinutes(timers[field]));
      return;
    }
    if (seconds !== timers[field]) {
      const next = { ...timers, [field]: seconds };
      savingSleep = true;
      if (await run('Set sleep timers', () => connected.operation(() => api.setSleep(next)))) timers = next;
      savingSleep = false;
    }
    input.value = String(timerMinutes(timers[field]));
  }

  async function updateProfile(input: HTMLSelectElement) {
    const profile = Number(input.value);
    if (savingProfile || profile === keyboard.royuanProfile) return;
    savingProfile = true;
    const switched = await run('Set active profile', () =>
      connected.operation(async () => {
        await api.setProfile(profile);
        if (keyboard.royuan === connected) keyboard.royuanProfile = profile;
      }),
    );
    if (!switched) input.value = String(keyboard.royuanProfile);
    savingProfile = false;
  }

  async function doFactoryReset() {
    if (resetting) return;
    resetting = true;
    confirmReset = false;
    const ok = await run('Factory reset', () => connected.operation(() => api.factoryReset()));
    if (ok) {
      toasts.push('Factory reset sent; reloading keyboard settings', 'success');
      if (keyboard.royuan === connected) keyboard.royuanProfile = 0;
      await load();
    }
    resetting = false;
  }
</script>

<section class="panel">
  <header>
    <h1>Settings</h1>
    <span class="chip">{keyboard.royuanMock ? 'Demo device' : 'Connected device'}</span>
  </header>

  <div class="cards">
    <div class="stack">
      <section class="card">
        <h2>Device information</h2>
        <dl>
          <dt>Keyboard</dt>
          <dd>{device.name}</dd>
          <dt>Device ID</dt>
          <dd class="mono">{deviceId}</dd>
          <dt>USB ID</dt>
          <dd class="mono">{hex(device.vendorId, 4)}:{hex(device.productId, 4)}</dd>
          <dt>Firmware</dt>
          <dd class="mono">{firmware}</dd>
          <dt>Profiles</dt>
          <dd>{model.profiles}</dd>
          {#if model.scanRateHz}
            <dt>Matrix scan rate</dt>
            <dd class="mono">{model.scanRateHz} Hz</dd>
          {/if}
        </dl>
      </section>

      <section class="card">
        <h2>Profiles</h2>
        <label class="field">
          Active profile
          <select value={keyboard.royuanProfile} disabled={savingProfile} onchange={(e) => updateProfile(e.currentTarget)}>
            {#each Array.from({ length: model.profiles }, (_, i) => i) as profile (profile)}
              <option value={profile}>Profile {profile + 1}</option>
            {/each}
          </select>
        </label>
        <p class="muted">Keymap and switch settings apply to the active profile.</p>
      </section>

      <section class="card">
        <h2>Factory reset</h2>
        <p class="muted">Restores keymaps, switch settings, lighting, report rate, and sleep timers to factory defaults.</p>
        <div class="row">
          {#if confirmReset}
            <button type="button" class="btn danger" disabled={resetting} onclick={doFactoryReset}>Confirm factory reset</button>
            <button type="button" class="btn" disabled={resetting} onclick={() => (confirmReset = false)}>Cancel</button>
          {:else}
            <button type="button" class="btn" disabled={resetting} onclick={() => (confirmReset = true)}>Factory reset…</button>
          {/if}
        </div>
      </section>
    </div>

    <div class="stack">
      {#if reportRate !== undefined || debounce !== undefined || options !== undefined}
        <section class="card">
          <h2>Keyboard input</h2>
          <div class="input-grid">
            {#if reportRate !== undefined}
              <label class="field">
                USB report rate
                <select value={reportRate} disabled={savingRate} onchange={(e) => updateRate(e.currentTarget)}>
                  {#each model.reportRates as hz (hz)}
                    <option value={hz}>{hz} Hz</option>
                  {/each}
                </select>
              </label>
            {/if}
            {#if model.scanRateHz}
              <div class="field">
                <span>Matrix scan rate</span>
                <span class="chip mono scan-chip">{model.scanRateHz} Hz · fixed</span>
              </div>
            {/if}
            {#if debounce !== undefined}
              <label class="field">
                Debounce (ms)
                <input
                  type="number"
                  value={debounce}
                  min="0"
                  max="50"
                  step="1"
                  disabled={savingDebounce}
                  onchange={(e) => updateDebounce(e.currentTarget)}
                />
              </label>
            {/if}
            {#if options !== undefined}
              <label class="field">
                RT stabilization
                <select
                  value={options.rtStability}
                  disabled={savingOptions}
                  onchange={(e) => updateOptions({ rtStability: Number(e.currentTarget.value) })}
                >
                  {#each RT_STABILITY_STEPS as step (step)}
                    <option value={step}>{step === 0 ? 'Off' : String(step)}</option>
                  {/each}
                </select>
              </label>
            {/if}
          </div>
          {#if options !== undefined}
            <div class="toggles">
              <label class="toggle">
                <input
                  type="checkbox"
                  checked={options.antiMistouch}
                  disabled={savingOptions}
                  onchange={(e) => updateOptions({ antiMistouch: e.currentTarget.checked })}
                />
                <span>Anti-mistouch</span>
              </label>
              <label class="toggle">
                <input
                  type="checkbox"
                  checked={options.swapWasd}
                  disabled={savingOptions}
                  onchange={(e) => updateOptions({ swapWasd: e.currentTarget.checked })}
                />
                <span>Swap WASD and arrow keys</span>
              </label>
            </div>
          {/if}
        </section>
      {/if}

      {#if timers}
        <section class="card">
          <h2>Wireless power</h2>
          <p class="muted">
            Idle timers for Bluetooth and 2.4 GHz. Changes save to the keyboard. Set to 0 to disable a timer (never sleep).
          </p>
          <div class="timers">
            {#each fields as { key, label } (key)}
              <label class="field">
                {label} (minutes)
                <input
                  type="number"
                  value={timerMinutes(timers[key])}
                  min="0"
                  max={MAX_MINUTES}
                  step="any"
                  list="ry-sleep-presets"
                  disabled={savingSleep}
                  onchange={(e) => updateTimer(key, e.currentTarget)}
                />
              </label>
            {/each}
          </div>
          <datalist id="ry-sleep-presets">
            {#each [0, 1, 5, 10, 15, 30, 60, 120, 290, 480] as preset (preset)}
              <option value={preset} label={preset === 0 ? 'Never' : `${preset} min`}></option>
            {/each}
          </datalist>
        </section>
      {:else if loading}
        <p class="muted" role="status">Reading device settings…</p>
      {:else}
        <button type="button" class="btn" onclick={load}>Retry device settings</button>
      {/if}
    </div>
  </div>
</section>

<style>
  .cards {
    display: grid;
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: 16px;
    align-items: start;
  }
  .stack {
    display: flex;
    flex-direction: column;
    gap: 16px;
  }
  dl {
    display: grid;
    grid-template-columns: max-content 1fr;
    gap: 8px 18px;
    margin: 0;
  }
  dt {
    color: var(--fg-muted);
  }
  dd {
    margin: 0;
  }
  .input-grid,
  .timers {
    display: grid;
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: 12px;
    align-items: end;
  }
  .field {
    display: flex;
    flex-direction: column;
    gap: 6px;
    font-size: 12px;
    color: var(--fg-muted);
  }
  .field input,
  .field select {
    width: 100%;
  }
  .scan-chip {
    align-self: flex-start;
    height: 32px;
    display: inline-flex;
    align-items: center;
  }
  .toggles {
    display: flex;
    flex-wrap: wrap;
    gap: 12px 20px;
    padding-top: 4px;
  }
  .toggle {
    display: inline-flex;
    align-items: center;
    gap: 8px;
    font-size: 13px;
    cursor: pointer;
  }
  p {
    margin: 0;
    font-size: 12px;
  }
  @media (max-width: 780px) {
    .cards,
    .input-grid,
    .timers {
      grid-template-columns: 1fr;
    }
  }
</style>
