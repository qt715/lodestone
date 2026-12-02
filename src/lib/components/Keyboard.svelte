<script lang="ts">
  import type { Snippet } from 'svelte';
  import { keyId, type KeyboardDefinition, type LayoutKey } from '../device/layout';

  interface Props {
    definition: KeyboardDefinition;
    /** Selected key ids (`"row,col"`). */
    selected?: Set<string>;
    /** none: display only; single: one key; multi: click, drag, Ctrl/Cmd-click to toggle, Shift-click to add. */
    mode?: 'none' | 'single' | 'multi';
    /** Content drawn inside each keycap. */
    keycap?: Snippet<[LayoutKey]>;
    /** Extra inline style per key, e.g. `--cap-fill: ...` for heatmaps. */
    keyStyle?: (key: LayoutKey) => string | undefined;
    /** Extra class names per key. */
    keyClass?: (key: LayoutKey) => string | undefined;
    onselectionchange?: (selected: Set<string>) => void;
    /** Largest key unit in px; the board scales down to fit its container. */
    maxUnit?: number;
  }

  let {
    definition,
    selected = $bindable(new Set<string>()),
    mode = 'none',
    keycap,
    keyStyle,
    keyClass,
    onselectionchange,
    maxUnit = 58,
  }: Props = $props();

  let width = $state(0);
  const gap = 0.06;
  const unit = $derived(Math.max(24, Math.min(maxUnit, width / definition.width)));

  let dragging = false;

  function commit(next: Set<string>) {
    selected = next;
    onselectionchange?.(next);
  }

  function down(event: PointerEvent, key: LayoutKey) {
    if (mode === 'none' || event.button !== 0) return;
    const id = keyId(key);
    if (mode === 'single') return commit(new Set([id]));
    const next = new Set(selected);
    if (event.ctrlKey || event.metaKey) {
      if (next.has(id)) next.delete(id);
      else next.add(id);
    } else if (event.shiftKey) {
      next.add(id);
    } else {
      next.clear();
      next.add(id);
      dragging = true;
    }
    commit(next);
  }

  function enter(key: LayoutKey) {
    if (!dragging || selected.has(keyId(key))) return;
    commit(new Set([...selected, keyId(key)]));
  }
</script>

<svelte:window onpointerup={() => (dragging = false)} />

<div class="board" bind:clientWidth={width} style:height="{definition.height * unit}px">
  {#each definition.keys as key (keyId(key))}
    <button
      type="button"
      class="key {keyClass?.(key) ?? ''}"
      class:selected={selected.has(keyId(key))}
      class:interactive={mode !== 'none'}
      class:mod={key.color !== '#cccccc'}
      class:encoder={key.encoder !== undefined}
      style:left="{(key.x - definition.minX + gap / 2) * unit}px"
      style:top="{(key.y - definition.minY + gap / 2) * unit}px"
      style:width="{(key.w - gap) * unit}px"
      style:height="{(key.h - gap) * unit}px"
      style:transform={key.r ? `rotate(${key.r}deg)` : undefined}
      style:transform-origin={key.r ? `${(key.rx - key.x - gap / 2) * unit}px ${(key.ry - key.y - gap / 2) * unit}px` : undefined}
      style={keyStyle?.(key)}
      tabindex={mode === 'none' ? -1 : 0}
      aria-pressed={mode === 'none' ? undefined : selected.has(keyId(key))}
      onpointerdown={(e) => down(e, key)}
      onpointerenter={() => enter(key)}
      onkeydown={(e) =>
        (e.key === 'Enter' || e.key === ' ') &&
        down(new PointerEvent('pointerdown', { ctrlKey: e.ctrlKey, metaKey: e.metaKey, shiftKey: e.shiftKey }), key)}
    >
      {#if keycap}{@render keycap(key)}{/if}
    </button>
  {/each}
</div>

<style>
  .board {
    position: relative;
    width: 100%;
    user-select: none;
    touch-action: none;
  }
  .key {
    position: absolute;
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    gap: 2px;
    padding: 3px;
    overflow: hidden;
    border-radius: 7px;
    border: 1px solid var(--cap-border, var(--border));
    background: var(--cap-fill, var(--cap));
    color: var(--fg);
    font: inherit;
    font-size: 11px;
    line-height: 1.15;
    text-align: center;
    box-shadow: inset 0 -3px 0 rgb(0 0 0 / 0.25);
    cursor: default;
  }
  .key.mod {
    background: var(--cap-fill, var(--cap-mod));
  }
  .key.interactive {
    cursor: pointer;
  }
  .key.interactive:hover {
    border-color: var(--fg-muted);
  }
  .key:focus-visible {
    outline: 2px solid var(--accent);
    outline-offset: 1px;
  }
  .key.selected {
    border-color: var(--accent);
    box-shadow:
      inset 0 0 0 1px var(--accent),
      0 0 0 2px color-mix(in srgb, var(--accent) 35%, transparent);
  }
  .key.encoder {
    border-radius: 50%;
  }
</style>
