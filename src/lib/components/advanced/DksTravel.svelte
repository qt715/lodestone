<script lang="ts">
  import { FULL_TRAVEL, type DksConfig } from '../../protocol/analog';
  import { appearance, travelUnitSuffix } from '../../state/appearance.svelte';
  import TravelTrack, { type TrackBand, type TrackHandle } from '../he/TravelTrack.svelte';
  import { displayStep, fromDisplay, toDisplayText } from '../he/vertical';
  import { DKS_LIMITS, normalizeDksTravel, type DksEvent } from './model';

  type Travel = Pick<DksConfig, DksEvent>;

  interface Props {
    value: Travel;
    /** Called once per gesture (pointer up, arrow keys settled, number entered) with ordered points; resolves once applied or failed. */
    oncommit: (next: Travel) => Promise<unknown>;
    disabled?: boolean;
  }

  let { value, oncommit, disabled = false }: Props = $props();

  const POINTS: { ev: DksEvent; label: string; lane: 'left' | 'right'; deep: boolean }[] = [
    { ev: 'shallowAct', label: 'Shallow press', lane: 'left', deep: false },
    { ev: 'deepAct', label: 'Deep press', lane: 'left', deep: true },
    { ev: 'deepDeact', label: 'Deep release', lane: 'right', deep: true },
    { ev: 'shallowDeact', label: 'Shallow release', lane: 'right', deep: false },
  ];

  /** Local copy while dragging or stepping; null shows `value`. */
  let live = $state<Travel | null>(null);
  const shown = $derived(live ?? value);
  const unit = $derived(appearance.travelUnit);

  const handles = $derived(
    POINTS.map((p): TrackHandle => ({
      id: p.ev,
      label: p.label,
      value: shown[p.ev],
      min: DKS_LIMITS.min,
      max: DKS_LIMITS.max,
      lane: p.lane,
      tone: p.deep ? 'deep' : 'shallow',
      showValue: true,
    })),
  );
  const bands = $derived<TrackBand[]>([
    { from: shown.shallowAct, to: shown.deepAct, tone: 'shallow', title: 'Shallow zone' },
    { from: shown.deepAct, to: FULL_TRAVEL, tone: 'deep', title: 'Deep zone' },
  ]);

  function set(ev: DksEvent, units: number) {
    live = normalizeDksTravel({ ...shown, [ev]: units }, ev);
  }

  async function commit() {
    const next = live;
    // Keep showing the new points until the re-read profile has them (or the change failed).
    if (next && POINTS.some(({ ev }) => next[ev] !== value[ev])) await oncommit(next);
    if (live === next) live = null;
  }
</script>

<div class="travel">
  <div class="track-col">
    <div class="lanes" aria-hidden="true"><span>Press ↓</span><span>Release ↑</span></div>
    <TravelTrack
      label="Dynamic keystroke travel points"
      {handles}
      {bands}
      {disabled}
      height={220}
      width={116}
      ruler="labels"
      oninput={(id, u) => set(id as DksEvent, u)}
      oncommit={() => void commit()}
    />
  </div>
  <div class="points">
    {#each POINTS as p (p.ev)}
      <label class="point">
        <span class="swatch" class:deep={p.deep} aria-hidden="true"></span>
        <span class="name">{p.label}</span>
        <span class="arrow" aria-hidden="true">{p.lane === 'left' ? '↓' : '↑'}</span>
        <input
          type="number"
          step={displayStep(unit)}
          min={toDisplayText(DKS_LIMITS.min, unit)}
          max={toDisplayText(DKS_LIMITS.max, unit)}
          value={toDisplayText(shown[p.ev], unit)}
          {disabled}
          onchange={(e) => {
            const v = fromDisplay(e.currentTarget.valueAsNumber, unit, DKS_LIMITS.min, DKS_LIMITS.max);
            if (v === undefined) {
              e.currentTarget.value = toDisplayText(shown[p.ev], unit);
              return;
            }
            set(p.ev, v);
            void commit();
          }}
        />
        <span class="unit">{travelUnitSuffix(unit)}</span>
      </label>
    {/each}
    <p class="muted note">
      Drag the handles or use the arrow keys (Page Up/Down for 1 mm). Points stay in order: shallow press above deep press, each release
      above its press.
    </p>
  </div>
</div>

<style>
  .travel {
    display: flex;
    align-items: flex-start;
    gap: 28px;
    flex-wrap: wrap;
    padding: 4px 0;
  }
  .track-col {
    display: flex;
    flex-direction: column;
    gap: 8px;
  }
  .lanes {
    display: grid;
    grid-template-columns: 1fr 1fr;
    width: 116px;
    margin-left: 36px;
    font-size: 11px;
    color: var(--fg-muted);
    text-align: center;
  }
  .points {
    display: flex;
    flex-direction: column;
    gap: 8px;
    padding-top: 26px;
    max-width: 320px;
  }
  .point {
    display: grid;
    grid-template-columns: 10px 1fr 14px 72px auto;
    align-items: center;
    gap: 8px;
    font-size: 13px;
  }
  .swatch {
    width: 10px;
    height: 10px;
    border-radius: 3px;
    border: 2px solid var(--travel-0);
  }
  .swatch.deep {
    border-color: var(--travel-3);
  }
  .arrow {
    color: var(--fg-muted);
  }
  .point input {
    width: 72px;
    padding: 4px 6px;
    text-align: right;
    font-family: var(--font-mono);
    font-size: 13px;
    font-variant-numeric: tabular-nums;
  }
  .unit {
    font-size: 11px;
    color: var(--fg-muted);
  }
  .note {
    margin: 6px 0 0;
    font-size: 12px;
  }
</style>
