<script lang="ts">
  import type { KeyEntry } from '../../../protocol/royuan';
  import { dksGrid, editDksGrid, isEmptyEntry, type DksDraft } from './model';

  interface Props {
    draft: DksDraft;
    label: (entry: KeyEntry) => string;
    picking: number | null;
    unitMm: number;
    disabled: boolean;
    onpick: (row: number) => void;
    onaction: (row: number, byte: number) => void;
  }
  let { draft, label, picking, unitMm, disabled, onpick, onaction }: Props = $props();
  const events = [
    { name: 'First press', arrow: '↓' },
    { name: 'Second press', arrow: '↓' },
    { name: 'Second release', arrow: '↑' },
    { name: 'First release', arrow: '↑' },
  ];
  const cells = $derived(draft.actions.map(dksGrid));
  const lengths = $derived([draft.first, draft.second, draft.second, draft.first]);
</script>

<div class="grid" role="grid" aria-label="Dynamic keystroke actions">
  <div class="line head" role="row">
    <span class="muted" role="columnheader">Keycode</span>
    {#each events as event, i (i)}
      <span class="event" role="columnheader">
        <span class="arrow" class:deep={i === 1 || i === 2}>{event.arrow}</span>
        <span>{event.name}</span>
        <span class="mono muted">{(lengths[i] * unitMm).toFixed(2)} mm</span>
      </span>
    {/each}
  </div>
  {#each draft.entries as entry, row (row)}
    {@const empty = isEmptyEntry(entry)}
    <div class="line" role="row">
      <div role="gridcell">
        <button
          class="kc"
          class:empty
          class:active={picking === row}
          {disabled}
          onclick={() => onpick(row)}
          aria-label="Choose {row === 0 ? 'base' : `keycode ${row + 1}`}"
        >
          <span class="mono">{empty ? '+ Keycode' : label(entry)}</span>
          {#if row === 0}<small class="muted">Base</small>{/if}
        </button>
      </div>
      {#each events as event, i (i)}
        {@const cell = cells[row][i]}
        <div class="cell" class:before={cell === 'held' || cell === 'up'} class:after={cell === 'held' || cell === 'down'} role="gridcell">
          <button
            class="act"
            class:active={cell !== 'none'}
            class:held={cell === 'held'}
            disabled={empty || disabled}
            title="{event.name}: {cell}"
            aria-label="Keycode {row + 1}, {event.name}: {cell}"
            onclick={() => onaction(row, editDksGrid(draft.actions[row], i))}
          >
            {cell === 'none' || cell === 'held' ? '' : cell === 'tap' ? 'Tap' : cell === 'down' ? 'Hold' : 'Release'}
          </button>
        </div>
      {/each}
    </div>
  {/each}
</div>
<p class="muted guide">
  Click an event to place a tap. Click another event to extend it into a hold, or click the starting event again to clear the action.
</p>

<style>
  .grid {
    display: flex;
    flex-direction: column;
    gap: 4px;
  }
  .line {
    display: grid;
    grid-template-columns: minmax(100px, 1.3fr) repeat(4, minmax(0, 1fr));
    align-items: center;
  }
  .head {
    font-size: 12px;
    padding-bottom: 4px;
    border-bottom: 1px solid var(--border);
  }
  .event {
    text-align: center;
    line-height: 1.35;
    display: flex;
    flex-direction: column;
    align-items: center;
  }
  .arrow {
    color: var(--travel-0);
    font-weight: 700;
  }
  .arrow.deep {
    color: var(--travel-3);
  }
  .kc {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 3px;
    font: inherit;
    font-size: 13px;
    height: 34px;
    width: calc(100% - 10px);
    padding: 0 8px;
    text-align: left;
    border: 1px solid var(--border);
    border-radius: var(--radius-sm);
    background: var(--cap);
    color: var(--fg);
    cursor: pointer;
  }
  .kc span {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .kc.empty {
    border-style: dashed;
    color: var(--fg-muted);
  }
  .kc:hover,
  .kc.active {
    border-color: var(--accent);
  }
  .cell {
    position: relative;
    display: grid;
    place-items: center;
    height: 34px;
  }
  .cell::before,
  .cell::after {
    content: '';
    position: absolute;
    width: 50%;
    height: 10px;
    top: calc(50% - 5px);
    background: color-mix(in srgb, var(--accent) 55%, transparent);
    opacity: 0;
    pointer-events: none;
  }
  .cell::before {
    left: 0;
  }
  .cell::after {
    right: 0;
  }
  .cell.before::before,
  .cell.after::after {
    opacity: 1;
  }
  .act {
    position: relative;
    z-index: 1;
    width: min(84%, 70px);
    height: 28px;
    padding: 0;
    font: inherit;
    font-size: 12px;
    font-weight: 600;
    border-radius: 14px;
    border: 1px dashed var(--border);
    background: var(--bg-raised);
    color: var(--fg);
    cursor: pointer;
  }
  .act.active {
    background: var(--accent);
    color: var(--accent-fg);
    border: 1px solid var(--accent);
  }
  .act.held {
    height: 10px;
    width: 100%;
    border-radius: 0;
    background: transparent;
    border: 0;
  }
  .act:hover:not(:disabled) {
    outline: 1px solid var(--fg-muted);
  }
  .act:disabled {
    opacity: 0.4;
    cursor: default;
  }
  .guide {
    font-size: 12px;
    margin: 0;
  }
</style>
