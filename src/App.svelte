<script lang="ts">
  import { onMount, type Component } from 'svelte';
  import Toasts from './lib/components/Toasts.svelte';
  import Connect from './lib/components/Connect.svelte';
  import Performance from './lib/panels/Performance.svelte';
  import Advanced from './lib/panels/Advanced.svelte';
  import LiveTravel from './lib/panels/LiveTravel.svelte';
  import Calibration from './lib/panels/Calibration.svelte';
  import Keymap from './lib/panels/Keymap.svelte';
  import Macros from './lib/panels/Macros.svelte';
  import Lighting from './lib/panels/Lighting.svelte';
  import Settings from './lib/panels/Settings.svelte';
  import { VIA_DEMO_DEFINITION } from './lib/device/fixtures/split-via';
  import { FEATURE } from './lib/protocol/keychron';
  import { keyboard } from './lib/state/keyboard.svelte';

  interface Page {
    id: string;
    label: string;
    group: string;
    component: Component;
    /** Shown only when this returns true for the connected keyboard. */
    available?: () => boolean;
  }

  const hasAnalog = () => keyboard.analog !== null;
  const hasLighting = () => (keyboard.definition?.via.menus?.length ?? 0) > 0 || keyboard.hasFeature(FEATURE.KEYCHRON_RGB);

  const pages: Page[] = [
    { id: 'performance', label: 'Performance', group: 'Hall effect', component: Performance, available: hasAnalog },
    { id: 'advanced', label: 'Advanced keys', group: 'Hall effect', component: Advanced, available: hasAnalog },
    { id: 'live', label: 'Live travel', group: 'Hall effect', component: LiveTravel, available: hasAnalog },
    { id: 'calibration', label: 'Calibration', group: 'Hall effect', component: Calibration, available: hasAnalog },
    { id: 'keymap', label: 'Keymap', group: 'Keyboard', component: Keymap },
    { id: 'macros', label: 'Macros', group: 'Keyboard', component: Macros },
    { id: 'lighting', label: 'Lighting', group: 'Keyboard', component: Lighting, available: hasLighting },
    { id: 'settings', label: 'Settings', group: 'Keyboard', component: Settings },
  ];

  const pageFromHash = () => location.hash.replace(/^#\/?/, '');
  let pageId = $state(pageFromHash());
  const visible = $derived(keyboard.connected ? pages.filter((p) => p.available?.() ?? true) : []);
  const page = $derived(visible.find((p) => p.id === pageId) ?? visible[0]);
  const groups = $derived([...new Set(visible.map((p) => p.group))]);

  onMount(() => {
    const params = new URLSearchParams(location.search);
    if (params.get('demo') === 'via') void keyboard.connectDemo(VIA_DEMO_DEFINITION, 'via');
    else if (params.has('demo')) void keyboard.connectDemo();
    else void keyboard.init();
  });
</script>

<svelte:window onhashchange={() => (pageId = pageFromHash())} />

{#if keyboard.connected && keyboard.definition}
  <div class="app">
    <nav>
      <div class="device">
        <strong>{keyboard.definition.name}</strong>
        <span class="muted mono">{keyboard.identity?.firmware ?? `VIA protocol ${keyboard.viaProtocol}`}</span>
        {#if keyboard.mock}<span class="chip">demo</span>{/if}
        <button class="btn" onclick={() => keyboard.disconnect()}>Disconnect</button>
      </div>
      {#each groups as group (group)}
        <h3>{group}</h3>
        {#each visible.filter((p) => p.group === group) as p (p.id)}
          <a href="#/{p.id}" aria-current={p.id === page.id ? 'page' : undefined}>{p.label}</a>
        {/each}
      {/each}
    </nav>
    <main>
      {#key keyboard.generation}
        <page.component />
      {/key}
    </main>
  </div>
{:else}
  <Connect />
{/if}

<Toasts />

<style>
  .app {
    display: grid;
    grid-template-columns: 232px 1fr;
    min-height: 100vh;
  }
  nav {
    position: sticky;
    align-self: start;
    top: 0;
    height: 100vh;
    display: flex;
    flex-direction: column;
    gap: 2px;
    padding: 18px 12px;
    background: var(--bg-raised);
    border-right: 1px solid var(--border);
  }
  nav h3 {
    margin: 16px 10px 6px;
    font-size: 11px;
  }
  nav a {
    padding: 7px 10px;
    border-radius: var(--radius-sm);
    color: var(--fg-muted);
    text-decoration: none;
  }
  nav a:hover {
    background: var(--surface);
    color: var(--fg);
  }
  nav a[aria-current='page'] {
    background: var(--surface-hover);
    color: var(--fg);
  }
  .device {
    display: flex;
    flex-direction: column;
    align-items: flex-start;
    gap: 6px;
    padding: 4px 10px 12px;
    border-bottom: 1px solid var(--border);
  }
  .device .btn {
    padding: 4px 10px;
    font-size: 12px;
  }
  main {
    min-width: 0;
  }
</style>
