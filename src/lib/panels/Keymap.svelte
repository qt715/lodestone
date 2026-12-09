<script lang="ts">
  import Keyboard from '../components/Keyboard.svelte';
  import KeycodePicker from '../components/KeycodePicker.svelte';
  import { isMatrixKey, keyId, selectLayout, type LayoutKey } from '../device/layout';
  import { hex, type Transport } from '../hid/transport';
  import { keycodeLabel, keycodeOptions, TRANSPARENT } from '../keycodes';
  import type { KeymapApi } from '../protocol/keymap';
  import { FEATURE, getActiveLayers } from '../protocol/keychron';
  import { ROYUAN_LAYER_NAMES, ROYUAN_LAYERS, RoyuanKeymap } from '../protocol/royuan-keymap';
  import { factoryLayer } from '../protocol/via-defaults';
  import { packLayoutOptions, unpackLayoutOptions, ViaApi } from '../protocol/via';
  import { keyboard } from '../state/keyboard.svelte';
  import { attempt, run } from '../state/toast.svelte';

  const macWinNames = ['Mac base', 'Mac Fn', 'Win base', 'Win Fn'];
  const royuan = $derived(keyboard.royuan);
  const names = $derived(royuan ? ROYUAN_LAYER_NAMES : keyboard.keychron ? macWinNames : []);
  const layerName = (index: number) => names[index] ?? `Layer ${index}`;
  const definition = $derived(keyboard.definition);
  const transport = $derived(keyboard.transport);
  // The RongYuan controller must not depend on `definition`: loading it publishes newly seen vendor keycodes there.
  const royuanKeymap = $derived(royuan ? new RoyuanKeymap(royuan.api, royuan.model, royuan.keycodes, keyboard.royuanProfile) : null);
  const via = $derived(!royuan && transport && definition ? new ViaApi(transport, definition.rows, definition.cols) : null);
  const controller: KeymapApi | null = $derived(royuanKeymap ?? via);
  const canReset = $derived(royuanKeymap ? royuanKeymap.canReset : !!via);
  /** RongYuan boards store a subset of QMK keycodes, and Fn-layer slots cannot be disabled (empty falls through). */
  const storable = $derived(royuan ? (code: number) => royuan.keycodes.toEntry(code, ROYUAN_LAYERS[layer]) !== undefined : undefined);
  const cells = $derived(definition ? definition.rows * definition.cols : 0);
  let layer = $state(0);
  let layerCount = $state(0);
  let codes = $state<number[]>([]);
  let options = $state<number[]>();
  const displayed = $derived(definition && options ? selectLayout(definition, options) : definition);
  const encoderIds = $derived([...new Set(definition?.allKeys.flatMap((key) => (key.encoder === undefined ? [] : [key.encoder])))]);
  const directions = ['Counterclockwise', 'Clockwise'] as const;
  let encoderCodes = $state<Record<number, [number, number]>>({});
  let encoderRevision = $state(0);
  let encoderDirection = $state<0 | 1 | undefined>();
  let activeBase = $state<number>();
  let selected = $state(new Set<string>());
  let busy = $state(false);
  let confirming = $state<'layer' | 'keymap' | 'import'>();
  let imported: Uint16Array | undefined;
  const selectedKeys = $derived(displayed?.keys.filter((key) => selected.has(keyId(key))) ?? []);
  const selectedKey = $derived(selectedKeys[0]);
  const selectedMatrix = $derived(selectedKeys.filter(isMatrixKey));
  // The base layer the keyboard types on: the DIP switch's when known, else the base of the layer being edited.
  const typingLayer = $derived(activeBase ?? (keyboard.keychron ? layer - (layer % 2) : 0));
  const keycodeOf = (key: LayoutKey) =>
    isMatrixKey(key) ? codes[typingLayer * cells + key.row * (definition?.cols ?? 0) + key.col] : undefined;
  const optionByCode = $derived(new Map(keycodeOptions(definition?.customKeycodes).map((option) => [option.code, option])));
  const stockLayer = $derived(keyboard.keychron && definition?.vendorId === 0x3434 && factoryLayer(definition, layer));

  function indexOf(key: LayoutKey): number {
    return layer * cells + key.row * (definition?.cols ?? 0) + key.col;
  }

  /** Long name and QMK identifier for a tooltip, e.g. "Left Control" / "KC_LEFT_CTRL". */
  function describe(code: number): { title: string; name?: string } {
    const option = optionByCode.get(code);
    const label = keycodeLabel(code, definition?.customKeycodes);
    const title = option?.category === 'Keychron' ? option.aliases[0] || label : option?.label || label;
    return { title, name: option?.name };
  }

  function keepSelection() {
    if (selectedKey) return;
    const first = displayed?.keys[0];
    selected = first ? new Set([keyId(first)]) : new Set();
  }
  async function load(api: KeymapApi, t: Transport | null, followDip: boolean) {
    busy = true;
    const data = await attempt('Read keymap', async () => {
      const count = await api.getLayerCount();
      return { count, map: await api.getKeymap(count) };
    });
    if (data) {
      layerCount = data.count;
      codes = Array.from(data.map);
      encoderRevision++;
    }
    // Reading the layers names vendor functions seen for the first time; the picker and legends read them from the definition.
    const learned = royuan?.keycodes.customKeycodes;
    if (learned && keyboard.definition && learned.length !== keyboard.definition.customKeycodes.length)
      keyboard.definition = { ...keyboard.definition, customKeycodes: [...learned] };
    if (via && definition?.layoutLabels.length) {
      const labels = definition.layoutLabels;
      const packed = await attempt('Read layout options', () => via.getLayoutOptions());
      options = packed === undefined ? undefined : unpackLayoutOptions(labels, packed);
    }
    keepSelection();
    if (t && followDip && keyboard.hasFeature(FEATURE.DEFAULT_LAYER)) {
      const active = await attempt('Read DIP switch layer', () => getActiveLayers(t));
      activeBase = active?.defaultLayer;
      if (active && active.defaultLayer < layerCount) layer = active.defaultLayer;
    }
    busy = false;
  }

  $effect(() => {
    const api = controller;
    const t = transport;
    if (!api) return;
    void load(api, t, true);
    if (!t || !keyboard.hasFeature(FEATURE.DEFAULT_LAYER)) return;
    let stopped = false;
    const timer = setInterval(async () => {
      if (busy) return;
      try {
        const { defaultLayer } = await getActiveLayers(t);
        if (!stopped) activeBase = defaultLayer;
      } catch {
        if (!stopped) activeBase = undefined;
      }
    }, 1200);
    return () => {
      stopped = true;
      clearInterval(timer);
    };
  });

  $effect(() => {
    const api = controller;
    const target = layer;
    const ids = encoderIds;
    if (!api || !layerCount || !ids.length || encoderRevision === 0) return;
    let current = true;
    encoderCodes = {};
    void attempt('Read encoder bindings', async () => {
      const entries = await Promise.all(
        ids.map(async (id) => [id, await Promise.all([api.getEncoder(target, id, false), api.getEncoder(target, id, true)])] as const),
      );
      if (current) encoderCodes = Object.fromEntries(entries);
    });
    return () => {
      current = false;
    };
  });

  async function changeOption(index: number, value: number) {
    const api = via;
    const labels = definition?.layoutLabels;
    if (!api || !labels || !options || busy) return;
    const previous = options;
    const next = [...previous];
    next[index] = value;
    options = next;
    busy = true;
    const stored = await attempt('Set layout option', async () => {
      await api.setLayoutOptions(packLayoutOptions(labels, next));
      return unpackLayoutOptions(labels, await api.getLayoutOptions());
    });
    options = stored ?? previous;
    keepSelection();
    busy = false;
  }

  async function assignEncoder(id: number, direction: 0 | 1, code: number) {
    const api = controller;
    if (!api || busy || !encoderCodes[id] || encoderCodes[id][direction] === code) return;
    busy = true;
    if (await run('Set encoder binding', () => api.setEncoder(layer, id, direction === 1, code))) encoderCodes[id][direction] = code;
    busy = false;
  }

  async function assign(key: LayoutKey, code: number) {
    const api = controller;
    const index = indexOf(key);
    if (!api || busy || codes[index] === code) return;
    busy = true;
    if (await run('Set keycode', () => api.setKeycode(layer, key.row, key.col, code))) codes[index] = code;
    busy = false;
  }

  async function assignMany(keys: readonly LayoutKey[], code: number) {
    const api = controller;
    const target = layer;
    const pending = keys.filter((key) => codes[indexOf(key)] !== code);
    if (!api || busy || !pending.length) return;
    busy = true;
    await run(`Set ${pending.length} keycodes`, async () => {
      for (const key of pending) {
        await api.setKeycode(target, key.row, key.col, code);
        codes[target * cells + key.row * (definition?.cols ?? 0) + key.col] = code;
      }
    });
    busy = false;
  }

  function exportMap() {
    if (!definition) return;
    const { vendorId, productId, rows, cols } = definition;
    const layers = Array.from({ length: layerCount }, (_, i) => codes.slice(i * cells, (i + 1) * cells));
    const contents = JSON.stringify({ version: 1, vendorId, productId, rows, cols, layers }, null, 2);
    const url = URL.createObjectURL(new Blob([contents], { type: 'application/json' }));
    const link = document.createElement('a');
    link.href = url;
    link.download = `${hex(vendorId, 4)}-${hex(productId, 4)}-keymap.json`.toLowerCase();
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 0);
  }

  async function readImport(input: HTMLInputElement) {
    const file = input.files?.[0];
    input.value = '';
    if (!file || !definition || busy) return;
    const { vendorId, productId, rows, cols } = definition;
    busy = true;
    const map = await attempt('Import keymap', async () => {
      const data: unknown = JSON.parse(await file.text());
      if (!data || typeof data !== 'object') throw new Error('Expected a keymap JSON object');
      const { version, vendorId: vendor, productId: product, rows: r, cols: c, layers } = data as Record<string, unknown>;
      if (
        version !== 1 ||
        vendor !== vendorId ||
        product !== productId ||
        r !== rows ||
        c !== cols ||
        !Array.isArray(layers) ||
        layers.length !== layerCount
      ) {
        throw new Error('Backup does not match this keyboard and layer count');
      }
      const result = new Uint16Array(layerCount * cells);
      for (const [index, values] of layers.entries()) {
        if (
          !Array.isArray(values) ||
          values.length !== cells ||
          values.some((code) => !Number.isInteger(code) || code < 0 || code > 0xffff)
        ) {
          throw new Error(`Layer ${index} has invalid matrix data`);
        }
        result.set(values, index * cells);
      }
      return result;
    });
    busy = false;
    if (map) {
      imported = map;
      confirming = 'import';
    }
  }

  async function confirm() {
    const api = controller;
    const t = transport;
    if (!api || busy || !confirming) return;
    const action = confirming;
    const data = imported;
    const target = layer;
    const factory = stockLayer;
    confirming = undefined;
    imported = undefined;
    busy = true;
    if (action === 'layer' && factory && via) await run('Reset layer', () => via.setLayer(target, factory));
    else if (action === 'keymap') await run('Reset keymap', () => api.resetKeymap());
    else if (action === 'import' && data) await run('Write keymap backup', () => api.setKeymap(data));
    // A bulk operation can stop after writing some chunks; read back even on failure.
    await load(api, t, false);
  }

  let fileInput = $state<HTMLInputElement>();
