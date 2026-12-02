<script lang="ts">
  import { profiles } from '../../state/profiles.svelte';
</script>

<!-- Picks which HE profile the panel edits; the keyboard keeps using its active one until "Make active". -->
<div class="switcher">
  <div class="seg" role="group" aria-label="Profile to edit">
    {#each profiles.list as p, i (i)}
      <button
        aria-pressed={profiles.editing === i}
        onclick={() => (profiles.editing = i)}
        title={i === profiles.active ? 'Active on the keyboard' : undefined}
      >
        {#if i === profiles.active}<span class="dot" aria-label="active"></span>{/if}
        {p.name || `Profile ${i + 1}`}
      </button>
    {/each}
  </div>
  {#if profiles.editing !== profiles.active}
    <button class="btn activate" onclick={() => profiles.activate(profiles.editing)}>Make active</button>
  {/if}
</div>

<style>
  .switcher {
    display: flex;
    align-items: center;
    gap: 8px;
  }
  .seg button {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    max-width: 180px;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .dot {
    width: 6px;
    height: 6px;
    border-radius: 50%;
    background: var(--success);
    flex: none;
  }
  .activate {
    padding: 5px 10px;
    font-size: 12px;
  }
</style>
