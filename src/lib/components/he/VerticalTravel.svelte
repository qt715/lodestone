<script lang="ts">
  import { FULL_TRAVEL } from '../../protocol/analog';
  import { appearance, travelUnitSuffix } from '../../state/appearance.svelte';
  import TravelTrack, { type LiveReading, type TrackBand, type TrackMark } from './TravelTrack.svelte';
  import { displayStep, fromDisplay, STEP, toDisplayText } from './vertical';

  interface Props {
    label: string;
    /** Current value in 0.1 mm; undefined when the selection disagrees. */
    value: number | undefined;
    min: number;
    max: number;
    /** Full travel represented by the track, in 0.1 mm units. */
    span?: number;
    /** Quantisation step, in 0.1 mm units. */
    step?: number;
    /** Value comes from the global setting rather than the key itself. */
    inherited?: boolean;
    disabled?: boolean;
    /** Value being dragged or stepped, for live previews; null when idle. */
    draft?: number | null;
    tone?: 'neutral' | 'shallow' | 'deep';
    ruler?: 'labels' | 'ticks' | 'none';
    height?: number;
    marks?: TrackMark[];
    bands?: TrackBand[];
    live?: LiveReading | null;
    /** Called once per settled change (pointer released, keys paused, number entered). */
    onsettle: (value: number) => Promise<unknown>;
    onhover?: (units: number | null) => void;
  }

  let {
    label,
    value,
    min,
    max,
    span = FULL_TRAVEL,
    step = STEP,
    inherited = false,
    disabled = false,
    draft = $bindable(null),
    tone = 'neutral',
    ruler = 'ticks',
    height,
    marks,
    bands,
    live,
    onsettle,
    onhover,
  }: Props = $props();

  const id = $props.id();
  const shown = $derived(draft ?? value);
  const unit = $derived(appearance.travelUnit);

  async function settle() {
    const v = draft;
    if (v === null) return;
    if (v !== value) await onsettle(v);
    // Keep showing the new value until the re-read profile arrives, unless another change started meanwhile.
    if (draft === v) draft = null;
  }
</script>

<div class="vt" class:inherited class:mixed={shown === undefined}>
  <div class="head">
    <span class="label" id="{id}-label">{label}</span>
    {#if shown === undefined}
      <span class="tag">mixed</span>
    {:else if inherited && draft === null}
      <span class="tag">global</span>
    {/if}
  </div>
  <TravelTrack
    {label}
    {span}
    {step}
    {height}
    {ruler}
    {marks}
    {bands}
    {live}
    {disabled}
    fill={shown}
    handles={[{ id: 'v', label, value: shown, min, max, tone }]}
    oninput={(_, u) => (draft = u)}
    oncommit={() => void settle()}
    {onhover}
  />
  <label class="num">
    <input
      type="number"
      aria-label="{label} in {unit === 'mm' ? 'millimetres' : 'percent of full travel'}"
      step={displayStep(unit, span, step)}
      min={toDisplayText(min, unit, span, step)}
      max={toDisplayText(max, unit, span, step)}
      value={shown === undefined ? '' : toDisplayText(shown, unit, span, step)}
      placeholder="–"
      {disabled}
      onchange={(e) => {
        const v = fromDisplay(e.currentTarget.valueAsNumber, unit, min, max, span, step);
        if (v === undefined) {
          e.currentTarget.value = shown === undefined ? '' : toDisplayText(shown, unit, span, step);
          return;
        }
        draft = v;
        void settle();
      }}
    />
    <span class="unit">{travelUnitSuffix(unit)}</span>
  </label>
</div>

<style>
  .vt {
    display: flex;
    flex-direction: column;
    align-items: flex-start;
    gap: 10px;
  }
  .head {
    display: flex;
    flex-direction: column;
    gap: 2px;
    height: 34px;
  }
  .label {
    font-size: 12px;
    font-weight: 500;
    color: var(--fg);
    white-space: nowrap;
  }
  .tag {
    align-self: flex-start;
    font-size: 10px;
    text-transform: uppercase;
    letter-spacing: 0.06em;
    padding: 0 5px;
    border-radius: 3px;
    border: 1px solid var(--border);
    color: var(--fg-muted);
  }
  .num {
    display: inline-flex;
    align-items: baseline;
    gap: 4px;
  }
  .num input {
    width: 68px;
    padding: 4px 6px;
    text-align: right;
    font-family: var(--font-mono);
    font-size: 13px;
    font-variant-numeric: tabular-nums;
  }
  .inherited .num input {
    color: var(--fg-muted);
  }
  .unit {
    font-size: 11px;
    color: var(--fg-muted);
  }
</style>
