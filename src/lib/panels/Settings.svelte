<script lang="ts">
  import { onMount } from 'svelte';
  import { hex } from '../hid/transport';
  import { DEBOUNCE_MODES, MISC_FEATURE, MiscApi, type DfuInfo, type NkroInfo, type WirelessTimeouts } from '../protocol/misc';
  import { enterBootloader } from '../protocol/keychron';
  import { definitions } from '../state/definitions.svelte';
  import { keyboard } from '../state/keyboard.svelte';
  import { attempt, run } from '../state/toast.svelte';

  const api = new MiscApi(keyboard.transport!);
  let miscVersion = $state<number>();
  let dfu = $state<DfuInfo>();
  let nkro = $state<NkroInfo>();
  let wireless = $state<WirelessTimeouts>();
  let rate = $state<{ divisor: number; supported: number }>();
  let debounce = $state<{ backend: number; mode: number; time: number }>();
  let loading = $state(true);
  let savingWireless = $state(false);
  let savingDebounce = $state(false);
  let savingRate = $state(false);
  let savingNkro = $state(false);
  const bootloaders: Record<number, string> = { 0: 'Unknown type', 1: 'STM32 DFU', 2: 'WB32 DFU' };
  const rates = [8000, 4000, 2000, 1000, 500, 250, 125];
  let confirmBoot = $state(false);
  let definitionInput = $state<HTMLInputElement>();
  const device = keyboard.definition!;
  const keychron = keyboard.keychron;

  async function importDefinition(input: HTMLInputElement) {
    const file = input.files?.[0];
    input.value = '';
    if (file) await run('Import keyboard definition', async () => definitions.import(await file.text()));
  }

  async function rebootToBootloader() {
    confirmBoot = false;
    // The keyboard leaves USB at once, so a missing reply is expected rather than a failure.
    await enterBootloader(keyboard.transport!).catch(() => undefined);
  }

  onMount(() => {
    if (keychron) void load();
  });

  async function load() {
    loading = true;
    const info = await attempt('Read settings capabilities', () => api.info());
    if (info) {
      miscVersion = info.version;
      const { features } = info;
      const [dfuInfo, rollover, timeouts, reportRate, debounceInfo] = await Promise.all([
        features & MISC_FEATURE.DFU_INFO ? attempt('Read DFU information', () => api.dfu()) : undefined,
        features & MISC_FEATURE.NKRO ? attempt('Read keyboard rollover', () => api.nkro()) : undefined,
        features & MISC_FEATURE.WIRELESS ? attempt('Read wireless timeouts', () => api.wireless()) : undefined,
        features & MISC_FEATURE.REPORT_RATE ? attempt('Read USB report rate', () => api.reportRate()) : undefined,
        features & MISC_FEATURE.DEBOUNCE ? attempt('Read debounce settings', () => api.debounce()) : undefined,
      ]);
      dfu = dfuInfo;
      nkro = rollover;
      wireless = timeouts;
      rate = reportRate;
      debounce = debounceInfo?.backend === 0 ? debounceInfo : undefined;
      // LANGUAGE is only an opaque EEPROM byte on this build, unrelated to the physical Mac/Win switch.
    }
    loading = false;
  }

  async function updateWireless(field: keyof WirelessTimeouts, input: HTMLInputElement) {
    if (!wireless || savingWireless) return;
    const next = { ...wireless, [field]: input.valueAsNumber };
    savingWireless = true;
    if (await run('Set wireless timeouts', () => api.setWireless(next))) wireless = next;
    else input.value = String(wireless[field]);
    savingWireless = false;
  }

  async function updateNkro(input: HTMLInputElement) {
    if (!nkro?.configurable) return;
    savingNkro = true;
    const enabled = input.checked;
    if (await run('Set keyboard rollover', () => api.setNkro(enabled))) nkro.enabled = enabled;
    else input.checked = nkro.enabled;
    savingNkro = false;
  }

  async function updateRate(input: HTMLSelectElement) {
    if (!rate) return;
    savingRate = true;
    const divisor = Number(input.value);
    if (await run('Set USB report rate', () => api.setReportRate(divisor))) rate.divisor = divisor;
    else input.value = String(rate.divisor);
    savingRate = false;
  }

  async function updateDebounce(mode: number, time: number, input: HTMLInputElement | HTMLSelectElement) {
    if (!debounce) return;
    savingDebounce = true;
    if (await run('Set debounce', () => api.setDebounce(mode, time))) debounce = { ...debounce, mode, time };
    else input.value = String(input instanceof HTMLSelectElement ? debounce.mode : debounce.time);
    savingDebounce = false;
  }
</script>

