<script lang="ts" module>
  export interface TrackHandle {
    id: string;
    /** Accessible name. */
    label: string;
    /** 0.1 mm; undefined when a multi-key selection disagrees (drawn as a dashed "mixed" handle). */
    value: number | undefined;
    min: number;
    max: number;
    /** full: a bar across the rail; left/right: half-width handles in two lanes (DKS press / release). */
    lane?: 'full' | 'left' | 'right';
    tone?: 'neutral' | 'shallow' | 'deep';
    /** Print the value inside the handle (lane handles, which have no numeric field of their own). */
    showValue?: boolean;
    disabled?: boolean;
  }

  export interface TrackMark {
    at: number;
    tone?: 'accent' | 'muted' | 'warning';
    dashed?: boolean;
    title?: string;
  }

  export interface TrackBand {
    from: number;
    to: number;
    tone: 'accent' | 'shallow' | 'deep' | 'hatch';
    title?: string;
  }

  export interface LiveReading {
    /** 0.1 mm */
    travel: number;
    pressed: boolean;
  }
</script>

<script lang="ts">
  import { FULL_TRAVEL } from '../../protocol/analog';
  import { appearance } from '../../state/appearance.svelte';
  import { formatTravelValue, rulerTicks, STEP, stepFor, toDisplayText, unitsToY, yToUnits } from './vertical';

  interface Props {
    /** Group name for the rail, e.g. "Actuation point". */
    label: string;
    handles: TrackHandle[];
    /** Full travel represented by the rail, in 0.1 mm units. */
    span?: number;
    /** Quantisation step, in 0.1 mm units. */
    step?: number;
    /** Rail height in px; every track on a page uses the same height so their depths line up. */
    height?: number;
    /** Rail width in px. */
    width?: number;
    /** Shade the rail from the top down to this depth (the travel before the handle). */
    fill?: number;
    marks?: TrackMark[];
    bands?: TrackBand[];
    /** Live position of the key, drawn as a marker. */
    live?: LiveReading | null;
    ruler?: 'labels' | 'ticks' | 'none';
    disabled?: boolean;
    /** Every change while dragging or stepping. */
    oninput: (id: string, units: number) => void;
    /** Once per gesture: pointer released, or arrow keys paused / focus left. */
    oncommit: (id: string) => void;
    /** Depth under the pointer while hovering (not dragging); null when it leaves. */
    onhover?: (units: number | null) => void;
  }

  let {
    label,
    handles,
    span = FULL_TRAVEL,
    step = STEP,
    height = 240,
    width = 36,
    fill,
    marks = [],
    bands = [],
    live = null,
    ruler = 'ticks',
    disabled = false,
    oninput,
    oncommit,
    onhover,
  }: Props = $props();

  const SETTLE_MS = 350;
  let rail = $state<HTMLDivElement>();
  const els: Record<string, HTMLElement> = {};
  let dragging = $state<string | null>(null);
  let hover = $state<number | null>(null);
  let pending: string | null = null;
  let timer: ReturnType<typeof setTimeout> | undefined;

  const y = (units: number) => unitsToY(units, height, span);
  const ticks = $derived(rulerTicks(appearance.travelUnit, span));
  const mid = (h: TrackHandle) => Number((Math.round((h.min + h.max) / 2 / step) * step).toFixed(4));
  const usable = (h: TrackHandle) => !disabled && !h.disabled;
  const fmt = (u: number) => formatTravelValue(u, appearance.travelUnit, span, step);

  function depthAt(clientY: number, min = 0, max = span): number {
    const r = rail!.getBoundingClientRect();
    return yToUnits(clientY - r.top, r.height, min, max, span, step);
  }

  function nearest(clientY: number): TrackHandle | undefined {
    const at = depthAt(clientY);
    let best: TrackHandle | undefined;
    for (const h of handles) {
      if (!usable(h)) continue;
      if (!best || Math.abs((h.value ?? at) - at) < Math.abs((best.value ?? at) - at)) best = h;
    }
    return best;
  }

  function flush() {
    clearTimeout(timer);
    timer = undefined;
    const id = pending;
    pending = null;
    if (id !== null) oncommit(id);
  }

  function down(e: PointerEvent) {
    if (disabled || e.button !== 0) return;
    const grabbed = (e.target as HTMLElement).closest<HTMLElement>('[data-handle]')?.dataset.handle;
    const h = handles.find((x) => x.id === grabbed && usable(x)) ?? nearest(e.clientY);
    if (!h) return;
    e.preventDefault();
    flush();
    rail!.setPointerCapture(e.pointerId);
    dragging = h.id;
    setHover(null);
    els[h.id]?.focus();
    oninput(h.id, depthAt(e.clientY, h.min, h.max));
  }

  function move(e: PointerEvent) {
    if (dragging !== null) {
      const h = handles.find((x) => x.id === dragging);
      if (h) oninput(h.id, depthAt(e.clientY, h.min, h.max));
    } else if (!disabled) setHover(depthAt(e.clientY));
  }

  function up() {
    if (dragging === null) return;
    const id = dragging;
    dragging = null;
    oncommit(id);
  }

  function setHover(units: number | null) {
    if (hover === units) return;
    hover = units;
    onhover?.(units);
  }

  function key(e: KeyboardEvent, h: TrackHandle) {
    if (!usable(h)) return;
    const next = stepFor(e.key, h.value ?? mid(h), h.min, h.max, step);
    if (next === undefined) return;
    e.preventDefault();
    if (pending !== null && pending !== h.id) flush();
    oninput(h.id, next);
    pending = h.id;
    clearTimeout(timer);
    timer = setTimeout(flush, SETTLE_MS);
  }

  // A change still settling when the editor goes away is dropped: its target (the selection) may already be different.
  $effect(() => () => clearTimeout(timer));
