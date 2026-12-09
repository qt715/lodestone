<script module lang="ts">
  import type { RoyuanApi } from '../../protocol/royuan';

  const sessions = new WeakMap<RoyuanApi, { writes: Promise<void> }>();
</script>

<script lang="ts">
  import { onMount } from 'svelte';
  import HsvPicker from '../../components/lighting/HsvPicker.svelte';
  import { hsvToRgb, rgbToHsv } from '../../components/royuan/lighting/color';
  import type { HSV } from '../../protocol/rgb';
  import type { LightState } from '../../protocol/royuan';
  import { keyboard } from '../../state/keyboard.svelte';
  import { attempt, run } from '../../state/toast.svelte';

  const connected = keyboard.royuan!;
  const { api, model } = connected;
  const flags = model.light;
  const session = sessions.get(api) ?? { writes: Promise.resolve() };
  sessions.set(api, session);

  let lighting = $state.raw<LightState>();
  let color = $state<HSV>([0, 0, 0]);
  const effect = $derived(flags.effects.find((candidate) => candidate.mode === lighting?.mode));
  let loading = $state(true);
  let timer: ReturnType<typeof setTimeout> | undefined;
  let dirty = false;
  let revision = 0;

  onMount(() => {
    void load();
    return () => {
      clearTimeout(timer);
      if (keyboard.royuan === connected) void save();
    };
  });

  function readback(state: LightState) {
    if (!lighting || lighting.r !== state.r || lighting.g !== state.g || lighting.b !== state.b) color = rgbToHsv(state);
    lighting = state;
  }

  async function load() {
    loading = true;
    await save();
    const state = await attempt('Read keyboard lighting', () => api.getLight(flags));
    if (state) readback(state);
    loading = false;
  }

  function save(reread = false): Promise<void> {
    clearTimeout(timer);
    if (!lighting || !dirty) return session.writes;
    dirty = false;
    const next = lighting;
    const current = revision;
    session.writes = session.writes.then(async () => {
      if (keyboard.royuan !== connected) return;
      const saved = await run('Set keyboard lighting', () => api.setLight(next, flags));
      if (reread || !saved) {
        // Only the current mode can be queried; a mode change may restore that mode's previous settings.
        const actual = await attempt('Read keyboard lighting', () => api.getLight(flags));
        if (current === revision) {
          if (actual) readback(actual);
          else if (!saved) lighting = undefined;
        }
      }
    });
    return session.writes;
  }

  function change(patch: Partial<LightState>) {
    if (!lighting) return;
    lighting = { ...lighting, ...patch };
    ++revision;
    dirty = true;
    clearTimeout(timer);
    timer = setTimeout(() => void save(), 350);
  }

  async function changeMode(mode: number) {
    if (!lighting || mode === lighting.mode) return;
    // Commit any pending changes to the old effect before selecting another one.
    void save();
    loading = true;
    change({ mode, option: 0 });
    await save(true);
    loading = false;
  }

  function changeColor(next: HSV) {
    color = next;
    const rgb = hsvToRgb(next);
    if (lighting && (lighting.r !== rgb.r || lighting.g !== rgb.g || lighting.b !== rgb.b)) change(rgb);
  }
</script>

<section class="panel">
  <header>
    <h1>Lighting</h1>
    <button class="btn" onclick={load} disabled={loading}>Read from keyboard</button>
  </header>
  {#if lighting}
    <section class="card">
      <div>
        <h2>RGB matrix</h2>
        <p class="muted">Changes save automatically.</p>
      </div>
      <div class="matrix-controls">
        <div class="stack">
          <label class="field">
            Effect
            <select value={lighting.mode} disabled={loading} onchange={(e) => changeMode(Number(e.currentTarget.value))}>
              {#each flags.effects as { name, mode } (mode)}<option value={mode}>{name}</option>{/each}
              {#if !effect}<option value={lighting.mode}>Effect {lighting.mode}</option>{/if}
            </select>
          </label>
          <label class="field">
            Brightness
            <span class="range">
              <input
                type="range"
                min="0"
                max={flags.brightnessMax}
                value={lighting.brightness}
                disabled={loading}
                oninput={(e) => change({ brightness: e.currentTarget.valueAsNumber })}
              />
              <!-- Level 0 is the dimmest lit setting on the NJ98-CP, not off; the board's Fn layer has the on/off key. -->
              <output>{lighting.brightness + 1}/{flags.brightnessMax + 1}</output>
            </span>
          </label>
          {#if effect?.speed}
            <label class="field">
              Effect speed
              <span class="range">
                <input
                  type="range"
                  min="0"
                  max={flags.speedMax}
                  value={lighting.speed}
                  disabled={loading}
                  oninput={(e) => change({ speed: e.currentTarget.valueAsNumber })}
                />
                <output>{Math.round((lighting.speed / flags.speedMax) * 100)}%</output>
              </span>
            </label>
          {/if}
          {#if effect?.options?.length}
            <label class="field">
              Effect variant
              <select value={lighting.option} disabled={loading} onchange={(e) => change({ option: Number(e.currentTarget.value) })}>
                {#each effect.options as name, option (option)}<option value={option}>{name}</option>{/each}
                {#if lighting.option >= effect.options.length}<option value={lighting.option}>Variant {lighting.option + 1}</option>{/if}
              </select>
            </label>
          {/if}
        </div>
        {#if effect?.color}
          <fieldset class="picker" disabled={loading}>
            <label class="field">
              Color mode
              <select value={lighting.fixed ? 'fixed' : 'rainbow'} onchange={(e) => change({ fixed: e.currentTarget.value === 'fixed' })}>
                <option value="rainbow">Rainbow</option>
                <option value="fixed">Fixed color</option>
              </select>
            </label>
            {#if lighting.fixed}
              <HsvPicker label="Effect color" {color} oninput={changeColor} />
            {/if}
          </fieldset>
        {/if}
      </div>
    </section>
  {:else if loading}
    <p class="muted" role="status">Reading keyboard lighting…</p>
  {/if}
</section>

<style>
  .card p {
    margin: 4px 0 0;
    font-size: 13px;
  }
  .matrix-controls {
    display: grid;
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: 16px 26px;
    align-items: start;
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
  @media (max-width: 940px) {
    .matrix-controls {
      grid-template-columns: minmax(0, 1fr);
    }
  }
</style>
