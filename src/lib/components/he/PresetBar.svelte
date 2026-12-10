<script lang="ts">
  import { tick } from 'svelte';
  import { BasicMode, FULL_TRAVEL } from '../../protocol/analog';
  import { appearance } from '../../state/appearance.svelte';
  import { PRESET_NAME_MAX, presetFrom, presetMatches, resolvePresetMode, type EffectiveTravel, type TravelPreset } from './presets';
  import { presets } from './presets.svelte';
  import { MODE_LABEL } from './travel';
  import { formatTravelValue } from './vertical';

  interface Props {
    /** Modes the keyboard accepts; presets needing another are disabled. */
    modes: BasicMode[];
    /** Effective setting of the current target. */
    current: EffectiveTravel;
    span?: number;
    step?: number;
    onapply: (p: TravelPreset) => Promise<unknown>;
  }

  let { modes, current, span = FULL_TRAVEL, step = 1, onapply }: Props = $props();

  let naming = $state(false);
  let name = $state('');
  let busy = $state<string | null>(null);
  let input = $state<HTMLInputElement>();

  const savable = $derived(presetFrom('current', 'current', current) !== undefined);
  const fmt = (u: number) => formatTravelValue(u, appearance.travelUnit, span, Number.isInteger(u) ? 1 : Math.min(step, 0.1));

  const summary = (p: TravelPreset) => {
    const resolved = resolvePresetMode(p.mode, modes) ?? p.mode;
    return resolved === BasicMode.Regular
      ? fmt(p.actuation)
      : `${fmt(p.actuation)} · ${resolved === BasicMode.RapidContinuous ? 'CRT' : 'RT'} ${fmt(p.rtPress)}${
          p.rtRelease === p.rtPress ? '' : `/${fmt(p.rtRelease)}`
        }`;
  };

  async function apply(p: TravelPreset) {
    const resolved = resolvePresetMode(p.mode, modes);
    if (!resolved) return;
    busy = p.id;
    await onapply(resolved === p.mode ? p : { ...p, mode: resolved });
    busy = null;
  }

  async function startSave() {
    name = '';
    naming = true;
    await tick();
    input?.focus();
  }

  function save() {
    if (name.trim() === '') return;
    presets.save(name, current);
    naming = false;
  }
</script>

<div class="presets">
  <div class="chips" role="group" aria-label="Presets">
    {#each presets.all as p (p.id)}
      {@const resolved = resolvePresetMode(p.mode, modes)}
      {@const active = presetMatches(p, current, modes)}
      <span class="preset" class:active class:custom={!p.builtin}>
        <button
          type="button"
          class="apply"
          aria-pressed={active}
          disabled={busy !== null || resolved === undefined}
          title={resolved !== undefined ? `${MODE_LABEL[resolved]}, ${summary(p)}` : `${MODE_LABEL[p.mode]} needs newer firmware`}
          onclick={() => apply(p)}
        >
          <span class="name">{p.name}</span>
          <span class="sum">{summary(p)}</span>
        </button>
        {#if !p.builtin}
          <button
            type="button"
            class="remove"
            aria-label="Delete preset {p.name}"
            title="Delete preset"
            onclick={() => presets.remove(p.id)}
          >
            <svg viewBox="0 0 10 10" aria-hidden="true"><path d="M2 2 8 8M8 2 2 8" /></svg>
          </button>
        {/if}
      </span>
    {/each}
  </div>
  {#if naming}
    <form
      class="save-form"
      onsubmit={(e) => {
        e.preventDefault();
        save();
      }}
    >
      <input
        bind:this={input}
        bind:value={name}
        type="text"
        maxlength={PRESET_NAME_MAX}
        placeholder="Preset name"
        aria-label="Preset name"
        onkeydown={(e) => e.key === 'Escape' && (naming = false)}
      />
      <button type="submit" class="btn small primary" disabled={name.trim() === ''}>Save</button>
      <button type="button" class="btn small" onclick={() => (naming = false)}>Cancel</button>
    </form>
  {:else}
    <button
      type="button"
      class="btn small save"
      disabled={!savable}
      title={savable
        ? 'Save the current setting as a preset on this computer'
        : 'The selected keys differ; select keys that share a setting'}
      onclick={startSave}
    >
      Save current as preset
    </button>
  {/if}
</div>

<style>
  .presets {
    display: flex;
    flex-direction: column;
    align-items: flex-start;
    gap: 10px;
  }
  .chips {
    display: flex;
    flex-wrap: wrap;
    gap: 6px;
  }
  .preset {
    display: inline-flex;
    align-items: stretch;
    border: 1px solid var(--border);
    border-radius: var(--radius-sm);
    background: var(--bg-raised);
    transition: border-color var(--duration) var(--ease);
  }
  .preset:hover:not(:has(:disabled)) {
    border-color: var(--fg-muted);
  }
  .preset.active {
    border-color: var(--accent);
    background: var(--accent-soft, color-mix(in srgb, var(--accent) 14%, var(--bg-raised)));
  }
  .apply {
    font: inherit;
    display: flex;
    flex-direction: column;
    align-items: flex-start;
    gap: 1px;
    padding: 5px 10px;
    border: 0;
    border-radius: inherit;
    background: transparent;
    color: var(--fg);
    cursor: pointer;
    text-align: left;
  }
  .apply:disabled {
    cursor: not-allowed;
    opacity: 0.5;
  }
  .name {
    font-size: 12px;
    font-weight: 500;
  }
  .sum {
    font-family: var(--font-mono);
    font-size: 10px;
    color: var(--fg-muted);
    white-space: nowrap;
  }
  .remove {
    display: grid;
    place-items: center;
    width: 24px;
    padding: 0;
    border: 0;
    border-left: 1px solid var(--border);
    border-radius: 0 var(--radius-sm) var(--radius-sm) 0;
    background: transparent;
    color: var(--fg-muted);
    cursor: pointer;
  }
  .remove:hover {
    color: var(--danger);
  }
  .remove svg {
    width: 9px;
    height: 9px;
    stroke: currentColor;
    stroke-width: 1.5;
    stroke-linecap: round;
  }
  .save-form {
    display: flex;
    align-items: center;
    gap: 6px;
  }
  .save-form input {
    width: 180px;
    padding: 4px 8px;
  }
  .btn.small {
    padding: 4px 10px;
    font-size: 12px;
  }
</style>
