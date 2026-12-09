<script lang="ts">
  import { hex } from '../hid/transport';
  import {
    categories,
    decodeComposite,
    encodeComposite,
    keycodeLabel,
    keycodeOptions,
    layerFunctions,
    modifierBits,
    parseKeycode,
    type Category,
    type CompositeKeycode,
    type LayerFunction,
  } from '../keycodes';
  import { keyboard } from '../state/keyboard.svelte';

  interface Props {
    value: number;
    onchange: (kc: number) => void;
    filter?: (kc: number) => boolean;
    disabled?: boolean;
    layerCount?: number;
    composites?: boolean;
  }

  let { value, onchange, filter, disabled = false, layerCount = 8, composites = true }: Props = $props();
  let category = $state<Category>('Basic');
  let search = $state('');
  let raw = $state('');
  let targetLayer = $state(1);
  let layerFn = $state<LayerFunction | 'LT' | 'LM'>('MO');
  let modFn = $state<'MT' | 'OSM' | 'MODS'>('MT');
  let tapKey = $state('KC_SPACE');
  let modBits = $state<number>(1);
  let right = $state(false);

  const custom = $derived(keyboard.definition?.customKeycodes);
  const query = $derived(search.trim().toLowerCase());
  const options = $derived(keycodeOptions(custom).filter(({ code }) => !filter || filter(code)));
  const shownCategories = $derived(
    categories.filter(
      (item) => (composites && (item === 'Layers' || item === 'Modifiers')) || options.some(({ category }) => category === item),
    ),
  );
  const entries = $derived(
    options.filter(({ label, name, aliases, code, category: entryCategory }) => {
      if (!query) return entryCategory === category;
      return [label, name, ...aliases, keycodeLabel(code, custom)].some((text) => text.toLowerCase().includes(query));
    }),
  );
  const exact = $derived.by(() => {
    if (!query) return;
    const code = parseKeycode(query, custom);
    if (code === undefined || (filter && !filter(code))) return;
    if (options.some((entry) => entry.code === code) || query.startsWith('0x')) return code;
    if (!composites) return;
    const action = decodeComposite(code);
    if (action && (!('layer' in action) || action.layer < layerCount)) return code;
  });
  const rawCode = $derived(/^(?:0x)?[0-9a-f]{1,4}$/i.test(raw.trim()) ? parseInt(raw.trim().replace(/^0x/i, ''), 16) : undefined);
  const tap = $derived(parseKeycode(tapKey));
  const mods = $derived(modBits | (right ? 0x10 : 0));
  const layerBuilder = $derived(composites && !query && category === 'Layers');
  const modBuilder = $derived(composites && !query && category === 'Modifiers');
  const needsMods = $derived(modBuilder || (layerBuilder && layerFn === 'LM'));
  const needsTap = $derived((modBuilder && modFn !== 'OSM') || (layerBuilder && layerFn === 'LT'));
  const modifierChoices = Object.entries(modifierBits);
  const maxLayer = $derived(Math.min(layerCount - 1, layerFn === 'LT' || layerFn === 'LM' ? 15 : 31));
  const built = $derived.by(() => {
    let action: CompositeKeycode;
    if (layerBuilder && targetLayer <= maxLayer) {
      if (layerFn === 'LT') action = { kind: 'LT', layer: targetLayer, key: tap ?? NaN };
      else if (layerFn === 'LM') action = { kind: 'LM', layer: targetLayer, mods };
      else action = { kind: layerFn, layer: targetLayer };
    } else if (modBuilder) {
      if (modFn === 'OSM') action = { kind: 'OSM', mods };
      else action = { kind: modFn, mods, key: tap ?? NaN };
    } else return;
    return encodeComposite(action);
  });

  const layerNames: Readonly<Record<LayerFunction | 'LT' | 'LM', string>> = {
    MO: 'MO · Momentary',
    TG: 'TG · Toggle',
    TO: 'TO · Switch to layer',
    TT: 'TT · Tap-toggle',
    OSL: 'OSL · One-shot layer',
    DF: 'DF · Default layer',
    PDF: 'PDF · Persistent default layer',
    LT: 'LT · Layer when held',
    LM: 'LM · Layer + modifiers',
  };

  function allowed(code: number | undefined): code is number {
    return code !== undefined && (!filter || filter(code));
  }

  function choose(code: number | undefined) {
    if (!disabled && allowed(code)) onchange(code);
  }
</script>

