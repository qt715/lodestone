<script lang="ts">
  import type { HSV } from '../../protocol/rgb';
  import { hsvCss } from './color';

  interface Props {
    label: string;
    color: HSV;
    oninput: (color: HSV) => void;
    includeValue?: boolean;
    minValue?: number;
  }
  let { label, color, oninput, includeValue = true, minValue = 0 }: Props = $props();
</script>

<fieldset>
  <legend>{label}</legend>
  <span class="swatch" style:background={hsvCss(color)} aria-hidden="true"></span>
  <div class="axes">
    <label>
      <span>Hue</span><input
        type="range"
        min="0"
        max="255"
        value={color[0]}
        aria-label={`${label} hue`}
        aria-valuetext={`${Math.round((color[0] * 360) / 255)} degrees`}
        oninput={(e) => oninput([e.currentTarget.valueAsNumber, color[1], color[2]])}
      />
      <output>{Math.round((color[0] * 360) / 255)}°</output>
    </label>
    <label>
      <span>Saturation</span><input
        type="range"
        min="0"
        max="255"
        value={color[1]}
        aria-label={`${label} saturation`}
        aria-valuetext={`${Math.round((color[1] * 100) / 255)} percent`}
        oninput={(e) => oninput([color[0], e.currentTarget.valueAsNumber, color[2]])}
      />
      <output>{Math.round((color[1] * 100) / 255)}%</output>
    </label>
    {#if includeValue}
      <label>
        <span>Value</span><input
          type="range"
          min={minValue}
          max="255"
          value={color[2]}
          aria-label={`${label} value`}
          aria-valuetext={`${Math.round((color[2] * 100) / 255)} percent`}
          oninput={(e) => oninput([color[0], color[1], e.currentTarget.valueAsNumber])}
        />
        <output>{Math.round((color[2] * 100) / 255)}%</output>
      </label>
    {/if}
  </div>
</fieldset>

<style>
  fieldset {
    display: flex;
    align-items: stretch;
    gap: 12px;
    margin: 0;
    padding: 0;
    border: 0;
    min-width: 0;
  }
  legend {
    padding: 0;
    margin-bottom: 5px;
    color: var(--fg-muted);
    font-size: 12px;
  }
  .swatch {
    width: 32px;
    min-height: 42px;
    border: 1px solid color-mix(in srgb, var(--fg) 18%, transparent);
    border-radius: var(--radius-sm);
  }
  .axes {
    flex: 1;
    display: grid;
    gap: 5px;
    min-width: 0;
  }
  label {
    display: grid;
    grid-template-columns: 64px minmax(40px, 1fr) 36px;
    gap: 6px;
    align-items: center;
    color: var(--fg-muted);
    font-size: 11px;
  }
  input {
    margin: 0;
    width: 100%;
  }
  output {
    text-align: right;
    color: var(--fg);
    font-variant-numeric: tabular-nums;
  }
</style>
