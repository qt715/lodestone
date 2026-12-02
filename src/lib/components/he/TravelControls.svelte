<script lang="ts">
  import { BasicMode } from '../../protocol/analog';
  import TravelDiagram from './TravelDiagram.svelte';
  import UnitSlider from './UnitSlider.svelte';
  import { MAX_ACTUATION, MAX_SENSITIVITY_UI, MIN_ACTUATION, MIN_SENSITIVITY, MODE_LABEL, isRapid, type TravelField } from './travel';

  interface Props {
    modes: BasicMode[];
    /** Effective values; undefined = differs across the selection. */
    mode: BasicMode | undefined;
    actuation: number | undefined;
    rtPress: number | undefined;
    rtRelease: number | undefined;
    linked: boolean;
    inherits?: Record<TravelField, boolean>;
    onmode: (mode: BasicMode) => Promise<unknown>;
    onactuation: (v: number) => Promise<unknown>;
    onpress: (v: number) => Promise<unknown>;
    onrelease: (v: number) => Promise<unknown>;
    /** Linking sends release = press; unlinking only reveals the release slider. */
    onlink: () => Promise<unknown>;
  }

  let { modes, mode, actuation, rtPress, rtRelease, linked, inherits, onmode, onactuation, onpress, onrelease, onlink }: Props = $props();

  let actDraft = $state<number | null>(null);
  let pressDraft = $state<number | null>(null);
  let releaseDraft = $state<number | null>(null);
  let pendingMode = $state<BasicMode | null>(null);
  // Unlinking is a view state until a release value is actually sent.
  let unlinked = $state(false);
  const showLinked = $derived(linked && !unlinked);
  const shownMode = $derived(pendingMode ?? mode);
  const showRt = $derived(shownMode === undefined || isRapid(shownMode));

  async function pick(m: BasicMode) {
    if (m === mode) return;
    pendingMode = m;
    await onmode(m);
    pendingMode = null;
  }

  async function toggleLink() {
    if (showLinked) {
      unlinked = true;
      return;
    }
    unlinked = false;
    await onlink();
  }

  async function release(v: number) {
    await onrelease(v);
    unlinked = false;
  }

  const MODE_HELP: Partial<Record<BasicMode, string>> = {
    [BasicMode.Regular]: 'Fixed actuation point; the key releases 0.3 mm above it.',
    [BasicMode.Rapid]:
      'Releases as soon as the key moves up, presses again as soon as it moves down. Ends once the key rises above the actuation point.',
    [BasicMode.RapidContinuous]:
      'Like Rapid Trigger, but it stays active until the key returns fully to the top instead of ending above the actuation point.',
  };
</script>

<div class="controls">
  <div class="mode">
    <div class="seg" role="group" aria-label="Trigger mode">
      {#each modes as m (m)}
        <button type="button" aria-pressed={shownMode === m} onclick={() => pick(m)}>{MODE_LABEL[m]}</button>
      {/each}
    </div>
    {#if inherits?.mode && pendingMode === null}<span class="tag">global</span>{/if}
    {#if shownMode === undefined}<span class="tag">mixed</span>{/if}
  </div>
  {#if shownMode !== undefined && MODE_HELP[shownMode]}
    <p class="help">{MODE_HELP[shownMode]}</p>
  {/if}

  <TravelDiagram
    mode={shownMode}
    actuation={actDraft ?? actuation}
    rtPress={pressDraft ?? rtPress}
    rtRelease={showLinked ? (pressDraft ?? rtPress) : (releaseDraft ?? rtRelease)}
  />

  <div class="sliders">
    <UnitSlider
      label="Actuation point"
      value={actuation}
      min={MIN_ACTUATION}
      max={MAX_ACTUATION}
      inherited={inherits?.actuation}
      bind:draft={actDraft}
      onsettle={onactuation}
    />
    {#if showRt}
      <UnitSlider
        label={showLinked ? 'RT sensitivity' : 'RT press sensitivity'}
        value={rtPress}
        min={MIN_SENSITIVITY}
        max={MAX_SENSITIVITY_UI}
        inherited={inherits?.rtPress}
        bind:draft={pressDraft}
        onsettle={onpress}
      />
      {#if !showLinked}
        <UnitSlider
          label="RT release sensitivity"
          value={rtRelease}
          min={MIN_SENSITIVITY}
          max={MAX_SENSITIVITY_UI}
          inherited={inherits?.rtRelease}
          bind:draft={releaseDraft}
          onsettle={release}
        />
      {/if}
      <label class="link">
        <input type="checkbox" checked={showLinked} onchange={toggleLink} />
        Release uses the press sensitivity
      </label>
    {/if}
  </div>
</div>

<style>
  .controls {
    display: flex;
    flex-direction: column;
    gap: 12px;
  }
  .mode {
    display: flex;
    align-items: center;
    gap: 8px;
  }
  .tag {
    font-size: 10px;
    text-transform: uppercase;
    letter-spacing: 0.06em;
    padding: 0 5px;
    border-radius: 3px;
    border: 1px solid var(--border);
    color: var(--fg-muted);
  }
  .help {
    margin: -4px 0 0;
    font-size: 12px;
    color: var(--fg-muted);
    min-height: 2.9em;
  }
  .sliders {
    display: flex;
    flex-direction: column;
    gap: 14px;
  }
  .link {
    display: flex;
    align-items: center;
    gap: 8px;
    font-size: 12px;
    color: var(--fg-muted);
    cursor: pointer;
  }
  .link input {
    accent-color: var(--accent);
  }
</style>