</script>

<section class="panel">
  <header>
    <div>
      <h1>Keymap</h1>
      <p class="muted subtitle">Choose a key, then a binding. Changes are saved to the keyboard immediately.</p>
    </div>
    {#if controller && keyboard.hasFeature(FEATURE.DEFAULT_LAYER)}
      <div class="chip dip" title="Base layer selected by the Mac/Win hardware switch">
        <span class="dip-dot" class:known={activeBase !== undefined}></span>
        DIP switch <strong>{activeBase === undefined ? '—' : layerName(activeBase)}</strong>
      </div>
    {/if}
  </header>

  {#if !controller || !definition || !displayed}
    <p class="muted">Connect a keyboard to view its keymap.</p>
  {:else if layerCount === 0}
    {#if busy}
      <p class="muted">Reading keymap…</p>
    {:else}
      <button type="button" class="btn retry" onclick={() => controller && load(controller, transport, true)}> Read keymap </button>
    {/if}
  {:else}
    <div class="card board-card">
      <div class="board-head row">
        <div class="seg layers" aria-label="Keymap layers">
          {#each { length: layerCount } as _, index}
            <button
              type="button"
              aria-pressed={layer === index}
              class:dip-layer={index === activeBase}
              disabled={busy || !!confirming}
              onclick={() => (layer = index)}
              title={layerName(index)}
            >
              <span class="layer-index mono" class:named={!!names[index]}>{index}</span>{#if names[index]}{names[index]}{/if}
            </button>
          {/each}
        </div>
        <button
          type="button"
          class="btn compact"
          disabled={busy || !!confirming}
          onclick={() => controller && load(controller, transport, false)}
        >
          {busy ? 'Working…' : 'Reload'}
        </button>
      </div>
      <Keyboard
        definition={displayed}
        {selected}
        mode="multi"
        keycap={legend}
        tooltip={keyTip}
        {keycodeOf}
        maxUnit={59}
        onselectionchange={(next) => {
          selected = next;
          encoderDirection = undefined;
        }}
      />
      {#snippet legend(key: LayoutKey)}
        {#if key.encoder !== undefined}
          {@const pair = encoderCodes[key.encoder]}
          <span class="encoder-legend">
            {#if pair}<span>↺ {keycodeLabel(pair[0], definition.customKeycodes)}</span><span>
                ↻ {keycodeLabel(pair[1], definition.customKeycodes)}
              </span>
            {:else}<span>Encoder {key.encoder + 1}</span>{/if}
          </span>
        {:else}
          {@const code = codes[indexOf(key)]}
          <span class="legend" class:transparent={code === TRANSPARENT}>{keycodeLabel(code, definition.customKeycodes)}</span>
        {/if}
      {/snippet}
      {#snippet binding(label: string, code: number)}
        {@const about = describe(code)}
        <div class="tip-line">
          {#if label}<span class="tip-label">{label}</span>{/if}
          <strong>{about.title}</strong>
        </div>
        <div class="tip-code mono">{about.name ? `${about.name} · ` : ''}0x{hex(code, 4)}</div>
      {/snippet}
      {#snippet keyTip(key: LayoutKey)}
        <div class="tip">
          {#if key.encoder !== undefined}
            {@const pair = encoderCodes[key.encoder]}
            <div class="tip-head">Encoder {key.encoder + 1} · {layerName(layer)}</div>
            {#if pair}
              {@render binding('↺', pair[0])}
              {@render binding('↻', pair[1])}
            {/if}
            {#if isMatrixKey(key)}{@render binding('Press', codes[indexOf(key)])}{/if}
          {:else}
            {@const code = codes[indexOf(key)]}
            <div class="tip-head">R{key.row} · C{key.col} · {layerName(layer)}</div>
            {@render binding('', code)}
            {#if code === TRANSPARENT}<div class="tip-note">Falls through to a lower active layer.</div>{/if}
          {/if}
        </div>
      {/snippet}
      {#if options?.length}
        <div class="row layout-options" aria-label="Layout options">
          {#each definition.layoutLabels as label, index}
            {#if typeof label === 'string'}
              <label class="row">
                <input
                  type="checkbox"
                  checked={Boolean(options[index])}
                  disabled={busy || !!confirming}
                  onchange={(event) => changeOption(index, Number(event.currentTarget.checked))}
                />{label}
              </label>
            {:else}
              <label class="row">
                {label[0]}
                <select
                  value={options[index]}
                  disabled={busy || !!confirming}
                  onchange={(event) => changeOption(index, Number(event.currentTarget.value))}
                >
                  {#each label.slice(1) as choice, value}<option {value}>{choice}</option>{/each}
                </select>
              </label>
            {/if}
          {/each}
        </div>
      {/if}
      <div class="board-foot row">
        <span class="muted transparent-note"><code>Trns</code> falls through to a lower active layer.</span>
        {#if encoderIds.length}<span class="muted transparent-note">JSON backup includes matrix keys only.</span>{/if}
        <div class="row actions">
          <button type="button" class="btn compact" disabled={busy || !!confirming} onclick={exportMap}>Export JSON</button>
          <button type="button" class="btn compact" disabled={busy || !!confirming} onclick={() => fileInput?.click()}>Import JSON</button>
          <input
            type="file"
            accept=".json,application/json"
            hidden
            bind:this={fileInput}
            onchange={(event) => readImport(event.currentTarget)}
          />
          {#if stockLayer}
            <button type="button" class="btn compact danger" disabled={busy || !!confirming} onclick={() => (confirming = 'layer')}>
              Reset layer
            </button>
          {/if}
          {#if canReset}
            <button type="button" class="btn compact danger" disabled={busy || !!confirming} onclick={() => (confirming = 'keymap')}>
              Reset keymap
            </button>
          {/if}
        </div>
      </div>
      {#if confirming}
        <div class="confirm row">
          <span>
            {confirming === 'layer'
              ? `Restore ${layerName(layer)} to its factory bindings?`
              : confirming === 'keymap'
                ? 'Restore factory bindings on every layer?'
                : 'Replace all layers with the backup?'}
          </span>
          <button type="button" class="btn compact danger" onclick={confirm}>
            {confirming === 'import' ? 'Replace keymap' : 'Restore defaults'}
          </button>
          <button
            type="button"
            class="btn compact"
            onclick={() => {
              confirming = undefined;
              imported = undefined;
            }}
          >
            Cancel
          </button>
        </div>
      {/if}
    </div>
    {#if selectedKeys.length > 1}
      {@const keys = selectedMatrix}
      {@const first = keys[0] && codes[indexOf(keys[0])]}
      {@const mixed = keys.some((key) => codes[indexOf(key)] !== first)}
      <div class="card">
        <div class="row binding-head">
          <h2>{selectedKeys.length} keys</h2>
          {#if first !== undefined}
            <span class="chip">
              {#if mixed}Mixed bindings{:else}{keycodeLabel(first, definition.customKeycodes)} <code>0x{hex(first, 4)}</code>{/if}
            </span>
          {/if}
          {#if keys.length < selectedKeys.length}<span class="muted matrix">Knob rotation is set one encoder at a time.</span>{/if}
        </div>
        {#if first !== undefined}
          <KeycodePicker
            value={first}
            onchange={(value) => assignMany(keys, value)}
            disabled={busy || !!confirming}
            {layerCount}
            filter={storable}
            composites={!royuan}
          />
        {/if}
      </div>
    {:else if selectedKey}
      {@const key = selectedKey}
      {#if key.encoder !== undefined}
        {@const id = key.encoder}
        {@const pair = encoderCodes[id]}
        <div class="card">
          <div class="row binding-head"><h2>Encoder {id + 1}</h2></div>
          {#if pair}
            <div class="seg encoder-directions" aria-label="Encoder direction">
              {#each [0, 1] as direction}
                {@const index = direction as 0 | 1}
                <button
                  type="button"
                  aria-pressed={encoderDirection === index}
                  onclick={() => (encoderDirection = encoderDirection === index ? undefined : index)}
                >
                  {directions[index]} · {keycodeLabel(pair[index], definition.customKeycodes)}
                </button>
              {/each}
            </div>
            {#if encoderDirection !== undefined}
              {@const direction = encoderDirection}
              <KeycodePicker
                value={pair[direction]}
                onchange={(value) => assignEncoder(id, direction, value)}
                disabled={busy || !!confirming}
                {layerCount}
                filter={storable}
                composites={!royuan}
              />
            {/if}
          {:else}
            <p class="muted">Encoder bindings unavailable.</p>
          {/if}
        </div>
      {/if}
      {#if isMatrixKey(key)}
        {@const code = codes[indexOf(key)]}
        <div class="card">
          <div class="row binding-head">
            <h2>{key.encoder === undefined ? 'Key binding' : 'Encoder press binding'}</h2>
            <span class="chip">{keycodeLabel(code, definition.customKeycodes)} <code>0x{hex(code, 4)}</code></span>
            <span class="muted matrix">R{key.row} · C{key.col}</span>
          </div>
          <KeycodePicker
            value={code}
            onchange={(value) => assign(key, value)}
            disabled={busy || !!confirming}
            {layerCount}
            filter={storable}
            composites={!royuan}
          />
        </div>
      {/if}
    {:else}
      <p class="muted empty">Select a key to change its binding: click it, drag a box around several, or press it on your keyboard.</p>
    {/if}
  {/if}
</section>

<style>
  header {
    align-items: flex-start;
    flex-wrap: wrap;
  }
  .subtitle {
    margin: 3px 0 0;
    font-size: 13px;
  }
  .dip {
    padding: 4px 9px;
    gap: 7px;
    margin-top: 2px;
  }
  .dip strong {
    color: var(--fg);
    font-weight: 550;
  }
  .dip-dot {
    width: 6px;
    height: 6px;
    border-radius: 50%;
    background: var(--fg-muted);
  }
  .dip-dot.known {
    background: var(--success);
  }
  .board-card {
    gap: 12px;
  }
  .board-head,
  .board-foot {
    justify-content: space-between;
  }
  .layers {
    flex-wrap: wrap;
  }
  .layers button {
    position: relative;
    font-size: 12px;
    padding: 5px 9px;
  }
  .layers button:disabled {
    cursor: not-allowed;
  }
  .layers .layer-index {
    opacity: 0.65;
  }
  .layer-index.named {
    margin-right: 5px;
  }
  .layers .dip-layer::after {
    content: '';
    position: absolute;
    bottom: 1px;
    left: 30%;
    right: 30%;
    height: 1px;
    background: var(--success);
  }
  .compact {
    padding: 5px 9px;
    font-size: 12px;
  }
  .transparent {
    opacity: 0.42;
  }
  .legend {
    overflow-wrap: anywhere;
  }
  .tip {
    display: grid;
    gap: 3px;
  }
  .tip-head {
    color: var(--fg-muted);
    font-size: 11px;
  }
  .tip-line {
    display: flex;
    align-items: baseline;
    gap: 6px;
  }
  .tip-label {
    color: var(--fg-muted);
    min-width: 1em;
  }
  .tip-code {
    color: var(--fg-muted);
    font-size: 11px;
  }
  .tip-note {
    color: var(--fg-muted);
  }
  .empty {
    margin: 0;
    font-size: 13px;
  }
  .encoder-legend {
    display: grid;
    gap: 2px;
    font-size: 0.83em;
    line-height: 1.05;
  }
  .encoder-directions {
    align-self: start;
  }
  .layout-options {
    flex-wrap: wrap;
    font-size: 13px;
  }
  .transparent-note,
  .matrix {
    font-size: 12px;
  }
  .actions {
    gap: 6px;
  }
  .binding-head .chip {
    gap: 7px;
    color: var(--fg);
  }
  .binding-head code {
    color: var(--fg-muted);
  }
  .confirm {
    justify-content: end;
    font-size: 12px;
    color: var(--danger);
  }
  .retry {
    align-self: start;
  }
</style>
