<script lang="ts">
  import { onMount, type Component } from 'svelte';
  import Toasts from './lib/components/Toasts.svelte';
  import Connect from './lib/components/Connect.svelte';
  import Icon, { type IconName } from './lib/components/appearance/Icon.svelte';
  import Performance from './lib/panels/Performance.svelte';
  import Advanced from './lib/panels/Advanced.svelte';
  import LiveTravel from './lib/panels/LiveTravel.svelte';
  import Calibration from './lib/panels/Calibration.svelte';
  import Keymap from './lib/panels/Keymap.svelte';
  import Macros from './lib/panels/Macros.svelte';
  import Lighting from './lib/panels/Lighting.svelte';
  import Settings from './lib/panels/Settings.svelte';
  import Appearance from './lib/panels/Appearance.svelte';
  import RoyuanPerformance from './lib/panels/royuan/Performance.svelte';
  import RoyuanLiveTravel from './lib/panels/royuan/LiveTravel.svelte';
  import RoyuanCalibration from './lib/panels/royuan/Calibration.svelte';
  import RoyuanLighting from './lib/panels/royuan/Lighting.svelte';
  import RoyuanSettings from './lib/panels/royuan/Settings.svelte';
  import RoyuanAdvanced from './lib/panels/royuan/Advanced.svelte';
  import RoyuanMacros from './lib/panels/royuan/Macros.svelte';
  import RoyuanDisplay from './lib/panels/royuan/Display.svelte';
  import { VIA_DEMO_DEFINITION } from './lib/device/fixtures/split-via';
  import { FEATURE } from './lib/protocol/keychron';
  import { keyboard } from './lib/state/keyboard.svelte';
  import { appearance } from './lib/state/appearance.svelte';

  interface Page {
    id: string;
    label: string;
    group: string;
    icon: IconName;
    component: Component;
    /** Shown only when this returns true for the connected keyboard. */
    available?: () => boolean;
  }

  const hasAnalog = () => keyboard.analog !== null;
  const hasLighting = () => (keyboard.definition?.via.menus?.length ?? 0) > 0 || keyboard.hasFeature(FEATURE.KEYCHRON_RGB);
  const isRoyuan = () => keyboard.royuan !== null;
  const isVia = () => keyboard.royuan === null;

  const pages: Page[] = [
    { id: 'performance', label: 'Performance', group: 'Hall effect', icon: 'performance', component: Performance, available: hasAnalog },
    {
      id: 'performance',
      label: 'Performance',
      group: 'Hall effect',
      icon: 'performance',
      component: RoyuanPerformance,
      available: isRoyuan,
    },
    { id: 'advanced', label: 'Advanced keys', group: 'Hall effect', icon: 'advanced', component: Advanced, available: hasAnalog },
    { id: 'advanced', label: 'Advanced keys', group: 'Hall effect', icon: 'advanced', component: RoyuanAdvanced, available: isRoyuan },
    { id: 'live', label: 'Live travel', group: 'Hall effect', icon: 'live', component: LiveTravel, available: hasAnalog },
    { id: 'live', label: 'Live travel', group: 'Hall effect', icon: 'live', component: RoyuanLiveTravel, available: isRoyuan },
    { id: 'calibration', label: 'Calibration', group: 'Hall effect', icon: 'calibration', component: Calibration, available: hasAnalog },
    {
      id: 'calibration',
      label: 'Calibration',
      group: 'Hall effect',
      icon: 'calibration',
      component: RoyuanCalibration,
      available: isRoyuan,
    },
    { id: 'keymap', label: 'Keymap', group: 'Keyboard', icon: 'keymap', component: Keymap },
    { id: 'macros', label: 'Macros', group: 'Keyboard', icon: 'macros', component: Macros, available: isVia },
    { id: 'macros', label: 'Macros', group: 'Keyboard', icon: 'macros', component: RoyuanMacros, available: isRoyuan },
    { id: 'lighting', label: 'Lighting', group: 'Keyboard', icon: 'lighting', component: Lighting, available: hasLighting },
    { id: 'lighting', label: 'Lighting', group: 'Keyboard', icon: 'lighting', component: RoyuanLighting, available: isRoyuan },
    {
      id: 'display',
      label: 'Display',
      group: 'Keyboard',
      icon: 'system',
      component: RoyuanDisplay,
      available: () => !!keyboard.royuan?.model.screen,
    },
    { id: 'settings', label: 'Settings', group: 'Keyboard', icon: 'settings', component: Settings, available: isVia },
    { id: 'settings', label: 'Settings', group: 'Keyboard', icon: 'settings', component: RoyuanSettings, available: isRoyuan },
  ];
  /** Not tied to a keyboard: pinned to the foot of the sidebar and reachable from the connect screen. */
  const appearancePage: Page = { id: 'appearance', label: 'Appearance', group: 'App', icon: 'appearance', component: Appearance };

  const pageFromHash = () => location.hash.replace(/^#\/?/, '');
  let pageId = $state(pageFromHash());
  const visible = $derived(keyboard.connected ? pages.filter((p) => p.available?.() ?? true) : []);
  const page = $derived(pageId === appearancePage.id ? appearancePage : (visible.find((p) => p.id === pageId) ?? visible[0]));
  const groups = $derived([...new Set(visible.map((p) => p.group))]);
  const rail = $derived(appearance.sidebar === 'rail');
  const showIcons = $derived(appearance.sidebar !== 'labels');

  onMount(() => {
    const params = new URLSearchParams(location.search);
    if (params.get('demo') === 'via') void keyboard.connectDemo(VIA_DEMO_DEFINITION, 'via');
    else if (params.get('demo') === 'nj98') void keyboard.connectRoyuanDemo();
    else if (params.has('demo')) void keyboard.connectDemo();
    else void keyboard.init();
  });
</script>

<svelte:window onhashchange={() => (pageId = pageFromHash())} />

{#snippet link(p: Page)}
  <a href="#/{p.id}" aria-current={p.id === page.id ? 'page' : undefined} title={rail ? p.label : undefined}>
    {#if showIcons}<Icon name={p.icon} />{/if}
    <span class="label">{p.label}</span>
  </a>
{/snippet}

{#if keyboard.connected && keyboard.definition}
  {@const firmware = keyboard.royuan
    ? `Firmware ${keyboard.royuan.firmware}`
    : (keyboard.identity?.firmware ?? `VIA protocol ${keyboard.viaProtocol}`)}
  <div class="app" class:rail>
    <nav aria-label="Pages">
      <a class="brand" href="#/{visible[0]?.id ?? ''}" title={rail ? 'Lodestone' : undefined}>
        <Icon name="logo" size={18} />
        <span class="label">Lodestone</span>
      </a>

      <section class="device" aria-label="Connected keyboard">
        <span class="status" title="Connected" aria-hidden="true"></span>
        <div class="device-text">
          <strong title={keyboard.definition.name}>{keyboard.definition.name}</strong>
          <span class="mono muted" title={firmware}>{firmware}</span>
        </div>
        {#if keyboard.mock || keyboard.royuanMock}<span class="chip demo">Demo</span>{/if}
        <button class="btn icon compact disconnect" onclick={() => keyboard.disconnect()} aria-label="Disconnect" title="Disconnect">
          <Icon name="power" />
        </button>
      </section>

      <div class="groups">
        {#each groups as group (group)}
          <section aria-label={group}>
            <h3>{group}</h3>
            {#each visible.filter((p) => p.group === group) as p (p.id)}
              {@render link(p)}
            {/each}
          </section>
        {/each}
      </div>

      <div class="foot">
        {@render link(appearancePage)}
      </div>
    </nav>
    <main>
      {#key keyboard.generation}
        <page.component />
      {/key}
    </main>
  </div>
{:else if pageId === appearancePage.id}
  <main class="solo">
    <Appearance />
  </main>
{:else}
  <Connect />
{/if}

<Toasts />

<style>
  .app {
    --sidebar-w: 248px;
    display: grid;
    grid-template-columns: var(--sidebar-w) minmax(0, 1fr);
    min-height: 100vh;
    /* The nav is sticky and only viewport-tall; paint its column down the whole page so long
       pages don't show the page background under it. */
    background: linear-gradient(
      to right,
      var(--bg-raised) calc(var(--sidebar-w) - 1px),
      var(--border) calc(var(--sidebar-w) - 1px) var(--sidebar-w),
      transparent var(--sidebar-w)
    );
  }
  .app.rail {
    --sidebar-w: 60px;
  }
  nav {
    position: sticky;
    align-self: start;
    top: 0;
    height: 100vh;
    display: flex;
    flex-direction: column;
    gap: 12px;
    padding: 14px 10px;
    background: var(--bg-raised);
    border-right: 1px solid var(--border);
    overflow-y: auto;
  }
  nav a {
    display: flex;
    align-items: center;
    gap: 10px;
    min-height: 32px;
    padding: 0 10px;
    border-radius: var(--radius-sm);
    color: var(--fg-muted);
    font-weight: 500;
    text-decoration: none;
    transition:
      background-color var(--duration) var(--ease),
      color var(--duration) var(--ease);
  }
  nav a:hover {
    background: var(--surface-hover);
    color: var(--fg);
  }
  nav a[aria-current='page'] {
    background: var(--surface-active);
    color: var(--fg);
  }
  .brand {
    min-height: 36px;
    color: var(--fg);
    font-size: 15px;
    font-weight: 600;
    letter-spacing: -0.02em;
  }
  nav a.brand:hover {
    background: transparent;
  }
  .device {
    display: grid;
    grid-template-columns: auto minmax(0, 1fr) auto;
    align-items: center;
    gap: 4px 10px;
    padding: 10px 8px 10px 12px;
    border: 1px solid var(--border);
    border-radius: var(--radius);
    background: var(--surface);
  }
  .status {
    width: 8px;
    height: 8px;
    border-radius: 50%;
    background: var(--success);
    box-shadow: 0 0 0 3px color-mix(in srgb, var(--success) 20%, transparent);
  }
  .device-text {
    display: flex;
    flex-direction: column;
    min-width: 0;
  }
  .device-text > * {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .device-text strong {
    font-weight: 600;
    font-size: 13px;
  }
  .device-text .mono {
    font-size: 11px;
  }
  .demo {
    grid-column: 2;
    grid-row: 2;
    justify-self: start;
  }
  .disconnect {
    grid-column: 3;
    grid-row: 1 / span 2;
    color: var(--fg-muted);
  }
  .groups {
    display: flex;
    flex-direction: column;
    gap: 14px;
    margin-top: 4px;
  }
  .groups section {
    display: flex;
    flex-direction: column;
    gap: 2px;
  }
  .groups h3 {
    padding: 0 10px 4px;
  }
  .foot {
    margin-top: auto;
    padding-top: 10px;
    border-top: 1px solid var(--border);
  }
  main {
    min-width: 0;
  }
  .solo {
    max-width: 1280px;
    margin: 0 auto;
  }

  /* Icons-only rail: labels stay in the accessibility tree and show as tooltips. */
  .rail nav {
    padding-inline: 8px;
    align-items: stretch;
  }
  .rail nav a {
    justify-content: center;
    padding: 0;
  }
  .rail .label,
  .rail .groups h3 {
    position: absolute;
    width: 1px;
    height: 1px;
    overflow: hidden;
    clip-path: inset(50%);
    white-space: nowrap;
  }
  .rail .groups section + section {
    padding-top: 12px;
    border-top: 1px solid var(--border);
  }
  .rail .device {
    grid-template-columns: 1fr;
    justify-items: center;
    padding: 8px 0;
    gap: 8px;
  }
  .rail .device-text,
  .rail .demo {
    display: none;
  }
  .rail .disconnect {
    grid-column: 1;
    grid-row: 2;
  }

  @media (max-width: 860px) {
    .app:not(.rail) {
      grid-template-columns: 208px minmax(0, 1fr);
    }
  }
</style>
