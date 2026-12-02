<script lang="ts">
  import { tick } from 'svelte';
  import { PROFILE_NAME_MAX_WRITE } from '../../protocol/analog';
  import { profiles } from '../../state/profiles.svelte';
  import { byteLength, clampName } from './travel';

  const nameOf = (i: number) => profiles.list[i]?.name || `Profile ${i + 1}`;

  let renaming = $state(false);
  let draft = $state('');
  let confirmReset = $state(false);
  let busy = $state(false);
  let nameInput = $state<HTMLInputElement>();

  async function startRename() {
    confirmReset = false;
    draft = profiles.list[profiles.editing]?.name ?? '';
    renaming = true;
    await tick();
    nameInput?.select();
  }

  async function commitRename() {
    if (!renaming) return;
    renaming = false;
    const name = clampName(draft.trim());
    if (name === (profiles.list[profiles.editing]?.name ?? '')) return;
    busy = true;
    await profiles.rename(profiles.editing, name);
    busy = false;
  }

  async function reset() {
    confirmReset = false;
    busy = true;
    await profiles.reset(profiles.editing);
    busy = false;
  }

  async function activate() {
    busy = true;
    await profiles.activate(profiles.editing);
    busy = false;
  }

  function select(i: number) {
    renaming = false;
    confirmReset = false;
    profiles.editing = i;
  }
</script>

<div class="bar">
  <div class="tabs" role="tablist" aria-label="HE profiles">
    {#each profiles.list as _, i (i)}
      <button
        type="button"
        role="tab"
        aria-selected={profiles.editing === i}
        class:active={profiles.active === i}
        onclick={() => select(i)}
      >
        <span class="num">{i + 1}</span>
        <span class="name">{nameOf(i)}</span>
        {#if profiles.active === i}<span class="live" title="Active on the keyboard"><span class="dot"></span>active</span>{/if}
      </button>
    {/each}
  </div>

  <div class="actions">
    {#if renaming}
      <input
        bind:this={nameInput}
        type="text"
        aria-label="Profile name"
        placeholder="Profile {profiles.editing + 1}"
        value={draft}
        oninput={(e) => {
          draft = clampName(e.currentTarget.value);
          e.currentTarget.value = draft;
        }}
        onkeydown={(e) => {
          if (e.key === 'Enter') void commitRename();
          if (e.key === 'Escape') renaming = false;
        }}
        onblur={commitRename}
      />
      <span class="bytes mono" class:full={byteLength(draft) >= PROFILE_NAME_MAX_WRITE}>{byteLength(draft)}/{PROFILE_NAME_MAX_WRITE}</span>
    {:else if confirmReset}
      <span class="confirm">
        Reset “{nameOf(profiles.editing)}” to factory defaults? Actuation, rapid trigger, DKS and SOCD settings in it are lost.
      </span>
      <button type="button" class="btn danger" disabled={busy} onclick={reset}>Reset profile</button>
      <button type="button" class="btn" onclick={() => (confirmReset = false)}>Keep</button>
    {:else}
      {#if profiles.editing !== profiles.active}
        <button type="button" class="btn primary" disabled={busy} onclick={activate}>Use on keyboard</button>
      {/if}
      <button type="button" class="btn" disabled={busy} onclick={startRename}>Rename</button>
      <button type="button" class="btn danger" disabled={busy} onclick={() => (confirmReset = true)}>Reset…</button>
    {/if}
  </div>
</div>

<style>
  .bar {
    display: flex;
    align-items: center;
    gap: 16px;
    flex-wrap: wrap;
  }
  .tabs {
    display: inline-flex;
    padding: 3px;
    gap: 2px;
    background: var(--bg-raised);
    border: 1px solid var(--border);
    border-radius: var(--radius-sm);
  }
  .tabs button {
    font: inherit;
    display: inline-flex;
    align-items: center;
    gap: 8px;
    min-width: 150px;
    padding: 6px 12px 6px 8px;
    border: 0;
    border-radius: 4px;
    background: transparent;
    color: var(--fg-muted);
    cursor: pointer;
    text-align: left;
  }
  .tabs button:hover {
    color: var(--fg);
  }
  .tabs button[aria-selected='true'] {
    background: var(--surface-hover);
    color: var(--fg);
  }
  .num {
    display: inline-grid;
    place-items: center;
    width: 20px;
    height: 20px;
    border-radius: 4px;
    background: var(--bg);
    font-size: 11px;
    font-weight: 600;
    font-variant-numeric: tabular-nums;
  }
  .active .num {
    background: color-mix(in srgb, var(--success) 22%, var(--bg));
    color: var(--success);
  }
  .name {
    max-width: 180px;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .live {
    margin-left: auto;
    display: inline-flex;
    align-items: center;
    gap: 5px;
    font-size: 11px;
    color: var(--success);
  }
  .dot {
    width: 6px;
    height: 6px;
    border-radius: 50%;
    background: var(--success);
  }
  .actions {
    display: flex;
    align-items: center;
    gap: 8px;
    flex-wrap: wrap;
  }
  .actions input {
    width: 240px;
  }
  .bytes {
    color: var(--fg-muted);
    font-size: 11px;
  }
  .bytes.full {
    color: var(--warning);
  }
  .confirm {
    max-width: 420px;
    font-size: 12px;
    color: var(--fg);
  }
</style>
