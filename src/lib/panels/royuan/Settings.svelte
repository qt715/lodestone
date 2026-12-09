<script lang="ts">
  import { onMount } from 'svelte';
  import { MAX_MINUTES, timerMinutes, timerSeconds } from '../../components/royuan/settings/timers';
  import { hex } from '../../hid/transport';
  import type { SleepTimers } from '../../protocol/royuan';
  import { keyboard } from '../../state/keyboard.svelte';
  import { attempt, run } from '../../state/toast.svelte';

  const connected = keyboard.royuan!;
  const { api, model, deviceId, firmware } = connected;
  const device = keyboard.definition!;
  const fields: { key: keyof SleepTimers; label: string }[] = [
    { key: 'bluetooth', label: 'Bluetooth sleep' },
    { key: 'wireless', label: '2.4 GHz sleep' },
    { key: 'deepBluetooth', label: 'Bluetooth deep sleep' },
    { key: 'deepWireless', label: '2.4 GHz deep sleep' },
  ];
  let timers = $state<SleepTimers>();
  let loading = $state(true);
  let savingSleep = $state(false);
  let savingProfile = $state(false);

  onMount(() => {
    void load();
  });

  async function load() {
    loading = true;
    timers = await attempt('Read sleep timers', () => api.getSleep());
    loading = false;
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
      if (await run('Set sleep timers', () => api.setSleep(next))) timers = next;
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
</script>

<section class="panel">
  <header>
    <h1>Settings</h1>
    <span class="chip">{keyboard.royuanMock ? 'Demo device' : 'Connected device'}</span>
  </header>
  <div class="cards">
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
      </dl>
    </section>
    <div class="stack">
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
        <p class="muted" role="status">Reading sleep timers…</p>
      {:else}
        <button class="btn" onclick={load}>Retry sleep timers</button>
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
    display: grid;
    gap: 16px;
  }
  dl {
    display: grid;
    grid-template-columns: minmax(132px, 0.9fr) minmax(0, 1.1fr);
    margin: 0;
    font-size: 13px;
  }
  dt,
  dd {
    padding: 7px 0;
    border-bottom: 1px solid var(--border);
  }
  dt {
    color: var(--fg-muted);
    padding-right: 10px;
  }
  dd {
    margin: 0;
    overflow-wrap: anywhere;
  }
  dt:last-of-type,
  dd:last-of-type {
    border: none;
  }
  p {
    margin: 0;
    font-size: 13px;
  }
  .timers {
    display: grid;
    grid-template-columns: 1fr 1fr;
    gap: 12px;
  }
  input[type='number'] {
    width: 100%;
  }
  @media (max-width: 970px) {
    .cards {
      grid-template-columns: minmax(0, 1fr);
    }
  }
</style>
