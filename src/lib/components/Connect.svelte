<script lang="ts">
  import Icon from './appearance/Icon.svelte';
  import { definitions } from '../state/definitions.svelte';
  import { keyboard } from '../state/keyboard.svelte';
  import { toasts } from '../state/toast.svelte';

  const hex4 = (n: number) => n.toString(16).toUpperCase().padStart(4, '0');
  let fileInput: HTMLInputElement;

  async function importFile(file: File | undefined) {
    if (!file) return;
    fileInput.value = '';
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

<input bind:this={fileInput} type="file" accept=".json,application/json" hidden onchange={(e) => importFile(e.currentTarget.files?.[0])} />

<div class="connect">
  <header class="top">
    <span class="brand"><Icon name="logo" size={18} />Lodestone</span>
    <a class="btn compact" href="#/appearance"><Icon name="appearance" size={14} />Appearance</a>
  </header>

  <div class="center">
    <div class="card">
      <div class="hero">
        <span class="badge" aria-hidden="true"><Icon name="usb" size={20} /></span>
        <h1>Connect your keyboard</h1>
        <p class="muted">A WebHID frontend for the keyboards I use. Speaks VIA too.</p>
      </div>

      {#if keyboard.needsDefinition}
        {@const d = keyboard.needsDefinition}
        <div class="notice">
          <div class="notice-head">
            <strong>{d.productName || 'This keyboard'}</strong>
            <span class="mono muted">{hex4(d.vendorId)}:{hex4(d.productId)}</span>
          </div>
          <p>
            Lodestone has no layout for this keyboard yet. Import its VIA definition JSON (the file you would load into usevia.app, usually
            published by the maker or in the firmware's <code>via_json</code>/<code>keymaps/via</code> folder).
          </p>
          <div class="row">
            <button class="btn primary" onclick={() => fileInput.click()}>Import definition…</button>
            <button class="btn" onclick={() => (keyboard.needsDefinition = null)}>Cancel</button>
          </div>
        </div>
      {:else if keyboard.supported}
        {#if keyboard.backend.needsPermissionPrompt}
          <p class="muted">Plug it in by USB cable. The browser asks once which device to allow; after that it reconnects by itself.</p>
          <button class="btn primary wide" disabled={keyboard.status === 'connecting'} onclick={() => keyboard.connect()}>
            {keyboard.status === 'connecting' ? 'Connecting…' : 'Connect keyboard'}
          </button>
        {:else}
          <div class="devices">
            {#each keyboard.available as device (device.id)}
              <button class="device" disabled={keyboard.status === 'connecting'} onclick={() => keyboard.connect(device)}>
                <Icon name="keymap" />
                <strong>{device.productName || 'Keyboard'}</strong>
                <span class="mono muted">{hex4(device.vendorId)}:{hex4(device.productId)}</span>
              </button>
            {:else}
              <p class="empty muted">No supported keyboard found. Plug one in by USB cable; it shows up here by itself.</p>
            {/each}
          </div>
        {/if}
      {:else}
        <p class="notice">This browser has no WebHID. Use Chrome, Chromium, Helium or Edge, or the Lodestone desktop app.</p>
      {/if}

      <div class="row foot">
        <button class="btn" onclick={() => keyboard.connectDemo()}>Try the demo keyboard</button>
        <button class="btn" onclick={() => keyboard.connectRoyuanDemo()}>Demo NJ98-CP</button>
        <button class="btn" onclick={() => fileInput.click()}>Import VIA definition…</button>
      </div>
    </div>
  </div>
</div>

<style>
  .connect {
    min-height: 100vh;
    display: flex;
    flex-direction: column;
    background: var(--bg);
  }
  .top {
    display: flex;
    align-items: center;
    justify-content: space-between;
    padding: 14px 20px;
    border-bottom: 1px solid var(--border);
    background: var(--bg-raised);
  }
  .brand {
    display: flex;
    align-items: center;
    gap: 10px;
    font-size: 15px;
    font-weight: 600;
    letter-spacing: -0.02em;
  }
  .top .btn {
    text-decoration: none;
  }
  .center {
    flex: 1;
    display: grid;
    place-items: center;
    padding: 32px 20px 64px;
  }
  .card {
    width: min(480px, 100%);
    gap: 20px;
    padding: 28px;
    box-shadow: var(--shadow-sm);
  }
  .hero {
    display: flex;
    flex-direction: column;
    gap: 6px;
  }
  .badge {
    display: grid;
    place-items: center;
    width: 40px;
    height: 40px;
    margin-bottom: 10px;
    border: 1px solid var(--border);
    border-radius: var(--radius);
    background: var(--surface-hover);
    color: var(--fg);
  }
  p {
    margin: 0;
  }
  .wide {
    width: 100%;
  }
  .notice {
    display: flex;
    flex-direction: column;
    gap: 10px;
    padding: 14px;
    border: 1px solid color-mix(in srgb, var(--warning) 45%, var(--border));
    border-radius: var(--radius-sm);
    background: color-mix(in srgb, var(--warning) 8%, var(--surface));
  }
  .notice-head {
    display: flex;
    align-items: baseline;
    justify-content: space-between;
    gap: 10px;
  }
  .devices {
    display: flex;
    flex-direction: column;
    gap: 6px;
  }
  .device {
    font: inherit;
    display: grid;
    grid-template-columns: auto 1fr auto;
    align-items: center;
    gap: 10px;
    padding: 12px 14px;
    border-radius: var(--radius-sm);
    border: 1px solid var(--border);
    background: var(--bg-raised);
    color: var(--fg);
    text-align: left;
    cursor: pointer;
    transition:
      border-color var(--duration) var(--ease),
      background-color var(--duration) var(--ease);
  }
  .device:hover:not(:disabled) {
    border-color: var(--border-strong);
    background: var(--surface-hover);
  }
  .device strong {
    font-weight: 500;
  }
  .empty {
    padding: 16px;
    border: 1px dashed var(--border-strong);
    border-radius: var(--radius-sm);
    text-align: center;
  }
  .foot {
    padding-top: 20px;
    border-top: 1px solid var(--border);
  }
</style>