</script>

<div class="track" class:disabled style:--h="{height}px" style:--w="{width}px">
  {#if ruler !== 'none'}
    <div class="ruler" class:labels={ruler === 'labels'} aria-hidden="true">
      {#each ticks as t (t.units)}
        <span class="tick {t.kind}" style:top="{y(t.units)}px">
          {#if ruler === 'labels' && t.label !== undefined}<span class="tick-label">{t.label}</span>{/if}
        </span>
      {/each}
    </div>
  {/if}

  <div
    class="rail"
    class:dragging={dragging !== null}
    role="group"
    aria-label={label}
    bind:this={rail}
    onpointerdown={down}
    onpointermove={move}
    onpointerup={up}
    onpointercancel={up}
    onpointerleave={() => setHover(null)}
  >
    {#each bands as b, i (i)}
      <div class="band {b.tone}" style:top="{y(b.from)}px" style:height="{Math.max(0, y(b.to) - y(b.from))}px" title={b.title}></div>
    {/each}
    {#if fill !== undefined}<div class="fill" style:height="{y(fill)}px"></div>{/if}
    {#each marks as m, i (i)}
      <div class="mark {m.tone ?? 'muted'}" class:dashed={m.dashed} style:top="{y(m.at)}px" title={m.title}></div>
    {/each}
    {#if hover !== null}<div class="hover" style:top="{y(hover)}px"></div>{/if}
    {#if live}
      <div class="live" class:pressed={live.pressed} style:top="{y(live.travel)}px" aria-hidden="true">
        <span class="live-tip"></span>
      </div>
    {/if}
    {#each handles as h (h.id)}
      <div
        bind:this={els[h.id]}
        class="handle lane-{h.lane ?? 'full'} tone-{h.tone ?? 'neutral'}"
        class:mixed={h.value === undefined}
        class:active={dragging === h.id}
        data-handle={h.id}
        style:top="{y(h.value ?? mid(h))}px"
        role="slider"
        tabindex={usable(h) ? 0 : -1}
        aria-label={h.label}
        aria-orientation="vertical"
        aria-valuemin={h.min}
        aria-valuemax={h.max}
        aria-valuenow={h.value}
        aria-valuetext={h.value === undefined ? 'Mixed' : fmt(h.value)}
        aria-disabled={!usable(h)}
        title="{h.label}: {h.value === undefined ? 'mixed' : fmt(h.value)}"
        onkeydown={(e) => key(e, h)}
        onblur={flush}
      >
        {#if h.showValue && h.value !== undefined}
          <span class="value">{toDisplayText(h.value, appearance.travelUnit, span, step)}</span>
        {:else if (h.lane ?? 'full') === 'full'}
          <span class="grip" aria-hidden="true"></span>
        {/if}
      </div>
    {/each}
  </div>
</div>

<style>
  .track {
    display: flex;
    gap: 6px;
    height: var(--h);
  }
  .track.disabled {
    opacity: 0.5;
  }

  .ruler {
    position: relative;
    flex: none;
    width: 10px;
  }
  .ruler.labels {
    width: 30px;
  }
  .tick {
    position: absolute;
    right: 0;
    width: 3px;
    height: 1px;
    background: var(--border);
  }
  .tick.mid {
    width: 6px;
    background: color-mix(in srgb, var(--fg-muted) 55%, transparent);
  }
  .tick.major {
    width: 10px;
    background: var(--fg-muted);
  }
  .tick-label {
    position: absolute;
    right: 14px;
    top: -7px;
    font-family: var(--font-mono);
    font-size: 10px;
    line-height: 14px;
    color: var(--fg-muted);
    font-variant-numeric: tabular-nums;
  }

  .rail {
    position: relative;
    flex: none;
    width: var(--w);
    height: 100%;
    border-radius: var(--radius-sm);
    background: var(--bg-raised);
    cursor: ns-resize;
    touch-action: none;
    user-select: none;
  }
  /* Border as an overlay so the rail's content box is exactly the travel (no 1px offset). */
  .rail::after {
    content: '';
    position: absolute;
    inset: 0;
    border: 1px solid var(--border);
    border-radius: inherit;
    pointer-events: none;
  }
  .disabled .rail {
    cursor: default;
  }

  .fill,
  .band {
    position: absolute;
    left: 0;
    right: 0;
    pointer-events: none;
  }
  .fill {
    top: 0;
    border-radius: var(--radius-sm) var(--radius-sm) 0 0;
    background: color-mix(in srgb, var(--fg) 9%, transparent);
  }
  .band.accent {
    background: color-mix(in srgb, var(--accent) 10%, transparent);
  }
  .band.shallow {
    background: color-mix(in srgb, var(--travel-0) 16%, transparent);
  }
  .band.deep {
    background: color-mix(in srgb, var(--travel-3) 16%, transparent);
  }
  .band.hatch {
    background: repeating-linear-gradient(135deg, color-mix(in srgb, var(--fg-muted) 26%, transparent) 0 2px, transparent 2px 6px);
  }

  .mark,
  .hover {
    position: absolute;
    left: 0;
    right: 0;
    height: 0;
    pointer-events: none;
  }
  .mark {
    border-top: 1px solid var(--fg-muted);
  }
  .mark.dashed {
    border-top-style: dashed;
  }
  .mark.accent {
    border-top-color: var(--accent);
  }
  .mark.warning {
    border-top-color: var(--warning);
  }
  .hover {
    border-top: 1px dotted var(--fg-muted);
  }

  .live {
    position: absolute;
    left: -3px;
    right: -3px;
    height: 0;
    border-top: 2px solid var(--fg-muted);
    pointer-events: none;
  }
  .live.pressed {
    border-top-color: var(--success);
  }
  /* Arrow pointing at the rail from the right, like a needle on a gauge. */
  .live-tip {
    position: absolute;
    right: -8px;
    top: -6px;
    border: 5px solid transparent;
    border-right: 6px solid var(--fg-muted);
  }
  .live.pressed .live-tip {
    border-right-color: var(--success);
  }

  .handle {
    position: absolute;
    display: grid;
    place-items: center;
    transform: translateY(-50%);
    cursor: grab;
    outline: none;
    transition: box-shadow var(--duration) var(--ease);
  }
  .rail.dragging .handle.active {
    cursor: grabbing;
  }
  .handle:focus-visible {
    box-shadow: var(--focus-ring, 0 0 0 2px var(--accent));
  }
  .handle.lane-full {
    left: -5px;
    right: -5px;
    height: 12px;
    border-radius: 4px;
    background: var(--fg);
    box-shadow: 0 1px 3px color-mix(in srgb, var(--bg) 70%, transparent);
  }
  .handle.lane-full:focus-visible {
    box-shadow: var(--focus-ring, 0 0 0 2px var(--accent));
  }
  .grip {
    width: 14px;
    height: 4px;
    border-top: 1px solid var(--bg);
    border-bottom: 1px solid var(--bg);
    opacity: 0.6;
  }
  .handle.lane-left,
  .handle.lane-right {
    width: calc(50% - 5px);
    height: 20px;
    border-radius: 4px;
    background: var(--surface);
    border: 1px solid var(--fg-muted);
    color: var(--fg);
  }
  .handle.lane-left {
    left: 3px;
  }
  .handle.lane-right {
    right: 3px;
  }
  .handle.tone-shallow {
    border-color: var(--travel-0);
  }
  .handle.tone-deep {
    border-color: var(--travel-3);
  }
  .handle.lane-full.tone-shallow {
    background: var(--travel-0);
  }
  .handle.lane-full.tone-deep {
    background: var(--travel-3);
  }
  .handle.mixed {
    background: transparent;
    border: 1px dashed var(--fg-muted);
    box-shadow: none;
  }
  .handle.mixed .grip {
    display: none;
  }
  /* Lane handles can overlap when points sit 0.1 mm apart: the one being moved stays on top. */
  .handle:focus,
  .handle.active {
    z-index: 1;
  }
  .handle[aria-disabled='true'] {
    cursor: default;
  }
  .value {
    font-family: var(--font-mono);
    font-size: 11px;
    font-variant-numeric: tabular-nums;
    pointer-events: none;
  }
</style>
