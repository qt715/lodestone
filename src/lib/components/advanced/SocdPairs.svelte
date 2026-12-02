<script lang="ts">
  import { SocdType, type MatrixPos, type Profile } from '../../protocol/analog';
  import { keyboard } from '../../state/keyboard.svelte';
  import { profiles } from '../../state/profiles.svelte';
  import { toasts } from '../../state/toast.svelte';
  import { SOCD_TYPES, freeSocdSlot, socdPairs, type SocdPair } from './model';

  interface Props {
    profileIndex: number;
    profile: Profile;
    /** Keys picked so far while adding a pair; null when not picking. The panel feeds keyboard clicks in. */
    picking: MatrixPos[] | null;
    /** Slot whose keys the keyboard view highlights. */
    highlight: number | null;
    keyName: (pos: MatrixPos) => string;
  }

  let { profileIndex, profile, picking = $bindable(), highlight = $bindable(), keyName }: Props = $props();

  const pairs = $derived(socdPairs(profile));
  const free = $derived(freeSocdSlot(profile));
  const same = (a: MatrixPos, b: MatrixPos) => a.row === b.row && a.col === b.col;

  async function save(slot: number, key1: MatrixPos, key2: MatrixPos, type: SocdType, what: string): Promise<boolean> {
    const analog = keyboard.analog;
    if (!analog) return false;
    return profiles.change(profileIndex, what, () => analog.setSocd(profileIndex, slot, key1, key2, type));
  }

  /** Called by the panel when a key is clicked while picking. */
  export async function pick(pos: MatrixPos): Promise<void> {
    if (!picking) return;
    if (picking.length === 0) {
      picking = [pos];
      return;
    }
    const first = picking[0];
    if (same(first, pos)) return;
    if (pairs.some((p) => (same(p.key1, first) && same(p.key2, pos)) || (same(p.key1, pos) && same(p.key2, first)))) {
      toasts.push(`${keyName(first)} and ${keyName(pos)} are already a pair`, 'error');
      picking = null;
      return;
    }
    picking = null;
    if (free === null) return;
    // Last keystroke is what "snap tap" means everywhere else, so new pairs start with it.
    await save(free, first, pos, SocdType.LastKeystroke, 'Adding SOCD pair');
  }

  function start() {
    if (free === null) {
      toasts.push(`All ${profile.socd.length} SOCD slots of this profile are in use`, 'error');
      return;
    }
    picking = [];
  }

  const help = (type: SocdType) => SOCD_TYPES.find((t) => t.type === type)?.help ?? `Unknown resolution ${type}`;
  const swap = (p: SocdPair) => save(p.slot, p.key2, p.key1, p.type, 'Swapping SOCD keys');
</script>

<section class="card">
  <header class="head">
    <div>
      <h2>Snap tap (SOCD)</h2>
      <p class="muted sub">Decides what registers while both keys of a pair are held.</p>
    </div>
    {#if picking}
      <button class="btn" onclick={() => (picking = null)}>Cancel</button>
    {:else}
      <button class="btn primary" onclick={start} disabled={free === null}>Add pair</button>
    {/if}
  </header>

  {#if picking}
    <p class="picking" role="status">
      {#if picking.length === 0}
        Click the <strong>first key</strong> on the keyboard.
      {:else}
        <span class="mono">{keyName(picking[0])}</span> picked. Click the <strong>second key</strong>.
      {/if}
    </p>
  {/if}

  {#if pairs.length === 0 && !picking}
    <p class="empty muted">No pairs yet. Pair opposite movement keys like A and D so that pressing one cancels the other.</p>
  {/if}

  <ul class="pairs">
    {#each pairs as p (p.slot)}
      <li class:hl={highlight === p.slot} onpointerenter={() => (highlight = p.slot)} onpointerleave={() => (highlight = null)}>
        <div class="keys">
          <span class="cap mono" title="Key 1">{keyName(p.key1)}</span>
          <button class="swap" title="Swap key 1 and key 2" aria-label="Swap key 1 and key 2" onclick={() => swap(p)}>⇄</button>
          <span class="cap mono" title="Key 2">{keyName(p.key2)}</span>
          <button
            class="remove"
            aria-label="Remove pair"
            title="Remove pair"
            onclick={() => save(p.slot, p.key1, p.key2, SocdType.None, 'Removing SOCD pair')}
          >
            ×
          </button>
        </div>
        <select
          aria-label="Resolution"
          value={p.type}
          onfocus={() => (highlight = p.slot)}
          onblur={() => (highlight = null)}
          onchange={(e) => save(p.slot, p.key1, p.key2, Number(e.currentTarget.value), 'Changing SOCD resolution')}
        >
          {#each SOCD_TYPES as t (t.type)}
            <option value={t.type}>{t.label}</option>
          {/each}
        </select>
        <p class="muted help">{help(p.type)}</p>
      </li>
    {/each}
  </ul>
  {#if pairs.length}<p class="muted count">{pairs.length} of {profile.socd.length} slots used</p>{/if}
</section>

<style>
  .head {
    display: flex;
    justify-content: space-between;
    align-items: flex-start;
    gap: 12px;
  }
  .head .btn {
    flex: none;
    white-space: nowrap;
  }
  h2 {
    margin: 0;
  }
  .sub {
    margin: 2px 0 0;
    font-size: 12px;
  }
  .picking {
    margin: 0;
    padding: 8px 12px;
    border-left: 3px solid var(--accent);
    background: color-mix(in srgb, var(--accent) 8%, transparent);
    border-radius: 0 var(--radius-sm) var(--radius-sm) 0;
    font-size: 13px;
  }
  .empty {
    margin: 0;
    font-size: 13px;
  }
  .pairs {
    list-style: none;
    margin: 0;
    padding: 0;
    display: flex;
    flex-direction: column;
    gap: 8px;
  }
  .pairs li {
    display: flex;
    flex-direction: column;
    gap: 6px;
    padding: 10px;
    border: 1px solid var(--border);
    border-radius: var(--radius-sm);
    background: var(--bg-raised);
  }
  .pairs li.hl {
    border-color: var(--travel-2);
  }
  .keys {
    display: flex;
    align-items: center;
    gap: 6px;
  }
  .cap {
    min-width: 40px;
    padding: 3px 8px;
    text-align: center;
    border: 1px solid var(--cap-edge);
    border-radius: var(--cap-radius);
    background: var(--cap-sheen), var(--cap);
    box-shadow: var(--cap-shadow);
    color: var(--cap-fg);
    font-size: 12px;
  }
  .swap,
  .remove {
    border: 0;
    background: transparent;
    color: var(--fg-muted);
    border-radius: 4px;
    cursor: pointer;
    font-size: 15px;
    padding: 2px 6px;
  }
  .swap:hover,
  .remove:hover {
    background: var(--surface-hover);
    color: var(--fg);
  }
  .remove {
    margin-left: auto;
  }
  .remove:hover {
    color: var(--danger);
  }
  .help {
    margin: 0;
    font-size: 12px;
  }
  .count {
    margin: 0;
    font-size: 12px;
  }
</style>
