<script module lang="ts">
  import type { Transport } from '../hid/transport';

  const sessions = new WeakMap<Transport, { writes: Promise<unknown>; dirty: boolean; lastEffect?: number }>();
</script>

<script lang="ts">
  import { onMount } from 'svelte';
  import Keyboard from '../components/Keyboard.svelte';
  import { legends } from '../components/he/legends.svelte';
  import HsvPicker from '../components/lighting/HsvPicker.svelte';
  import { hsvCss } from '../components/lighting/color';
  import MenuEditor from '../components/via/MenuEditor.svelte';
  import { parseMenus } from '../components/via/menus';
  import { isMatrixKey, keyId, type LayoutKey } from '../device/layout';
  import { FEATURE } from '../protocol/keychron';
  import {
    KeychronRgbApi,
    MatrixValue,
    MIXED_MODE,
    PER_KEY_EFFECTS,
    PER_KEY_MODE,
    VIA_CHANNEL,
    matrixRgb,
    type HSV,
    type Indicators,
    type MatrixLighting,
    type MixedEffect,
  } from '../protocol/rgb';
  import { keyboard } from '../state/keyboard.svelte';
  import { attempt, run } from '../state/toast.svelte';

  const transport = keyboard.transport!;
  const definition = keyboard.definition!;
  const keychronRgb = keyboard.hasFeature(FEATURE.KEYCHRON_RGB);
  const matrix = matrixRgb(transport);
  const rgb = new KeychronRgbApi(transport);
  const session = sessions.get(transport) ?? { writes: Promise.resolve(), dirty: false };
  sessions.set(transport, session);
  const matrixIds = [
    'id_qmk_rgb_matrix_brightness',
    'id_qmk_rgb_matrix_effect',
    'id_qmk_rgb_matrix_effect_speed',
    'id_qmk_rgb_matrix_color',
  ];
  const effects: { name: string; value: number }[] = [];
  const menus = parseMenus(definition.via.menus ?? [], (control) => {
    if (
      !keychronRgb ||
      control.channel !== VIA_CHANNEL.RgbMatrix ||
      control.address.length ||
      matrixIds[control.valueId - 1] !== control.id
    )
      return true;
    if (control.valueId === MatrixValue.Effect && control.kind === 'dropdown') {
      for (const { label, value } of control.options) if (value !== 0) effects.push({ name: label, value });
    }
    return false;
  });
  let menuEditor = $state<MenuEditor>();
  let readingMenus = $state(false);
  const indicatorsList = ['Num Lock', 'Caps Lock', 'Scroll Lock', 'Compose', 'Kana'];
  const regionColors = ['var(--accent)', 'var(--travel-2)', 'var(--travel-0)', 'var(--travel-3)'];
  let lighting = $state<MatrixLighting>();
  const matrixValues = $derived(
    keychronRgb
      ? {
          id_qmk_rgb_matrix_brightness: lighting?.brightness,
          id_qmk_rgb_matrix_effect: lighting?.effect,
          id_qmk_rgb_matrix_effect_speed: lighting?.speed,
        }
      : undefined,
  );
  let custom = $state(false);
  let indices = $state.raw<Uint8Array[]>([]);
  let ledCount = $state(0);
  let colors = $state<HSV[]>([]);
  let indicators = $state<Indicators>();
  let regions = $state<number[]>([]);
  let playlists = $state<MixedEffect[][]>([]);
  let perKeyType = $state(0);
  let lastEffect = $state(session.lastEffect ?? effects[0]?.value ?? 1);
  let loading = $state(true);
  let view = $state<'palette' | 'mixed'>('palette');
  let tools = $state<'paint' | 'select'>('paint');
  let selected = $state.raw(new Set<string>());
  let brush = $state<HSV>([228, 215, 255]);
  let regionIndex = $state(0);
  let slotIndex = $state(0);
  const slot = $derived(playlists[regionIndex]?.[slotIndex]);
  let timer: ReturnType<typeof setTimeout> | undefined;
  let revision = 0;

  onMount(() => {
    if (!keychronRgb) return;
    void load();
    void legends.ensureLoaded();
    return () => {
      clearTimeout(timer);
      if (keyboard.transport === transport) void save();
    };
  });

  async function load() {
    if (!keychronRgb) return;
    const initial = !lighting;
    loading = true;
    clearTimeout(timer);
    await save();
    lighting = await attempt('Read RGB matrix', () => matrix.read());
    if (lighting?.effect) {
      lastEffect = session.lastEffect = lighting.effect;
      if (initial && lighting.effect === MIXED_MODE) view = 'mixed';
    }
    const settings = await attempt('Read Keychron lighting', async () => {
      await rgb.version();
      const [count, ledIndices, type, config, mixed] = await Promise.all([
        rgb.ledCount(),
        Promise.all(Array.from({ length: definition.rows }, (_, row) => rgb.ledIndices(row, definition.cols))),
        rgb.perKeyType(),
        rgb.indicators(),
        rgb.mixedInfo(),
      ]);
      const [palette, assignments, lists] = await Promise.all([
        rgb.colors(count),
        rgb.regions(count),
        Promise.all(Array.from({ length: mixed.regionCount }, (_, region) => rgb.mixedEffects(region, mixed.effectsPerRegion))),
      ]);
      return { count, ledIndices, type, config, palette, assignments, lists };
    });
    if (settings) {
      ledCount = settings.count;
      indices = settings.ledIndices;
      perKeyType = settings.type;
      indicators = settings.config;
      colors = settings.palette;
      regions = settings.assignments;
      playlists = settings.lists;
      custom = true;
    }
    loading = false;
  }

  function settle() {
    clearTimeout(timer);
    timer = setTimeout(() => {
      void save();
    }, 280);
  }

  async function save() {
    const saved = session.writes.then(async () => {
      if (session.dirty && (await run('Save Keychron lighting', () => rgb.save()))) session.dirty = false;
    });
    session.writes = saved;
    await Promise.all([saved, run('Save RGB matrix', () => matrix.save())]);
  }

  function changeCustom(what: string, op: () => Promise<void>) {
    session.writes = session.writes.then(() =>
      run(what, async () => {
        session.dirty = true;
        await op();
      }),
    );
    settle();
  }

  async function changeMatrix<K extends keyof MatrixLighting>(field: K, value: MatrixLighting[K], id: MatrixValue, ...bytes: number[]) {
    if (!lighting) return;
    lighting[field] = value;
    const current = ++revision;
    const changed = run(`Set lighting ${field}`, () => matrix.set(id, ...bytes));
    settle();
    if (!(await changed) && revision === current) {
      const actual = await attempt('Read RGB matrix', () => matrix.read());
      if (actual && revision === current) lighting = actual;
    }
  }

  function effect(value: number) {
    if (value) lastEffect = session.lastEffect = value;
    if (value === PER_KEY_MODE) view = 'palette';
    if (value === MIXED_MODE) view = 'mixed';
    void changeMatrix('effect', value, MatrixValue.Effect, value);
  }

  function fill(keys: ReadonlySet<string> | null) {
    if (!custom || (keys && !keys.size)) return;
    const color: HSV = [...brush];
    const changes = new Map<number, HSV>();
    if (keys) {
      for (const key of definition.keys) {
        if (!isMatrixKey(key) || !keys.has(keyId(key))) continue;
        const led = indices[key.row][key.col];
        if (led < ledCount) changes.set(led, color);
      }
    } else {
      for (let led = 0; led < ledCount; led++) changes.set(led, color);
    }
    if (!changes.size) return;
    changeCustom('Paint key colors', async () => {
      try {
        await rgb.setColors(changes);
        for (const led of changes.keys()) colors[led] = color;
      } catch (error) {
        colors = (await attempt('Read key colors', () => rgb.colors(ledCount))) ?? colors;
        throw error;
      }
    });
  }

  function selectKeys(next: Set<string>) {
    if (view === 'palette' && tools === 'paint') {
      const stroke = next.size === 1 ? next : new Set([...next].filter((id) => !selected.has(id)));
      fill(stroke);
    }
    selected = next;
  }

  function switchView(next: typeof view) {
    view = next;
    selected = new Set();
  }

  function assignRegion(region: number) {
    const changes = new Map<number, number>();
    for (const key of definition.keys) {
      if (!isMatrixKey(key) || !selected.has(keyId(key))) continue;
      const led = indices[key.row][key.col];
      if (led < ledCount) changes.set(led, region);
    }
    if (!changes.size) return;
    changeCustom('Assign lighting region', async () => {
      try {
        await rgb.setRegions(changes);
        for (const led of changes.keys()) regions[led] = region;
      } catch (error) {
        regions = (await attempt('Read lighting regions', () => rgb.regions(ledCount))) ?? regions;
        throw error;
      }
    });
  }

  function updateSlot(patch: Partial<MixedEffect>) {
    const region = regionIndex;
    const index = slotIndex;
    changeCustom('Set regional animation', async () => {
      const next = { ...playlists[region][index], ...patch };
      await rgb.setMixedEffect(region, index, next);
      playlists[region][index] = next;
    });
  }

  function updateIndicator(patch: Partial<Indicators>) {
    changeCustom('Set lock indicators', async () => {
      if (!indicators) return;
      const next = { ...indicators, ...patch };
      await rgb.setIndicators(next);
      indicators = next;
    });
  }

  function capStyle(key: LayoutKey) {
    const led = indices[key.row]?.[key.col];
    if (!custom || led === undefined || led >= ledCount) return;
    const palette = colors[led];
    const color = view === 'mixed' ? regionColors[regions[led] % regionColors.length] : hsvCss(palette);
    return `--cap-fill: color-mix(in srgb, ${color} 46%, var(--cap-mod)); --cap-border: color-mix(in srgb, ${color} 72%, var(--border));`;
  }
