<script lang="ts">
  import ChoiceTiles from '../components/appearance/ChoiceTiles.svelte';
  import Icon, { type IconName } from '../components/appearance/Icon.svelte';
  import Preview from '../components/appearance/Preview.svelte';
  import { ACCENTS, appearance, formatTravel, type AppearanceSettings } from '../state/appearance.svelte';
  import { keyboard } from '../state/keyboard.svelte';
  import { toasts } from '../state/toast.svelte';

  type Option<T> = { value: T; label: string; hint?: string; icon?: IconName };
  type SegKey = 'mode' | 'density' | 'radius' | 'sidebar' | 'travelUnit' | 'motion';

  const themes: Option<AppearanceSettings['theme']>[] = [
    { value: 'vercel', label: 'Vercel', hint: 'Geist greys, blue accent' },
    { value: 'midnight', label: 'Midnight', hint: 'The original blue-grey' },
    { value: 'ember', label: 'Ember', hint: 'Warm stone and orange' },
    { value: 'contrast', label: 'High contrast', hint: 'Strong edges and text' },
  ];
  const modes: Option<AppearanceSettings['mode']>[] = [
    { value: 'system', label: 'System', icon: 'system' },
    { value: 'light', label: 'Light', icon: 'sun' },
    { value: 'dark', label: 'Dark', icon: 'moon' },
  ];
  const fonts: Option<AppearanceSettings['font']>[] = [
    { value: 'geist', label: 'Geist', hint: 'Geist Sans and Mono' },
    { value: 'system', label: 'System', hint: 'Your platform’s UI font' },
    { value: 'mono', label: 'Monospace', hint: 'Geist Mono everywhere' },
  ];
  const densities: Option<AppearanceSettings['density']>[] = [
    { value: 'comfortable', label: 'Comfortable' },
    { value: 'compact', label: 'Compact' },
  ];
  const radii: Option<AppearanceSettings['radius']>[] = [
    { value: 'sharp', label: 'Sharp' },
    { value: 'default', label: 'Default' },
    { value: 'round', label: 'Round' },
  ];
  const keycaps: Option<AppearanceSettings['keycap']>[] = [
    { value: 'sculpted', label: 'Sculpted', hint: 'Shaded caps with depth' },
    { value: 'flat', label: 'Flat', hint: 'Plain outlined caps' },
  ];
  const units: Option<AppearanceSettings['travelUnit']>[] = [
    { value: 'mm', label: 'Millimetres' },
    { value: 'percent', label: 'Percent of travel' },
  ];
  const motions: Option<AppearanceSettings['motion']>[] = [
    { value: 'system', label: 'System' },
    { value: 'reduce', label: 'Reduce' },
    { value: 'full', label: 'Full' },
  ];
  const sidebars: Option<AppearanceSettings['sidebar']>[] = [
    { value: 'icons', label: 'Icons and labels' },
    { value: 'labels', label: 'Labels only' },
    { value: 'rail', label: 'Icons only' },
  ];

  const customAccent = $derived(appearance.accent !== null && !ACCENTS.some((a) => a.value === appearance.accent));
  let fileInput: HTMLInputElement;

  function exportFile() {
    const url = URL.createObjectURL(new Blob([appearance.export()], { type: 'application/json' }));
    const link = document.createElement('a');
    link.href = url;
    link.download = 'lodestone-appearance.json';
    link.click();
    URL.revokeObjectURL(url);
  }

  async function importFile(file: File | undefined) {
    if (!file) return;
    try {
      appearance.import(await file.text());
      toasts.push('Appearance imported', 'success');
    } catch (error) {
      toasts.push(`Could not import ${file.name}: ${error instanceof Error ? error.message : error}`, 'error');
    }
    fileInput.value = '';
  }

  function reset() {
    appearance.reset();
    toasts.push('Appearance reset to defaults');
  }
</script>

