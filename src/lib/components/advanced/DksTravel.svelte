<script lang="ts">
  import { FULL_TRAVEL, type DksConfig } from '../../protocol/analog';
  import { normalizeDksTravel, type DksEvent } from './model';

  type Travel = Pick<DksConfig, DksEvent>;

  interface Props {
    value: Travel;
    /** Called once per gesture (pointer up, or after arrow keys settle) with ordered points; resolves once applied or failed. */
    oncommit: (next: Travel) => Promise<unknown>;
    disabled?: boolean;
  }

  let { value, oncommit, disabled = false }: Props = $props();

  const POINTS: { ev: DksEvent; label: string; lane: 'press' | 'release'; deep: boolean }[] = [
    { ev: 'shallowAct', label: 'Shallow press', lane: 'press', deep: false },
    { ev: 'deepAct', label: 'Deep press', lane: 'press', deep: true },
    { ev: 'deepDeact', label: 'Deep release', lane: 'release', deep: true },
    { ev: 'shallowDeact', label: 'Shallow release', lane: 'release', deep: false },
  ];

  /** Local copy while dragging or stepping; null shows `value`. */
  let live = $state<Travel | null>(null);
  const shown = $derived(live ?? value);
  let track = $state<HTMLDivElement>();
  let dragging: DksEvent | null = null;
  let settle: ReturnType<typeof setTimeout> | undefined;

  const pct = (units: number) => `${(units / FULL_TRAVEL) * 100}%`;

  function unitsAt(clientX: number): number {
    const r = track!.getBoundingClientRect();
    return ((clientX - r.left) / r.width) * FULL_TRAVEL;
  }

  function set(ev: DksEvent, units: number) {
    live = normalizeDksTravel({ ...shown, [ev]: units }, ev);
  }

  async function commit() {
    clearTimeout(settle);
    const next = live;
    // Keep showing the new points until the re-read profile has them (or the change failed).
    if (next && POINTS.some(({ ev }) => next[ev] !== value[ev])) await oncommit(next);
    if (live === next && !dragging) live = null;
  }

  function down(e: PointerEvent, ev: DksEvent) {
    if (disabled || e.button !== 0) return;
    e.preventDefault();
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    (e.currentTarget as HTMLElement).focus();
    dragging = ev;
  }

  function move(e: PointerEvent) {
    if (dragging) set(dragging, unitsAt(e.clientX));
  }

  function up() {
    if (!dragging) return;
    dragging = null;
    commit();
  }

  function key(e: KeyboardEvent, ev: DksEvent) {
    const step = e.shiftKey ? 5 : 1;
    const delta = { ArrowRight: step, ArrowUp: step, ArrowLeft: -step, ArrowDown: -step }[e.key];
    const to = e.key === 'Home' ? 0 : e.key === 'End' ? FULL_TRAVEL : delta !== undefined ? shown[ev] + delta : undefined;
    if (to === undefined || disabled) return;
    e.preventDefault();
    set(ev, to);
    clearTimeout(settle);
    settle = setTimeout(commit, 450);
  }
</script>

<div class="travel" class:disabled>
  <div class="lane-label press">Press ↓</div>
  <div class="ruler" bind:this={track}>
    <div class="band shallow" style:left={pct(shown.shallowAct)} style:width={pct(shown.deepAct - shown.shallowAct)}></div>
    <div class="band deep" style:left={pct(shown.deepAct)} style:right="0"></div>
    {#each Array.from({ length: FULL_TRAVEL / 5 + 1 }, (_, i) => i * 5) as t (t)}
      <span class="tick" class:major={t % 10 === 0} style:left={pct(t)}>
        <!-- Only the ends are labelled: the handles carry exact values and inner labels would sit under them. -->
        {#if t === 0 || t === FULL_TRAVEL}<span class="tick-label" class:end={t > 0}>{t / 10}</span>{/if}
      </span>
    {/each}
    {#each POINTS as p (p.ev)}
      <button
        type="button"
        class="handle {p.lane}"
        class:deep={p.deep}
        style:left={pct(shown[p.ev])}
        role="slider"
        aria-label={p.label}
        aria-valuemin={1}
        aria-valuemax={FULL_TRAVEL}
        aria-valuenow={shown[p.ev]}
        aria-valuetext="{(shown[p.ev] / 10).toFixed(1)} mm"
        title="{p.label}: {(shown[p.ev] / 10).toFixed(1)} mm"
        {disabled}
        onpointerdown={(e) => down(e, p.ev)}
        onpointermove={move}
        onpointerup={up}
        onpointercancel={up}
        onkeydown={(e) => key(e, p.ev)}
      >
        <span class="value mono">{(shown[p.ev] / 10).toFixed(1)}</span>
      </button>
    {/each}
  </div>
  <div class="lane-label release">Release ↑</div>
  <div class="unit muted">mm</div>
</div>

<style>
  .travel {
    display: grid;
    grid-template-columns: 72px 1fr 24px;
    grid-template-rows: 26px 30px 26px;
    align-items: center;
    column-gap: 12px;
    padding: 6px 0 2px;
  }
  .travel.disabled {
    opacity: 0.55;
  }
  .lane-label {
    grid-column: 1;
    font-size: 11px;
    color: var(--fg-muted);
    text-transform: uppercase;
    letter-spacing: 0.06em;
  }
  .lane-label.press {
    grid-row: 1;
  }
  .lane-label.release {
    grid-row: 3;
  }
  .unit {
    grid-column: 3;
    grid-row: 2;
    font-size: 11px;
  }
  .ruler {
    grid-column: 2;
    grid-row: 1 / 4;
    position: relative;
    height: 100%;
    margin: 0 10px;
    background: linear-gradient(var(--border), var(--border)) center / 100% 2px no-repeat;
  }
  .band {
    position: absolute;
    top: calc(50% - 3px);
    height: 6px;
    border-radius: 3px;
    pointer-events: none;
  }
  .band.shallow {
    background: color-mix(in srgb, var(--travel-0) 55%, transparent);
  }
  .band.deep {
    background: color-mix(in srgb, var(--travel-3) 55%, transparent);
  }
  .tick {
    position: absolute;
    top: calc(50% + 5px);
    width: 1px;
    height: 4px;
    background: var(--border);
    pointer-events: none;
  }
  .tick.major {
    height: 6px;
    background: var(--fg-muted);
  }
  .tick-label {
    position: absolute;
    top: -12px;
    right: 10px;
    font-size: 11px;
    color: var(--fg-muted);
  }
  .tick-label.end {
    right: auto;
    left: 10px;
  }
  .handle {
    position: absolute;
    width: 40px;
    height: 22px;
    margin-left: -20px;
    padding: 0;
    border: 1px solid var(--travel-0);
    border-radius: 5px;
    background: var(--bg-raised);
    color: var(--fg);
    font-size: 11px;
    cursor: ew-resize;
    touch-action: none;
  }
  .handle.deep {
    border-color: var(--travel-3);
  }
  .handle.press {
    top: 0;
  }
  .handle.release {
    bottom: 0;
  }
  /* The notch points at the exact travel on the ruler. */
  .handle::after {
    content: '';
    position: absolute;
    left: calc(50% - 4px);
    border: 4px solid transparent;
  }
  .handle.press::after {
    top: 100%;
    border-top-color: inherit;
  }
  .handle.release::after {
    bottom: 100%;
    border-bottom-color: inherit;
  }
  .handle:hover:not(:disabled),
  .handle:focus-visible {
    background: var(--surface-hover);
  }
  .handle:disabled {
    cursor: default;
  }
</style>
