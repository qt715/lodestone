<script lang="ts">
  import { onDestroy } from 'svelte';
  import { appearance, travelUnitSuffix } from '../../state/appearance.svelte';
  import { formatDepth, fromDisplay, toDisplay } from './travel';

  interface Props {
    label: string;
    min: number;
    max: number;
    value: number | undefined;
    unitMm: number;
    fullTravel: number;
    disabled?: boolean;
    onsettle: (value: number) => Promise<void>;
  }
  let { label, min, max, value, unitMm, fullTravel, disabled = false, onsettle }: Props = $props();
  const id = $props.id();
  let draft = $state<number | undefined>();
  let pending: ((value: number) => Promise<void>) | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let dragging = false;
  const unit = $derived(appearance.travelUnit);
  const shown = $derived(draft ?? value);
  const position = $derived(shown ?? Math.round((min + max) / 2));
  const text = (count: number) => formatDepth(count, unitMm, fullTravel, unit);

  function input(next: number) {
    draft = next;
    pending ??= onsettle;
    clearTimeout(timer);
    if (!dragging) timer = setTimeout(flush, 350);
  }

  function flush() {
    clearTimeout(timer);
    const apply = pending;
    const next = draft;
    pending = undefined;
    if (!apply || next === undefined) return;
    void apply(next).finally(() => {
      if (!pending && draft === next) draft = undefined;
    });
  }

  function endDrag() {
    if (!dragging) return;
    dragging = false;
    flush();
  }

  onDestroy(flush);
</script>

<svelte:window onpointerup={endDrag} onpointercancel={endDrag} />
<div class="field">
  <label class="head" for="{id}-range">
    <span>{label}</span>
    {#if shown === undefined}<span class="chip">mixed</span>{/if}
  </label>
  <div class="entry">
    <input
      type="range"
      id="{id}-range"
      {min}
      {max}
      step="1"
      value={position}
      aria-valuetext={shown === undefined ? 'Mixed' : `${text(shown)} ${travelUnitSuffix(unit)}`}
      {disabled}
      onpointerdown={() => {
        dragging = true;
        clearTimeout(timer);
      }}
      oninput={(e) => input(e.currentTarget.valueAsNumber)}
      onblur={flush}
    />
    <label class="number">
      <input
        type="number"
        aria-label="{label} in {unit === 'mm' ? 'millimetres' : 'percent of full travel'}"
        min={toDisplay(min, unitMm, fullTravel, unit)}
        max={toDisplay(max, unitMm, fullTravel, unit)}
        step={unit === 'mm' ? unitMm : 'any'}
        placeholder="–"
        value={shown === undefined ? '' : text(shown)}
        {disabled}
        onchange={(e) => {
          const count = fromDisplay(e.currentTarget.valueAsNumber, unitMm, fullTravel, unit, min, max);
          if (count === undefined) {
            e.currentTarget.value = shown === undefined ? '' : text(shown);
            return;
          }
          input(count);
          flush();
        }}
      />
      <span class="muted">{travelUnitSuffix(unit)}</span>
    </label>
  </div>
  <div class="limits mono muted"><span>{text(min)}</span><span>{text(max)} {travelUnitSuffix(unit)}</span></div>
</div>

<style>
  .field {
    display: grid;
    gap: 6px;
    min-width: 0;
  }
  .head {
    display: flex;
    align-items: center;
    gap: 8px;
    font-size: 13px;
    font-weight: 500;
  }
  .chip {
    font-size: 10px;
    text-transform: uppercase;
  }
  .entry {
    display: flex;
    align-items: center;
    gap: 12px;
  }
  .entry > input {
    flex: 1;
    min-width: 50px;
    width: 100%;
    accent-color: var(--accent);
  }
  .number {
    display: flex;
    gap: 4px;
    align-items: baseline;
    font-size: 11px;
  }
  .number input {
    max-width: 82px;
    min-width: 0;
    text-align: right;
    padding: 4px 6px;
    font-family: var(--font-mono);
    font-size: 13px;
  }
  .limits {
    display: flex;
    justify-content: space-between;
    font-size: 10px;
  }
</style>