{#snippet seg(label: string, key: SegKey, options: Option<string>[])}
  <div class="seg" role="group" aria-label={label}>
    {#each options as o (o.value)}
      <button type="button" aria-pressed={o.value === appearance[key]} onclick={() => appearance.set({ [key]: o.value })}>
        {#if o.icon}<Icon name={o.icon} size={14} />{/if}{o.label}
      </button>
    {/each}
  </div>
{/snippet}

<section class="panel">
  <header>
    <div class="title">
      <h1>Appearance</h1>
      <p class="muted">How Lodestone looks on this computer. Saved in this browser or app, never on the keyboard.</p>
    </div>
    <div class="row">
      {#if !keyboard.connected}
        <a class="btn" href="#/"><Icon name="back" />Back</a>
      {/if}
      <button class="btn" onclick={exportFile}><Icon name="download" />Export</button>
      <button class="btn" onclick={() => fileInput.click()}><Icon name="upload" />Import…</button>
      <input
        bind:this={fileInput}
        type="file"
        accept=".json,application/json"
        hidden
        onchange={(e) => importFile(e.currentTarget.files?.[0])}
      />
      <button class="btn" onclick={reset}><Icon name="reset" />Reset to defaults</button>
    </div>
  </header>

  <div class="layout">
    <div class="settings">
      <section class="card" aria-labelledby="ap-theme">
        <h2 id="ap-theme">Theme</h2>
        <ChoiceTiles name="theme" label="Theme" options={themes} value={appearance.theme} onselect={(theme) => appearance.set({ theme })}>
          {#snippet preview(theme)}
            <span class="mini" data-theme={theme} data-scheme={appearance.scheme}>
              <span class="mini-side"><i></i><i class="on"></i><i></i><i></i></span>
              <span class="mini-main">
                <span class="mini-line strong"></span>
                <span class="mini-line"></span>
                <span class="mini-row"><span class="mini-btn"></span><span class="mini-dot"></span></span>
              </span>
            </span>
          {/snippet}
        </ChoiceTiles>

        <div class="setting">
          <div class="text">
            <span class="name">Mode</span>
            <span class="muted">System follows your OS, switching with it.</span>
          </div>
          {@render seg('Mode', 'mode', modes)}
        </div>

        <div class="setting">
          <div class="text">
            <span class="name" id="ap-accent">Accent</span>
            <span class="muted">Selections, sliders, links and focus rings.</span>
          </div>
          <div class="swatches" role="radiogroup" aria-labelledby="ap-accent">
            <label class="swatch" title="Theme default">
              <input
                type="radio"
                name="accent"
                checked={appearance.accent === null}
                onchange={() => appearance.set({ accent: null })}
                aria-label="Theme default"
              />
              <span class="dot" data-theme={appearance.theme} data-scheme={appearance.scheme}></span>
            </label>
            {#each ACCENTS as a (a.value)}
              <label class="swatch" title={a.name}>
                <input
                  type="radio"
                  name="accent"
                  checked={appearance.accent === a.value}
                  onchange={() => appearance.set({ accent: a.value })}
                  aria-label={a.name}
                />
                <span class="dot" style:background={a.value}></span>
              </label>
            {/each}
            <label class="swatch custom" class:checked={customAccent} title="Custom colour">
              <input
                type="color"
                value={appearance.accent ?? ACCENTS[0].value}
                oninput={(e) => appearance.set({ accent: e.currentTarget.value })}
                aria-label="Custom accent colour"
              />
              <span class="dot" style:background={customAccent ? appearance.accent : undefined}>
                {#if !customAccent}+{/if}
              </span>
            </label>
            <span class="mono muted hex">{appearance.accent ?? 'default'}</span>
          </div>
        </div>
      </section>

      <section class="card" aria-labelledby="ap-type">
        <h2 id="ap-type">Type and layout</h2>
        <ChoiceTiles
          name="font"
          label="Font"
          options={fonts}
          value={appearance.font}
          onselect={(font) => appearance.set({ font })}
          min={150}
        >
          {#snippet preview(font)}
            <span class="font-sample" data-font={font}>Ag <span>1.25 mm</span></span>
          {/snippet}
        </ChoiceTiles>
        <div class="setting">
          <div class="text">
            <span class="name">Density</span>
            <span class="muted">Spacing and control heights.</span>
          </div>
          {@render seg('Density', 'density', densities)}
        </div>
        <div class="setting">
          <div class="text">
            <span class="name">Corners</span>
            <span class="muted">Radius of cards, controls and keycaps.</span>
          </div>
          {@render seg('Corners', 'radius', radii)}
        </div>
        <div class="setting">
          <div class="text">
            <span class="name">Sidebar</span>
            <span class="muted">Icons only keeps the names as tooltips.</span>
          </div>
          {@render seg('Sidebar', 'sidebar', sidebars)}
        </div>
      </section>

      <section class="card" aria-labelledby="ap-keyboard">
        <h2 id="ap-keyboard">Keyboard</h2>
        <ChoiceTiles
          name="keycap"
          label="Keycap style"
          options={keycaps}
          value={appearance.keycap}
          onselect={(keycap) => appearance.set({ keycap })}
          min={180}
        >
          {#snippet preview(keycap)}
            <span class="caps" data-keycap={keycap}>
              <span class="cap mod">Tab</span><span class="cap">A</span><span class="cap">S</span><span class="cap">D</span>
            </span>
          {/snippet}
        </ChoiceTiles>
        <div class="setting">
          <div class="text">
            <span class="name">Travel unit</span>
            <span class="muted">
              Actuation and rapid trigger read as <span class="mono">{formatTravel(12)}</span>; the keyboard still stores 0.1 mm steps.
            </span>
          </div>
          {@render seg('Travel unit', 'travelUnit', units)}
        </div>
      </section>

      <section class="card" aria-labelledby="ap-motion">
        <h2 id="ap-motion">Motion</h2>
        <div class="setting">
          <div class="text">
            <span class="name">Animations</span>
            <span class="muted">
              {appearance.reducedMotion ? 'Transitions are off.' : 'Short transitions on hover, toasts and page changes.'}
              System follows your OS reduce-motion setting.
            </span>
          </div>
          {@render seg('Animations', 'motion', motions)}
        </div>
      </section>
    </div>

    <aside class="preview" aria-label="Preview">
      <h3>Preview</h3>
      <Preview />
    </aside>
  </div>
</section>

<style>
  .title {
    display: flex;
    flex-direction: column;
    gap: 2px;
  }
  .title p {
    margin: 0;
  }
  .layout {
    display: grid;
    grid-template-columns: minmax(0, 1fr) 360px;
    gap: var(--gap);
    align-items: start;
  }
  .settings {
    display: flex;
    flex-direction: column;
    gap: var(--gap);
    min-width: 0;
  }
  .preview {
    position: sticky;
    top: var(--panel-py);
    display: flex;
    flex-direction: column;
    gap: 8px;
  }
  @media (max-width: 1180px) {
    .layout {
      grid-template-columns: minmax(0, 1fr);
    }
    .preview {
      position: static;
      order: -1;
      max-width: 520px;
    }
  }

  .card {
    gap: var(--gap);
  }
  .setting {
    display: flex;
    align-items: center;
    justify-content: space-between;
    flex-wrap: wrap;
    gap: 10px 24px;
    padding-top: var(--gap);
    border-top: 1px solid var(--border);
  }
  .setting .text {
    display: flex;
    flex-direction: column;
    gap: 2px;
    max-width: 44ch;
  }
  .setting .name {
    font-weight: 500;
  }
  .setting .muted {
    font-size: 13px;
  }
  .seg button {
    display: inline-flex;
    align-items: center;
    gap: 6px;
  }

  /* Theme tiles: a tiny app in that theme and the current scheme. */
  .mini {
    display: grid;
    grid-template-columns: 26% 1fr;
    height: 72px;
    background: var(--bg);
    border: 1px solid var(--border);
    border-radius: inherit;
  }
  .mini-side {
    display: flex;
    flex-direction: column;
    gap: 4px;
    padding: 8px 5px;
    background: var(--bg-raised);
    border-right: 1px solid var(--border);
  }
  .mini-side i {
    height: 5px;
    border-radius: 2px;
    background: var(--surface-active);
  }
  .mini-side i.on {
    background: var(--fg-muted);
  }
  .mini-main {
    display: flex;
    flex-direction: column;
    gap: 5px;
    margin: 8px;
    padding: 7px;
    border: 1px solid var(--border);
    border-radius: 4px;
    background: var(--surface);
  }
  .mini-line {
    height: 4px;
    width: 70%;
    border-radius: 2px;
    background: var(--fg-muted);
    opacity: 0.6;
  }
  .mini-line.strong {
    width: 45%;
    background: var(--fg);
    opacity: 1;
  }
  .mini-row {
    display: flex;
    align-items: center;
    justify-content: space-between;
    margin-top: auto;
  }
  .mini-btn {
    width: 26px;
    height: 9px;
    border-radius: 3px;
    background: var(--primary);
  }
  .mini-dot {
    width: 9px;
    height: 9px;
    border-radius: 50%;
    background: var(--accent);
  }

  /* Accent swatches */
  .swatches {
    display: flex;
    align-items: center;
    flex-wrap: wrap;
    gap: 6px;
  }
  .swatch {
    position: relative;
    display: grid;
    place-items: center;
    width: 30px;
    height: 30px;
    border-radius: 50%;
    cursor: pointer;
  }
  .swatch input {
    position: absolute;
    inset: 0;
    width: 100%;
    height: 100%;
    margin: 0;
    opacity: 0;
    cursor: pointer;
  }
  .swatch .dot {
    display: grid;
    place-items: center;
    width: 22px;
    height: 22px;
    border-radius: 50%;
    background: var(--accent);
    color: var(--fg-muted);
    box-shadow: inset 0 0 0 1px color-mix(in srgb, var(--fg) 14%, transparent);
    pointer-events: none;
  }
  .swatch.custom .dot {
    background: var(--surface-hover);
    border: 1px dashed var(--border-strong);
    font-weight: 500;
  }
  .swatch:has(input:checked),
  .swatch.checked {
    box-shadow: 0 0 0 2px var(--fg);
  }
  .swatch:has(input:focus-visible) {
    outline: 2px solid var(--focus-color);
    outline-offset: 2px;
  }
  .hex {
    margin-left: 6px;
    min-width: 7ch;
  }

  .font-sample {
    display: flex;
    align-items: baseline;
    gap: 10px;
    height: 56px;
    padding: 10px 12px;
    background: var(--bg);
    border: 1px solid var(--border);
    border-radius: inherit;
    font-family: var(--font-sans);
    font-size: 24px;
    font-weight: 600;
    letter-spacing: -0.03em;
  }
  .font-sample span {
    font-family: var(--font-mono);
    font-size: 13px;
    font-weight: 400;
    letter-spacing: 0;
    color: var(--fg-muted);
  }

  .caps {
    display: flex;
    gap: 5px;
    padding: 12px;
    background: var(--bg);
    border: 1px solid var(--border);
    border-radius: inherit;
  }
  .cap {
    display: grid;
    place-items: center;
    width: 34px;
    height: 34px;
    border: 1px solid var(--cap-edge);
    border-radius: var(--cap-radius);
    background: var(--cap-sheen), var(--cap);
    box-shadow: var(--cap-shadow);
    color: var(--cap-fg);
    font-size: 11px;
  }
  .cap.mod {
    width: 48px;
    background: var(--cap-sheen), var(--cap-mod);
  }
</style>