<section class="panel">
  <header>
    <h1>Settings</h1>
    <span class="chip">{keyboard.mock ? 'Demo device' : 'Connected device'}</span>
  </header>

  <div class="cards">
    <section class="card">
      <h2>Device information</h2>
      <dl>
        <dt>Keyboard</dt>
        <dd>{device.name}</dd>
        <dt>USB ID</dt>
        <dd class="mono">{hex(device.vendorId, 4)}:{hex(device.productId, 4)}</dd>
        {#if keyboard.identity}<dt>Firmware</dt>
          <dd class="mono">{keyboard.identity.firmware}</dd>{/if}
        <dt>VIA protocol</dt>
        <dd class="mono">0x{hex(keyboard.viaProtocol, 4)}</dd>
        <dt>Definition</dt>
        <dd>{device.source === 'imported' ? 'Imported' : 'Bundled'}</dd>
        {#if keyboard.identity}<dt>Keychron protocol</dt>
          <dd class="mono">0x{hex(keyboard.identity.protocolVersion)}</dd>{/if}
        {#if miscVersion !== undefined}<dt>Settings protocol</dt>
          <dd class="mono">0x{hex(miscVersion, 4)}</dd>{/if}
        {#if keyboard.analog}
          <dt>Analog protocol</dt>
          <dd class="mono">0x{hex(keyboard.analogVersion, 4)}</dd>
          <dt>Continuous rapid trigger</dt>
          <dd>{keyboard.continuousRapidTrigger ? 'Supported' : 'Not supported'}</dd>
        {/if}
        {#if dfu?.chip}<dt>Microcontroller</dt>
          <dd class="mono">{dfu.chip}</dd>{/if}
        {#if dfu?.bootloader !== undefined}
          <dt>Bootloader</dt>
          <dd>{bootloaders[dfu.bootloader] ?? `Type ${dfu.bootloader}`}</dd>
        {/if}
      </dl>
    </section>

    {#if keychron}
      <div class="stack">
        {#if nkro || rate || debounce}
          <section class="card">
            <h2>Keyboard input</h2>
            {#if nkro}
              <div class="setting">
                <div>
                  <strong>Key rollover</strong>
                  <p class="muted">
                    {nkro.adaptive
                      ? 'Firmware uses N-key rollover for additional keys when the standard six-key report fills up.'
                      : 'Report more than six simultaneous key presses.'}
                  </p>
                </div>
                {#if nkro.configurable}
                  <label class="row">
                    <input type="checkbox" checked={nkro.enabled} disabled={savingNkro} onchange={(e) => updateNkro(e.currentTarget)} /> NKRO
                  </label>
                {:else}
                  <span class="chip">{nkro.adaptive ? 'Adaptive' : nkro.enabled ? 'On' : 'Off'}</span>
                {/if}
              </div>
            {/if}
            {#if rate}
              <label class="field usb-rate">
                USB report rate
                <select value={rate.divisor} disabled={savingRate} onchange={(e) => updateRate(e.currentTarget)}>
                  {#each rates as hz, divisor (hz)}
                    {#if rate.supported & (1 << divisor)}<option value={divisor}>{hz} Hz</option>{/if}
                  {/each}
                </select>
              </label>
            {/if}
            {#if debounce}
              <div class="row">
                <label class="field">
                  Debounce algorithm
                  <select
                    value={debounce.mode}
                    disabled={savingDebounce}
                    onchange={(e) =>
                      updateDebounce(
                        Number(e.currentTarget.value),
                        Math.min(debounce!.time, e.currentTarget.value === '5' ? 127 : 255),
                        e.currentTarget,
                      )}
                  >
                    {#each DEBOUNCE_MODES as name, mode (mode)}<option value={mode}>{name}</option>{/each}
                  </select>
                </label>
                <label class="field">
                  Debounce (ms)
                  <input
                    type="number"
                    value={debounce.time}
                    min="0"
                    max={debounce.mode === 5 ? 127 : 255}
                    step="1"
                    disabled={savingDebounce || debounce.mode === 6}
                    onchange={(e) => updateDebounce(debounce!.mode, e.currentTarget.valueAsNumber, e.currentTarget)}
                  />
                </label>
              </div>
            {/if}
          </section>
        {/if}

        {#if wireless}
          <section class="card">
            <h2>Wireless power</h2>
            <p class="muted">Idle timers for Bluetooth and 2.4 GHz. Changes save to the keyboard.</p>
            <div class="timers">
              <label class="field">
                Turn off backlight (seconds)
                <input
                  type="number"
                  value={wireless.backlight}
                  min="5"
                  max="65535"
                  step="1"
                  disabled={savingWireless}
                  onchange={(e) => updateWireless('backlight', e.currentTarget)}
                />
              </label>
              <label class="field">
                Enter sleep (seconds)
                <input
                  type="number"
                  value={wireless.sleep}
                  min="60"
                  max="65535"
                  step="1"
                  disabled={savingWireless}
                  onchange={(e) => updateWireless('sleep', e.currentTarget)}
                />
              </label>
            </div>
          </section>
        {/if}
        {#if loading}
          <p class="muted" role="status">Reading device settings…</p>
        {:else if miscVersion === undefined}
          <button class="btn" onclick={load}>Retry device settings</button>
        {/if}
      </div>
    {/if}
  </div>

  {#if keychron}
    <div class="cards">
      <section class="card">
        <h2>Factory reset</h2>
        <p>
          On the keyboard, hold <kbd>Fn</kbd> + <kbd>J</kbd> + <kbd>Z</kbd> for 4 seconds. The backlight flashes red to confirm. Reconnect in
          this app to reload the defaults.
        </p>
        <p class="muted">
          This restores the keymap, macros, lighting, wireless settings and HE profiles (including advanced keys), and resets the wireless
          module. Valid switch calibration is restored from the keyboard’s separate calibration storage.
        </p>
      </section>
      <section class="card">
        <h2>Bootloader</h2>
        {#if keyboard.bootloaderJump}
          <p>
            Restart the keyboard into its STM32 bootloader to flash firmware. Your keymap, profiles and lighting stay as they are. The
            keyboard stops typing until it is flashed or replugged.
          </p>
          <div class="row">
            {#if confirmBoot}
              <button class="btn danger" onclick={rebootToBootloader}>Restart into bootloader</button>
              <button class="btn" onclick={() => (confirmBoot = false)}>Cancel</button>
            {:else}
              <button class="btn" onclick={() => (confirmBoot = true)}>Enter bootloader…</button>
            {/if}
          </div>
          <p class="muted">
            Fallback when the firmware is broken: Cable mode, unplug, hold <kbd>Esc</kbd> while plugging in. That route also wipes keymap, profiles
            and lighting on the next boot (calibration survives).
          </p>
        {:else}
          <p>
            Set the connection switch to Cable. Unplug USB, hold <kbd>Esc</kbd> while plugging it back in, then release the key when the device
            enters DFU.
          </p>
          <p class="warning">
            Starting with Esc held also marks saved settings for reset on the next normal boot. Back up your settings first.
          </p>
        {/if}
      </section>
    </div>
  {/if}

  <section class="card">
    <div class="row definitions-heading">
      <h2>Keyboard definitions</h2>
      <button type="button" class="btn" onclick={() => definitionInput?.click()}>Import VIA JSON</button>
      <input
        type="file"
        accept=".json,application/json"
        hidden
        bind:this={definitionInput}
        onchange={(event) => importDefinition(event.currentTarget)}
      />
    </div>
    <p class="muted">Imported definitions take precedence over bundled ones. Reconnect to apply changes to the current keyboard.</p>
    {#if definitions.imported.length}
      <ul class="definitions">
        {#each definitions.imported as definition (`${definition.vendorId}:${definition.productId}`)}
          <li class="row">
            <span><strong>{definition.name}</strong> <code>{hex(definition.vendorId, 4)}:{hex(definition.productId, 4)}</code></span>
            <button
              type="button"
              class="btn danger"
              aria-label={`Remove ${definition.name}`}
              onclick={() => run('Remove keyboard definition', async () => definitions.remove(definition))}
            >
              Remove
            </button>
          </li>
        {/each}
      </ul>
    {:else}
      <p class="muted">No imported definitions.</p>
    {/if}
  </section>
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
  .setting {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
  }
  .setting p {
    margin-top: 4px;
  }
  .timers {
    display: grid;
    grid-template-columns: 1fr 1fr;
    gap: 12px;
  }
  input[type='number'] {
    width: 100%;
  }
  input[type='checkbox'] {
    accent-color: var(--accent);
  }
  .usb-rate {
    align-self: start;
  }
  kbd {
    padding: 1px 4px;
    border: 1px solid var(--border);
    border-radius: 4px;
    background: var(--bg-raised);
  }
  .warning {
    color: var(--warning);
  }
  .definitions-heading,
  .definitions li {
    justify-content: space-between;
  }
  .definitions {
    list-style: none;
    margin: 0;
    padding: 0;
  }
  .definitions li {
    border-top: 1px solid var(--border);
    padding: 8px 0;
  }
  .definitions code {
    color: var(--fg-muted);
  }
  @media (max-width: 970px) {
    .cards {
      grid-template-columns: minmax(0, 1fr);
    }
  }
</style>
