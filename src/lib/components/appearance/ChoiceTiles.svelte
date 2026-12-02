<script lang="ts" generics="T extends string">
  import type { Snippet } from 'svelte';

  /** A radio group drawn as preview tiles; native radios keep arrow-key navigation and form semantics. */
  let {
    name,
    label,
    options,
    value,
    onselect,
    preview,
    min = 140,
  }: {
    name: string;
    /** Accessible name of the group. */
    label: string;
    options: readonly { value: T; label: string; hint?: string }[];
    value: T;
    onselect: (value: T) => void;
    preview?: Snippet<[T]>;
    /** Narrowest tile width in px. */
    min?: number;
  } = $props();
</script>

<div class="tiles" role="radiogroup" aria-label={label} style:--min="{min}px">
  {#each options as option (option.value)}
    <label class="tile" class:checked={option.value === value}>
      <input
        class="sr-only"
        type="radio"
        {name}
        value={option.value}
        checked={option.value === value}
        onchange={() => onselect(option.value)}
      />
      {#if preview}<span class="preview" aria-hidden="true">{@render preview(option.value)}</span>{/if}
      <span class="text">
        <span class="name">{option.label}</span>
        {#if option.hint}<span class="hint">{option.hint}</span>{/if}
      </span>
    </label>
  {/each}
</div>

<style>
  .tiles {
    display: grid;
    grid-template-columns: repeat(auto-fill, minmax(var(--min), 1fr));
    gap: 10px;
  }
  .tile {
    position: relative;
    display: flex;
    flex-direction: column;
    gap: 10px;
    padding: 8px;
    border: 1px solid var(--border);
    border-radius: var(--radius);
    background: var(--surface);
    cursor: pointer;
    transition:
      border-color var(--duration) var(--ease),
      box-shadow var(--duration) var(--ease);
  }
  .tile:hover {
    border-color: var(--border-strong);
  }
  .tile.checked {
    border-color: var(--fg);
    box-shadow: 0 0 0 1px var(--fg);
  }
  .tile:has(input:focus-visible) {
    outline: 2px solid var(--focus-color);
    outline-offset: 2px;
  }
  .preview {
    display: block;
    overflow: hidden;
    border-radius: calc(var(--radius) - 3px);
  }
  .text {
    display: flex;
    flex-direction: column;
    gap: 1px;
    padding: 0 4px 2px;
  }
  .name {
    font-weight: 500;
  }
  .hint {
    font-size: 12px;
    color: var(--fg-muted);
  }
  .sr-only {
    position: absolute;
    width: 1px;
    height: 1px;
    margin: 0;
    opacity: 0;
    pointer-events: none;
  }
</style>
