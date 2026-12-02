<script lang="ts">
  import { clampUnits, mm } from './travel';

  interface Props {
    label: string;
    /** Current value in 0.1 mm; undefined when the selection disagrees. */
    value: number | undefined;
    min: number;
    max: number;
    /** Value comes from the global setting rather than the key itself. */
    inherited?: boolean;
    disabled?: boolean;
    /** Value being dragged, for live previews; null when idle. */
    draft?: number | null;
    /** Called once per settled change (pointer released, typing paused). */
    onsettle: (value: number) => Promise<unknown>;
  }

  let { label, value, min, max, inherited = false, disabled = false, draft = $bindable(null), onsettle }: Props = $props();

  const SETTLE_MS = 350;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const shown = $derived(draft ?? value);
  const id = $props.id();

  function input(v: number) {
    draft = clampUnits(v, min, max);
    clearTimeout(timer);
    timer = setTimeout(settle, SETTLE_MS);
  }

  async function settle() {
    clearTimeout(timer);
    timer = undefined;
    const v = draft;
    if (v === null) return;
    if (v !== value) await onsettle(v);
    // Keep showing the dragged value until the re-read profile arrives, unless another drag started.
    if (draft === v && timer === undefined) draft = null;
  }

  $effect(() => () => clearTimeout(timer));
</script>

<div class="slider" class:inherited class:mixed={shown === undefined}>
  <div class="head">
    <label for="{id}-range">{label}</label>
    {#if shown === undefined}
      <span class="tag">mixed</span>
    {:else if inherited && draft === null}
      <span class="tag">global</span>
    {/if}
    <span class="num">
      <input
        type="number"
        aria-label="{label} in millimetres"
        step="0.1"
        min={min / 10}
        max={max / 10}
        value={shown === undefined ? '' : mm(shown)}
        placeholder="–"
        {disabled}
        onchange={(e) => {
          const v = e.currentTarget.valueAsNumber;
          if (!Number.isNaN(v)) {
            draft = clampUnits(v * 10, min, max);
            void settle();
          }
        }}
      />
      <span class="unit">mm</span>
    </span>
  </div>
  <input
    id="{id}-range"
    type="range"
    {min}
    {max}
    step="1"
    value={shown ?? min}
    {disabled}
    oninput={(e) => input(e.currentTarget.valueAsNumber)}
    onchange={() => void settle()}
  />
  <div class="scale" aria-hidden="true"><span>{mm(min)}</span><span>{mm(max)}</span></div>
</div>

<style>
  .slider {
    display: flex;
    flex-direction: column;
    gap: 4px;
  }
  .head {
    display: flex;
    align-items: center;
    gap: 8px;
  }
  label {
    font-size: 12px;
    color: var(--fg-muted);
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
  .num {
    margin-left: auto;
    display: inline-flex;
    align-items: baseline;
    gap: 3px;
  }
  .num input {
    width: 58px;
    padding: 3px 6px;
    text-align: right;
    font-family: 'JetBrains Mono', ui-monospace, monospace;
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
  input[type='range'] {
    width: 100%;
    margin: 2px 0 0;
  }
  .mixed input[type='range'] {
    opacity: 0.45;
  }
  .scale {
    display: flex;
    justify-content: space-between;
    font-size: 10px;
    color: var(--fg-muted);
    font-variant-numeric: tabular-nums;
  }
</style>