<div class="picker">
  <div class="picker-head row">
    <label class="field search">
      Find a keycode
      <input
        type="text"
        placeholder="Search name, alias, or MO(1)…"
        bind:value={search}
        onkeydown={(event) => {
          if (event.key === 'Enter') {
            event.preventDefault();
            choose(exact);
          }
        }}
      />
    </label>
    <label class="field raw">
      Raw hex
      <input
        type="text"
        placeholder="0x{hex(value, 4)}"
        bind:value={raw}
        onkeydown={(event) => {
          if (event.key === 'Enter') {
            event.preventDefault();
            choose(rawCode);
          }
        }}
      />
    </label>
    <button type="button" class="btn compact" disabled={disabled || !allowed(rawCode)} onclick={() => choose(rawCode)}>Use hex</button>
  </div>

  <div class="seg picker-tabs" aria-label="Keycode categories">
    {#each shownCategories as item (item)}
      <button
        type="button"
        aria-pressed={!query && category === item}
        onclick={() => {
          category = item;
          search = '';
        }}
      >
        {item === 'Keychron' && keyboard.royuan ? 'Keyboard' : item}
      </button>
    {/each}
  </div>

  {#if layerBuilder || modBuilder}
    <div class="builder">
      <div class="row">
        {#if layerBuilder}
          <label class="field">
            Layer function
            <select bind:value={layerFn}>
              {#each [...layerFunctions, 'LT', 'LM'] as fn (fn)}
                <option value={fn}>{layerNames[fn as keyof typeof layerNames]}</option>
              {/each}
            </select>
          </label>
          <label class="field layer-number">
            Layer
            <input type="number" min="0" max={maxLayer} step="1" bind:value={targetLayer} />
          </label>
        {:else}
          <label class="field">
            Modifier function
            <select bind:value={modFn}>
              <option value="MT">MT · Modifiers when held</option>
              <option value="MODS">Chord · Modifiers + key</option>
              <option value="OSM">OSM · One-shot modifiers</option>
            </select>
          </label>
        {/if}
        {#if needsMods}
          <label class="field">
            Side
            <select bind:value={right}>
              <option value={false}>Left</option>
              <option value={true}>Right</option>
            </select>
          </label>
          <div class="seg mods" aria-label="Modifiers">
            {#each modifierChoices as [name, bit] (bit)}
              <button type="button" aria-pressed={(modBits & bit) !== 0} onclick={() => (modBits ^= bit)}>{name}</button>
            {/each}
          </div>
        {/if}
        {#if needsTap}
          <label class="field tap">
            {modBuilder && modFn === 'MODS' ? 'Key' : 'Tap key'}
            <input type="text" placeholder="KC_SPACE" bind:value={tapKey} />
          </label>
        {/if}
        <button type="button" class="btn compact" disabled={disabled || !allowed(built)} onclick={() => choose(built)}>
          {built === undefined ? 'Choose binding' : `Use ${keycodeLabel(built)}`}
        </button>
      </div>
    </div>
  {/if}

  {#if query && exact !== undefined && allowed(exact) && !entries.some(({ code }) => code === exact)}
    <button type="button" class="btn compact exact" {disabled} onclick={() => choose(exact)}>
      Use {keycodeLabel(exact, custom)} · 0x{hex(exact, 4)}
    </button>
  {/if}
  {#if entries.length}
    <div class="keycode-list" aria-label="Available keycodes">
      {#each entries as { code, name, label, aliases } (code)}
        <button
          type="button"
          class="keycode"
          aria-pressed={value === code}
          {disabled}
          title={[name, ...aliases, `0x${hex(code, 4)}`].join(' · ')}
          onclick={() => choose(code)}
        >
          <span>{label}</span><small>{aliases[0] ?? name}</small>
        </button>
      {/each}
    </div>
  {:else if query && !allowed(exact)}
    <p class="muted no-results">No supported keycodes match “{search.trim()}”.</p>
  {:else if !query && !layerBuilder && !modBuilder}
    <p class="muted no-results">No supported keycodes in this category.</p>
  {/if}
</div>

<style>
  .picker {
    display: grid;
    gap: 10px;
  }
  .picker-head,
  .builder .row {
    align-items: end;
  }
  .search {
    flex: 1 1 180px;
  }
  .raw {
    width: 92px;
  }
  .tap {
    width: 102px;
  }
  .layer-number {
    width: 60px;
  }
  .compact {
    padding: 5px 9px;
    font-size: 12px;
    min-height: 32px;
  }
  .exact {
    justify-self: start;
  }
  .picker-tabs {
    justify-self: start;
    flex-wrap: wrap;
  }
  .picker-tabs button,
  .mods button {
    padding: 4px 8px;
    font-size: 12px;
  }
  .builder {
    padding: 8px;
    border: 1px solid var(--border);
    border-radius: var(--radius-sm);
    background: var(--bg-raised);
  }
  .keycode-list {
    display: grid;
    grid-template-columns: repeat(auto-fill, minmax(104px, 1fr));
    gap: 5px;
    max-height: 210px;
    overflow: auto;
    padding: 2px;
  }
  .keycode {
    display: grid;
    gap: 2px;
    align-content: start;
    min-width: 0;
    padding: 6px 8px;
    border: 1px solid var(--border);
    border-radius: var(--radius-sm);
    color: var(--fg);
    background: var(--bg-raised);
    text-align: left;
    font: inherit;
    font-size: 12px;
    cursor: pointer;
  }
  .keycode > * {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .keycode small {
    color: var(--fg-muted);
    font:
      10px ui-monospace,
      monospace;
  }
  .keycode:not(:disabled):hover {
    border-color: var(--fg-muted);
  }
  .keycode[aria-pressed='true'] {
    border-color: var(--accent);
    background: var(--surface-hover);
  }
  .keycode:disabled {
    cursor: not-allowed;
    opacity: 0.55;
  }
  .no-results {
    margin: 4px 0;
    font-size: 12px;
  }
</style>
