<script lang="ts">
  import { GAMEPAD_AXES, GAMEPAD_BUTTON_0 } from '../../protocol/analog';
  import { controller } from './controller.svelte';
  import { GAMEPAD_BUTTONS, gamepadTarget } from './model';

  interface Props {
    /** Current js_axis value of the key. */
    value: number;
    onchange: (target: number) => void;
  }

  let { value, onchange }: Props = $props();

  const axes = GAMEPAD_AXES.map((_, i) => i);
  const buttons = Array.from({ length: GAMEPAD_BUTTONS }, (_, i) => GAMEPAD_BUTTON_0 + i);
  const current = $derived(gamepadTarget(value, controller.xinput));
</script>

<div class="targets">
  <p class="summary">
    Sends <strong>{current.label}</strong>
    {#if current.inactive}<span class="warn">— {current.note}</span>{/if}
  </p>
  <div class="group">
    <h3>Analog {controller.xinput ? 'sticks & triggers' : 'axes'}</h3>
    <div class="chips axes">
      {#each axes as t (t)}
        {@const info = gamepadTarget(t, controller.xinput)}
        <button
          class="pick"
          class:inactive={info.inactive}
          aria-pressed={value === t}
          onclick={() => onchange(t)}
          title={info.note ? `${info.label}: ${info.note}` : info.label}
        >
          {info.label}
        </button>
      {/each}
    </div>
    <p class="muted note">
      Output follows key travel through the analog curve{controller.xinput ? ' (triggers use plain travel)' : ''}. Opposite half-axes on two
      keys form one axis.
    </p>
  </div>
  <div class="group">
    <h3>Buttons</h3>
    <div class="chips buttons">
      {#each buttons as t (t)}
        {@const info = gamepadTarget(t, controller.xinput)}
        <button
          class="pick"
          class:inactive={info.inactive}
          aria-pressed={value === t}
          onclick={() => onchange(t)}
          title={info.note ? `${info.label}: ${info.note}` : info.label}
        >
          {info.label}
        </button>
      {/each}
    </div>
  </div>
</div>

<style>
  .targets {
    display: flex;
    flex-direction: column;
    gap: 14px;
  }
  .summary {
    margin: 0;
  }
  .group {
    display: flex;
    flex-direction: column;
    gap: 8px;
  }
  .group h3 {
    margin: 0;
  }
  .chips {
    display: grid;
    gap: 4px;
  }
  .chips.axes {
    grid-template-columns: repeat(4, minmax(0, 1fr));
  }
  .chips.buttons {
    grid-template-columns: repeat(auto-fill, minmax(96px, 1fr));
  }
  .pick {
    font: inherit;
    font-size: 12px;
    height: 30px;
    padding: 0 8px;
    border: 1px solid var(--border);
    border-radius: var(--radius-sm);
    background: var(--bg-raised);
    color: var(--fg);
    cursor: pointer;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .pick:hover {
    border-color: var(--fg-muted);
  }
  .pick.inactive {
    color: var(--fg-muted);
    border-style: dashed;
  }
  .pick[aria-pressed='true'] {
    border-color: var(--accent);
    background: color-mix(in srgb, var(--accent) 18%, var(--bg-raised));
  }
  .note {
    margin: 0;
    font-size: 12px;
  }
  .warn {
    color: var(--warning);
  }
</style>
