<script lang="ts">
  import { definitions } from '../state/definitions.svelte';
  import { keyboard } from '../state/keyboard.svelte';
  import { toasts } from '../state/toast.svelte';

  const hex4 = (n: number) => n.toString(16).toUpperCase().padStart(4, '0');

  async function importFile(file: File | undefined) {
    if (!file) return;
    try {
      const def = definitions.import(await file.text());
      const pending = keyboard.needsDefinition;
      if (pending && (def.vendorId !== pending.vendorId || def.productId !== pending.productId)) {
        toasts.push(`Imported ${def.name}, but it is for ${hex4(def.vendorId)}:${hex4(def.productId)}, not this keyboard`, 'error');
        return;
      }
      toasts.push(`Imported ${def.name}`, 'success');
      await keyboard.retryPending();
    } catch (error) {
      toasts.push(`Could not import ${file.name}: ${error instanceof Error ? error.message : error}`, 'error');
    }
  }
</script>

<div class="connect">
  <div class="card">
    <div class="brand">
      <h1>Lodestone</h1>
      <span class="muted">Configurator for VIA keyboards and Keychron Hall-effect boards</span>
    </div>

    {#if keyboard.needsDefinition}
      {@const d = keyboard.needsDefinition}
      <div class="notice">
        <strong>{d.productName || 'This keyboard'}</strong>
        <span class="mono muted">{hex4(d.vendorId)}:{hex4(d.productId)}</span>
        <p>
          Lodestone has no layout for this keyboard yet. Import its VIA definition JSON (the file you would load into usevia.app, usually
          published by the maker or in the firmware's <code>via_json</code>/<code>keymaps/via</code> folder).
        </p>
        <div class="row">
          <label class="btn primary">
            Import definition…
            <input type="file" accept=".json,application/json" hidden onchange={(e) => importFile(e.currentTarget.files?.[0])} />
          </label>
          <button class="btn" onclick={() => (keyboard.needsDefinition = null)}>Cancel</button>
        </div>
      </div>
    {:else if keyboard.supported}
      <p class="muted">Connect your keyboard by USB cable.</p>
      {#if keyboard.backend.needsPermissionPrompt}
        <p class="muted">The browser asks once which device to allow; after that it reconnects by itself.</p>
        <div class="row">
          <button class="btn primary" disabled={keyboard.status === 'connecting'} onclick={() => keyboard.connect()}>
            {keyboard.status === 'connecting' ? 'Connecting…' : 'Connect keyboard'}
          </button>
        </div>
      {:else}
        <div class="devices">
          {#each keyboard.available as device (device.id)}
            <button class="device" disabled={keyboard.status === 'connecting'} onclick={() => keyboard.connect(device)}>
              <strong>{device.productName || 'Keyboard'}</strong>
              <span class="mono muted">{hex4(device.vendorId)}:{hex4(device.productId)}</span>
            </button>
          {:else}
            <p class="muted">No VIA keyboard found. Plug one in by cable; it shows up here by itself.</p>
          {/each}
        </div>
      {/if}
    {:else}
      <p>This browser has no WebHID. Use Chrome, Chromium, Helium or Edge, or the Lodestone desktop app.</p>
    {/if}

    <div class="row foot">
      <button class="btn" onclick={() => keyboard.connectDemo()}>Try the demo keyboard</button>
      <label class="btn">
        Import VIA definition…
        <input type="file" accept=".json,application/json" hidden onchange={(e) => importFile(e.currentTarget.files?.[0])} />
      </label>
    </div>
  </div>
</div>

<style>
  .connect {
    min-height: 100vh;
    display: grid;
    place-items: center;
    padding: 24px;
  }
  .card {
    width: min(520px, 100%);
    gap: 16px;
  }
  .brand {
    display: flex;
    flex-direction: column;
    gap: 2px;
  }
  p {
    margin: 0;
  }
  .notice {
    display: flex;
    flex-direction: column;
    gap: 8px;
    padding: 12px;
    border: 1px solid var(--warning);
    border-radius: var(--radius-sm);
  }
  .devices {
    display: flex;
    flex-direction: column;
    gap: 6px;
  }
  .device {
    font: inherit;
    display: flex;
    justify-content: space-between;
    align-items: center;
    padding: 10px 12px;
    border-radius: var(--radius-sm);
    border: 1px solid var(--border);
    background: var(--bg-raised);
    color: var(--fg);
    cursor: pointer;
  }
  .device:hover:not(:disabled) {
    border-color: var(--accent);
  }
  .foot {
    padding-top: 12px;
    border-top: 1px solid var(--border);
  }
  label.btn {
    cursor: pointer;
  }
</style>
