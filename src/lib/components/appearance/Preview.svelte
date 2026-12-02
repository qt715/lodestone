<script lang="ts">
  import Icon, { type IconName } from './Icon.svelte';
  import { appearance, formatTravel } from '../../state/appearance.svelte';

  /** A miniature of the app drawn with the live tokens, so every appearance change shows here at once. */
  const nav: { icon: IconName; label: string }[] = [
    { icon: 'performance', label: 'Performance' },
    { icon: 'advanced', label: 'Advanced keys' },
    { icon: 'keymap', label: 'Keymap' },
    { icon: 'lighting', label: 'Lighting' },
  ];
  const caps = ['Esc', 'Q', 'W', 'E', 'R'];
  const actuation = 12;
  const rail = $derived(appearance.sidebar === 'rail');
  const icons = $derived(appearance.sidebar !== 'labels');
</script>

<div class="frame" class:rail aria-hidden="true">
  <div class="side">
    <div class="brand">
      <Icon name="logo" size={14} />{#if !rail}<span>Lodestone</span>{/if}
    </div>
    {#each nav as item, i (item.label)}
      <div class="nav" class:active={i === 0}>
        {#if icons}<Icon name={item.icon} size={14} />{/if}
        {#if !rail}<span>{item.label}</span>{/if}
      </div>
    {/each}
  </div>
  <div class="main">
    <div class="head">Performance</div>
    <div class="card">
      <div class="caps">
        {#each caps as cap, i (cap)}
          <span class="cap" class:mod={i === 0} class:selected={i === 2}>{cap}</span>
        {/each}
      </div>
      <div class="travel">
        <div class="track">
          <span class="fill" style:height="{(actuation / 40) * 100}%"></span>
          <span class="thumb" style:top="{(actuation / 40) * 100}%"></span>
        </div>
        <div class="readout">
          <span class="muted">Actuation</span>
          <strong>{formatTravel(actuation)}</strong>
          <span class="chip">Rapid trigger</span>
        </div>
      </div>
      <div class="buttons">
        <span class="btn compact">Cancel</span>
        <span class="btn compact primary">Apply</span>
      </div>
    </div>
    <div class="toast"><Icon name="success" size={14} /><span>Saved to profile 1</span></div>
  </div>
</div>

<style>
  .frame {
    display: grid;
    grid-template-columns: 136px minmax(0, 1fr);
    min-height: 300px;
    overflow: hidden;
    border: 1px solid var(--border);
    border-radius: var(--radius);
    background: var(--bg);
    color: var(--fg);
    font-family: var(--font-sans);
    font-size: 12px;
    pointer-events: none;
    user-select: none;
  }
  .frame.rail {
    grid-template-columns: 40px minmax(0, 1fr);
  }
  .side {
    display: flex;
    flex-direction: column;
    gap: 2px;
    padding: 10px 6px;
    background: var(--bg-raised);
    border-right: 1px solid var(--border);
  }
  .brand,
  .nav {
    display: flex;
    align-items: center;
    gap: 7px;
    min-height: 24px;
    padding: 0 7px;
    border-radius: calc(var(--radius-sm) - 1px);
    white-space: nowrap;
    overflow: hidden;
  }
  .rail .brand,
  .rail .nav {
    justify-content: center;
    padding: 0;
  }
  .brand {
    font-weight: 600;
    margin-bottom: 6px;
  }
  .nav {
    color: var(--fg-muted);
    font-weight: 500;
  }
  .nav.active {
    background: var(--surface-active);
    color: var(--fg);
  }
  .main {
    position: relative;
    display: flex;
    flex-direction: column;
    gap: calc(var(--gap) * 0.6);
    padding: calc(var(--panel-py) * 0.5) calc(var(--panel-px) * 0.45);
    min-width: 0;
  }
  .head {
    font-size: 15px;
    font-weight: 600;
    letter-spacing: -0.03em;
    padding-bottom: 8px;
    border-bottom: 1px solid var(--border);
  }
  .card {
    display: flex;
    flex-direction: column;
    gap: 12px;
    padding: calc(var(--card-pad) * 0.7);
    border: 1px solid var(--border);
    border-radius: var(--radius);
    background: var(--surface);
  }
  .caps {
    display: flex;
    gap: 4px;
  }
  .cap {
    flex: 1;
    display: grid;
    place-items: center;
    height: 30px;
    min-width: 0;
    border: 1px solid var(--cap-edge);
    border-radius: var(--cap-radius);
    background: var(--cap-sheen), var(--cap);
    box-shadow: var(--cap-shadow);
    color: var(--cap-fg);
    font-size: 10px;
  }
  .cap.mod {
    flex: 1.4;
    background: var(--cap-sheen), var(--cap-mod);
  }
  .cap.selected {
    border-color: var(--accent);
    background: var(--cap-sheen), color-mix(in srgb, var(--accent) 22%, var(--cap));
    box-shadow:
      0 0 0 1px var(--accent),
      var(--cap-shadow);
  }
  .travel {
    display: flex;
    gap: 12px;
    align-items: stretch;
  }
  .track {
    position: relative;
    width: 6px;
    height: 64px;
    border-radius: 999px;
    background: var(--surface-active);
  }
  .fill {
    position: absolute;
    inset: 0 0 auto;
    border-radius: 999px;
    background: var(--accent);
  }
  .thumb {
    position: absolute;
    left: 50%;
    width: 14px;
    height: 14px;
    border-radius: 50%;
    transform: translate(-50%, -50%);
    background: var(--bg-raised);
    border: 2px solid var(--accent);
  }
  .readout {
    display: flex;
    flex-direction: column;
    align-items: flex-start;
    gap: 2px;
  }
  .readout strong {
    font-size: 18px;
    font-weight: 600;
  }
  .buttons {
    display: flex;
    justify-content: flex-end;
    gap: 6px;
  }
  .buttons .btn {
    font-size: 12px;
    cursor: default;
  }
  .toast {
    display: flex;
    align-items: center;
    gap: 8px;
    align-self: flex-end;
    padding: 8px 10px;
    border-radius: var(--radius-sm);
    background: var(--surface);
    box-shadow: var(--shadow-popover);
    color: var(--fg);
  }
  .toast :global(svg) {
    color: var(--success);
  }
</style>