</script>

<section class="panel">
  <header>
    <h1>Lighting</h1>
    <button
      class="btn"
      onclick={() => {
        void load();
        void menuEditor?.reload();
      }}
      disabled={(keychronRgb && loading) || readingMenus}
    >
      Read from keyboard
    </button>
  </header>

  {#if lighting}
    <section class="card global">
      <div class="card-heading">
        <div>
          <h2>RGB matrix</h2>
          <p class="muted">Changes apply live and save automatically.</p>
        </div>
        <label class="row power">
          <input
            type="checkbox"
            checked={lighting.effect !== 0}
            disabled={loading}
            onchange={(e) => effect(e.currentTarget.checked ? lastEffect : 0)}
          /> Lighting
        </label>
      </div>
      <div class="matrix-controls">
        <div class="stack">
          <label class="field">
            Effect
            <select value={lighting.effect} disabled={loading} onchange={(e) => effect(Number(e.currentTarget.value))}>
              <option value={0}>Off</option>
              {#each effects as { name, value } (value)}<option {value}>{name}</option>{/each}
              {#if custom}<option value={PER_KEY_MODE}>Per-key color</option><option value={MIXED_MODE}>Mixed effects</option>{/if}
              {#if lighting.effect && !effects.some(({ value }) => value === lighting!.effect) && !(custom && [PER_KEY_MODE, MIXED_MODE].includes(lighting.effect))}
                <option value={lighting.effect}>Effect {lighting.effect}</option>
              {/if}
            </select>
          </label>
          <label class="field">
            Brightness
            <span class="range">
              <input
                type="range"
                min="0"
                max="255"
                value={lighting.brightness}
                disabled={loading}
                oninput={(e) =>
                  changeMatrix('brightness', e.currentTarget.valueAsNumber, MatrixValue.Brightness, e.currentTarget.valueAsNumber)}
              />
              <output>{Math.round((lighting.brightness / 255) * 100)}%</output>
            </span>
          </label>
          {#if lighting.effect !== MIXED_MODE}
            <label class="field">
              Effect speed
              <span class="range">
                <input
                  type="range"
                  min="0"
                  max="255"
                  value={lighting.speed}
                  disabled={loading}
                  oninput={(e) => changeMatrix('speed', e.currentTarget.valueAsNumber, MatrixValue.Speed, e.currentTarget.valueAsNumber)}
                />
                <output>{Math.round((lighting.speed / 255) * 100)}%</output>
              </span>
            </label>
          {/if}
        </div>
        {#if lighting.effect === MIXED_MODE}
          <p class="muted">Each region has its own colors and speed. Set these in the mixed effects editor.</p>
        {:else if lighting.effect === PER_KEY_MODE}
          <p class="muted">Each key uses its own color from the palette editor.</p>
        {:else}
          <fieldset class="picker" disabled={loading}>
            <HsvPicker
              label="Effect color"
              color={lighting.color}
              includeValue={false}
              oninput={(value) => changeMatrix('color', value, MatrixValue.Color, value[0], value[1])}
            />
            <p class="muted">Rainbow and fixed-color effects ignore this color.</p>
          </fieldset>
        {/if}
      </div>
    </section>
  {/if}

  {#if menus.length}
    <MenuEditor bind:this={menuEditor} bind:reading={readingMenus} {transport} nodes={menus} externalValues={matrixValues} />
  {/if}

  {#if custom}
    <section class="card">
      <div class="card-heading">
        <div>
          <h2>{view === 'palette' ? 'Per-key palette' : 'Mixed effects'}</h2>
          <p class="muted">
            {view === 'palette'
              ? 'Click or drag to paint, or select keys to fill together.'
              : 'Select keys, then assign them to a region with its own effect sequence.'}
          </p>
        </div>
        <div class="seg" aria-label="Lighting editor">
          <button aria-pressed={view === 'palette'} onclick={() => switchView('palette')}>Per-key palette</button>
          <button aria-pressed={view === 'mixed'} onclick={() => switchView('mixed')}>Mixed regions</button>
        </div>
      </div>
      {#if (view === 'palette' && lighting?.effect !== PER_KEY_MODE) || (view === 'mixed' && lighting?.effect !== MIXED_MODE)}
        <div class="mode-note row">
          <span>Editing stored settings · This effect is not active</span>
          <button class="btn" disabled={loading || !lighting} onclick={() => effect(view === 'palette' ? PER_KEY_MODE : MIXED_MODE)}>
            Use this effect
          </button>
        </div>
      {/if}
      <div class="board-wrap">
        <div class="board-inner" style:max-width={`${definition.width * 57}px`}>
          <Keyboard
            {definition}
            {selected}
            mode={loading ? 'none' : 'multi'}
            onselectionchange={selectKeys}
            keyStyle={capStyle}
            maxUnit={57}
          >
            {#snippet keycap(key)}{@const led = indices[key.row]?.[key.col] ?? 255}
              <span title={view === 'mixed' && led < ledCount ? `Region ${regions[led] + 1}` : undefined}>
                {legends.label(key) || `R${key.row + 1} C${key.col + 1}`}
              </span>
            {/snippet}
          </Keyboard>
        </div>
      </div>
      {#if view === 'palette'}
        <div class="editor-controls">
          <HsvPicker label="Brush color" color={brush} oninput={(value) => (brush = value)} />
          <div class="stack">
            <label class="field">
              Per-key animation
              <select
                value={perKeyType}
                disabled={loading}
                onchange={(e) => {
                  const type = Number(e.currentTarget.value);
                  changeCustom('Set per-key animation', async () => {
                    await rgb.setPerKeyType(type);
                    perKeyType = type;
                  });
                }}
              >
                {#each PER_KEY_EFFECTS as name, type (type)}<option value={type}>{name}</option>{/each}
              </select>
            </label>
            <div class="row">
              <div class="seg" aria-label="Paint tool">
                <button aria-pressed={tools === 'paint'} onclick={() => ((tools = 'paint'), (selected = new Set()))}>Paint</button>
                <button aria-pressed={tools === 'select'} onclick={() => ((tools = 'select'), (selected = new Set()))}>Select</button>
              </div>
              <button class="btn" disabled={loading || !selected.size} onclick={() => fill(selected)}>
                Fill selected ({selected.size})
              </button>
              <button class="btn" disabled={loading} onclick={() => fill(null)}>Fill all</button>
            </div>
          </div>
        </div>
      {:else}
        <div class="row">
          {#each playlists as _, region (region)}
            <button class="btn" disabled={loading || !selected.size} onclick={() => assignRegion(region)}>
              <span class="dot" style:background={regionColors[region % regionColors.length]}></span>Assign to region {region + 1}
            </button>
          {/each}
          <span class="muted">{selected.size} selected</span>
        </div>
        <div class="editor-controls">
          <div class="stack">
            <div class="row">
              <label class="field">
                Region
                <select bind:value={regionIndex}>
                  {#each playlists as _, i (i)}<option value={i}>{i + 1}</option>{/each}
                </select>
              </label>
              <label class="field">
                Sequence slot
                <select bind:value={slotIndex}>
                  {#each playlists[regionIndex] as _, i (i)}<option value={i}>{i + 1}</option>{/each}
                </select>
              </label>
            </div>
            {#if slot}
              <label class="field">
                Animation
                <select
                  value={slot.effect}
                  disabled={loading}
                  onchange={(e) => {
                    const animation = Number(e.currentTarget.value);
                    updateSlot(
                      animation && !slot!.effect
                        ? { effect: animation, duration: 5000, saturation: 255, speed: 127 }
                        : { effect: animation },
                    );
                  }}
                >
                  <option value={0}>Unused</option>
                  {#each effects as { name, value } (value)}<option {value}>{name}</option>{/each}
                  <option value={PER_KEY_MODE}>Per-key color</option>
                </select>
              </label>
            {/if}
          </div>
          {#if slot?.effect}
            <fieldset class="picker" disabled={loading}>
              <HsvPicker
                label="Region effect color"
                color={[slot.hue, slot.saturation, 255]}
                includeValue={false}
                oninput={([hue, saturation]) => updateSlot({ hue, saturation })}
              />
              <label class="field">
                Region effect speed
                <span class="range">
                  <input
                    type="range"
                    min="0"
                    max="255"
                    value={slot.speed}
                    oninput={(e) => updateSlot({ speed: e.currentTarget.valueAsNumber })}
                  />
                  <output>{Math.round((slot.speed / 255) * 100)}%</output>
                </span>
              </label>
              <label class="field">
                Duration (ms)
                <input
                  type="number"
                  min="1000"
                  max="4294967295"
                  step="1"
                  value={slot.duration}
                  onchange={(e) => {
                    const duration = e.currentTarget.valueAsNumber;
                    if (e.currentTarget.validity.valid && Number.isInteger(duration)) updateSlot({ duration });
                    else e.currentTarget.value = String(slot!.duration);
                  }}
                />
              </label>
            </fieldset>
          {/if}
        </div>
      {/if}
    </section>
  {/if}

  {#if indicators?.supported}
    <section class="card indicators">
      <div>
        <h2>Lock indicators</h2>
        <p class="muted">Lock indicators override the corresponding key’s lighting.</p>
      </div>
      <div class="editor-controls">
        <div class="row flags">
          {#each indicatorsList as name, i (name)}
            {@const bit = 1 << i}
            {#if indicators.supported & bit}
              <label class="row">
                <input
                  type="checkbox"
                  checked={!(indicators.disabled & bit)}
                  disabled={loading}
                  onchange={(e) =>
                    updateIndicator({ disabled: e.currentTarget.checked ? indicators!.disabled & ~bit : indicators!.disabled | bit })}
                />{name}
              </label>
            {/if}
          {/each}
        </div>
        <fieldset class="picker" disabled={loading}>
          <HsvPicker label="Indicator color" color={indicators.color} minValue={128} oninput={(color) => updateIndicator({ color })} />
        </fieldset>
      </div>
    </section>
  {/if}
  {#if keychronRgb && loading}<p class="muted" role="status">Reading keyboard lighting…</p>{/if}
</section>

<style>
  .card-heading {
    display: flex;
    justify-content: space-between;
    align-items: center;
    gap: 12px;
    flex-wrap: wrap;
  }
  .card p {
    margin: 4px 0 0;
    font-size: 13px;
  }
  .matrix-controls,
  .editor-controls {
    display: grid;
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: 16px 26px;
  }
  .matrix-controls {
    align-items: start;
  }
  .matrix-controls p {
    margin-top: 16px;
  }
  .matrix-controls .picker p {
    margin-top: 8px;
  }
  .stack,
  .picker {
    display: grid;
    gap: 10px;
  }
  .picker {
    margin: 0;
    padding: 0;
    border: 0;
    min-width: 0;
  }
  .power {
    padding: 6px 10px;
    border: 1px solid var(--border);
    border-radius: var(--radius-sm);
    background: var(--bg-raised);
  }
  input[type='checkbox'] {
    accent-color: var(--accent);
  }
  .range {
    display: grid;
    grid-template-columns: 1fr 40px;
    align-items: center;
    gap: 6px;
  }
  input[type='range'] {
    margin: 0;
    min-width: 0;
  }
  output {
    font-variant-numeric: tabular-nums;
    color: var(--fg);
    text-align: right;
  }
  .mode-note {
    justify-content: space-between;
    color: var(--fg-muted);
    font-size: 12px;
  }
  .mode-note .btn {
    padding: 4px 9px;
    color: var(--accent);
  }
  .board-wrap {
    background: var(--bg-raised);
    padding: 10px;
    border: 1px solid var(--border);
    border-radius: var(--radius-sm);
    overflow-x: auto;
  }
  .board-inner {
    margin-inline: auto;
    min-width: 390px;
  }
  .board-wrap span {
    opacity: 0.78;
    font-size: 11px;
  }
  .dot {
    width: 8px;
    height: 8px;
    border-radius: 50%;
  }
  .flags {
    align-content: start;
  }
  @media (max-width: 940px) {
    .matrix-controls,
    .editor-controls {
      grid-template-columns: minmax(0, 1fr);
    }
  }
</style>
