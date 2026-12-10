<script lang="ts">
  import { BasicMode, FULL_TRAVEL } from '../../protocol/analog';
  import { appearance } from '../../state/appearance.svelte';
  import PresetBar from './PresetBar.svelte';
  import type { TravelPreset } from './presets';
  import SwitchView from './SwitchView.svelte';
  import type { LiveReading, TrackBand, TrackMark } from './TravelTrack.svelte';
  import VerticalTravel from './VerticalTravel.svelte';
  import {
    MAX_ACTUATION,
    MAX_SENSITIVITY_UI,
    MIN_ACTUATION,
    MIN_SENSITIVITY,
    MODE_LABEL,
    isRapid,
    thresholds,
    type TravelField,
  } from './travel';
  import { formatTravelValue, STEP } from './vertical';

  interface Props {
    modes: BasicMode[];
    /** Effective values in 0.1 mm; undefined = differs across the selection. */
    mode: BasicMode | undefined;
    actuation: number | undefined;
    rtPress: number | undefined;
    rtRelease: number | undefined;
    linked: boolean;
    inherits?: Record<TravelField, boolean>;
    /** Full travel (0.1 mm) and quantisation step (0.1 mm); defaults fit Keychron 4.0 mm / 0.1 mm. */
    span?: number;
    step?: number;
    actuationMin?: number;
    actuationMax?: number;
    sensitivityMin?: number;
    sensitivityMax?: number;
    /** Optional configurable bottom dead zone (0.1 mm from the bottom), for boards that expose it. */
    bottomDeadZone?: number | undefined;
    bottomDeadZoneMax?: number;
    bottomDeadZoneHint?: string;
    onbottomdeadzone?: (v: number) => Promise<unknown>;
    /** Draw the fixed regular-mode release hysteresis mark (Keychron's 0.3 mm). */
    showRelease?: boolean;
    /** Whether `live.pressed` comes from the keyboard (false on travel-only streams). */
    livePressedKnown?: boolean;
    disabled?: boolean;
    /** Live travel of the one selected key; null when not polling. */
    live?: LiveReading | null;
    /** What the live readout shows, e.g. the key's legend; or why there is none. */
    liveStatus?: string;
    onmode: (mode: BasicMode) => Promise<unknown>;
    onactuation: (v: number) => Promise<unknown>;
    onpress: (v: number, linked: boolean) => Promise<unknown>;
    onrelease: (v: number) => Promise<unknown>;
    /** Linking sends release = press; unlinking only lets the release slider move on its own. */
    onlink: () => Promise<unknown>;
    onpreset: (p: TravelPreset) => Promise<unknown>;
  }

  let {
    modes,
    mode,
    actuation,
    rtPress,
    rtRelease,
    linked,
    inherits,
    span = FULL_TRAVEL,
    step = STEP,
    actuationMin = MIN_ACTUATION,
    actuationMax = MAX_ACTUATION,
    sensitivityMin = MIN_SENSITIVITY,
    sensitivityMax = MAX_SENSITIVITY_UI,
    bottomDeadZone,
    bottomDeadZoneMax = 10,
    bottomDeadZoneHint = 'Ignores rapid-trigger reversals within this distance of bottom-out.',
    onbottomdeadzone,
    showRelease = true,
    livePressedKnown = true,
    disabled = false,
    live = null,
    liveStatus,
    onmode,
    onactuation,
    onpress,
    onrelease,
    onlink,
    onpreset,
  }: Props = $props();

  const TRACK_H = 240;
  const id = $props.id();

  let actDraft = $state<number | null>(null);
  let pressDraft = $state<number | null>(null);
  let releaseDraft = $state<number | null>(null);
  let deadZoneDraft = $state<number | null>(null);
  let hover = $state<number | null>(null);
  let pendingMode = $state<BasicMode | null>(null);
  // Unlinking is a view state until a release value is actually sent.
  let unlinked = $state(false);
  const showLinked = $derived(linked && !unlinked);
  const shownMode = $derived(pendingMode ?? mode);
  const showRt = $derived(shownMode === undefined || isRapid(shownMode));
  const act = $derived(actDraft ?? actuation);
  const press = $derived(pressDraft ?? (showLinked ? releaseDraft : null) ?? rtPress);
  const release = $derived(showLinked ? (releaseDraft ?? pressDraft ?? rtPress) : (releaseDraft ?? rtRelease));
  const deadZone = $derived(deadZoneDraft ?? bottomDeadZone);
  const t = $derived(act === undefined ? undefined : thresholds(shownMode, act));
  const fmt = (u: number) => formatTravelValue(u, appearance.travelUnit, span, step);

  /** Hovering or dragging the actuation track previews that depth on the switch; otherwise it follows the live key. */
  const preview = $derived(hover ?? actDraft);
  const position = $derived(preview ?? live?.travel ?? 0);
  const pressed = $derived(
    preview !== null
      ? act !== undefined && preview >= act
      : livePressedKnown
        ? (live?.pressed ?? false)
        : act !== undefined && position >= act,
  );

  const actMarks = $derived.by((): TrackMark[] => {
    if (!t) return [];
    if (t.reset !== undefined && shownMode === BasicMode.Rapid)
      return [{ at: t.reset, dashed: true, title: 'Rapid trigger resets above this' }];
    if (t.reset === undefined && showRelease) return [{ at: t.release, dashed: true, title: 'Releases above this' }];
    return [];
  });
  const actBands = $derived.by((): TrackBand[] => {
    const out: TrackBand[] = [];
    if (t?.topDeadZone) out.push({ from: 0, to: t.topDeadZone, tone: 'hatch', title: 'Top dead zone' });
    if (onbottomdeadzone !== undefined) {
      if (deadZone !== undefined && deadZone > 0)
        out.push({
          from: Math.max(0, span - deadZone),
          to: span,
          tone: 'hatch',
          title: 'Bottom dead zone: rapid trigger ignores movement here',
        });
    } else if (t?.bottomDeadZone !== undefined) {
      out.push({ from: t.bottomDeadZone, to: span, tone: 'hatch', title: 'Releases are ignored this deep' });
    }
    return out;
  });

  const MODE_INFO: Partial<Record<BasicMode, { help: string; path: string; dots: [number, number, boolean][] }>> = {
    // Illustrations plot depth over time (down = deeper) against the actuation line at y = 16; dots mark presses (filled) and releases.
    [BasicMode.Regular]: {
      help: 'Presses at the actuation point, releases just above it.',
      path: 'M2 4 L18 28 L40 28 L56 4 L70 4',
      dots: [
        [10, 16, true],
        [48, 13, false],
      ],
    },
    [BasicMode.Rapid]: {
      help: 'After actuating, any lift releases and any push presses again.',
      path: 'M2 4 L14 28 L22 20 L30 30 L38 22 L46 30 L58 4 L70 4',
      dots: [
        [9, 16, true],
        [14, 28, false],
        [22, 20, true],
        [30, 30, false],
        [38, 22, true],
        [46, 30, false],
      ],
    },
    [BasicMode.RapidContinuous]: {
      help: 'Rapid trigger stays on until the key is fully back at the top.',
      path: 'M2 4 L14 28 L22 8 L32 26 L40 6 L50 24 L60 3 L70 3',
      dots: [
        [9, 16, true],
        [14, 28, false],
        [22, 8, true],
        [32, 26, false],
        [40, 6, true],
        [50, 24, false],
      ],
    },
  };

  async function pick(m: BasicMode) {
    if (disabled || m === mode) return;
    pendingMode = m;
    await onmode(m);
    pendingMode = null;
  }

  async function toggleLink() {
    if (disabled) return;
    if (showLinked) {
      unlinked = true;
      return;
    }
    unlinked = false;
    await onlink();
  }

  async function settlePress(v: number) {
    await onpress(v, showLinked);
    unlinked = false;
  }

  async function settleRelease(v: number) {
    if (showLinked) return onpress(v, true);
    await onrelease(v);
    unlinked = false;
  }

  const explain = $derived.by(() => {
    if (act === undefined || shownMode === undefined || !t)
      return 'The selected keys have different settings; changing one sets it on all of them.';
    const a = fmt(act);
    if (!isRapid(shownMode))
      return showRelease ? `Presses at ${a} and releases once the key rises above ${fmt(t.release)}.` : `Presses at ${a}.`;
    const lift = release === undefined ? 'a lift' : `rising ${fmt(release)}`;
    const push = press === undefined ? 'a push' : `falling ${fmt(press)}`;
    const end = shownMode === BasicMode.RapidContinuous ? 'the key is back at the top' : `it rises above ${fmt(t.reset!)}`;
    const dz = onbottomdeadzone && deadZone ? ` Ignores movement within ${fmt(deadZone)} of the bottom.` : '';
    return `Presses at ${a}, then releases after ${lift} and presses again after ${push}, until ${end}.${dz}`;
  });
</script>

<div class="controls">
  <div class="side">
    <fieldset class="modes">
      <legend>
        Trigger mode
        {#if inherits?.mode && pendingMode === null}<span class="tag">global</span>{/if}
        {#if shownMode === undefined}<span class="tag">mixed</span>{/if}
      </legend>
      {#each modes as m (m)}
        {@const info = MODE_INFO[m]}
        <label class="mode-card" class:checked={shownMode === m}>
          <input type="radio" name="{id}-mode" value={m} checked={shownMode === m} {disabled} onchange={() => pick(m)} />
          <svg class="mode-art" viewBox="0 0 72 34" aria-hidden="true">
            <line class="art-act" x1="0" x2="72" y1="16" y2="16" />
            {#if info}
              <path class="art-path" d={info.path} />
              {#each info.dots as [x, y, down], i (i)}
                <circle class="art-dot" class:down cx={x} cy={y} r="2.2" />
              {/each}
            {/if}
          </svg>
          <span class="mode-text">
            <span class="mode-name">{MODE_LABEL[m]}</span>
            {#if info}<span class="mode-help">{info.help}</span>{/if}
          </span>
        </label>
      {/each}
    </fieldset>

    <div class="group">
      <h3>Presets</h3>
      <PresetBar {modes} {span} {step} current={{ mode, actuation, rtPress, rtRelease }} onapply={onpreset} />
    </div>
  </div>

  <div class="bench-wrap">
    <div class="bench">
      <div class="switch-col">
        <div class="col-head">
          <span class="col-title">Switch</span>
          {#if live}
            <span class="live-read" class:on={livePressedKnown ? live.pressed : pressed}>
              <span class="dot" aria-hidden="true"></span>
              <span class="mono">{fmt(live.travel)}</span>
              {#if livePressedKnown}{live.pressed ? 'pressed' : 'released'}{/if}
            </span>
          {:else if liveStatus}
            <span class="live-status">{liveStatus}</span>
          {/if}
        </div>
        <SwitchView
          {position}
          {pressed}
          mode={shownMode}
          actuation={act}
          {span}
          {step}
          bottomDeadZone={onbottomdeadzone !== undefined ? (deadZone ?? 0) : undefined}
          {showRelease}
          height={TRACK_H}
        />
      </div>

      <VerticalTravel
        label="Actuation point"
        value={actuation}
        min={actuationMin}
        max={actuationMax}
        {span}
        {step}
        inherited={inherits?.actuation}
        {disabled}
        ruler="labels"
        height={TRACK_H}
        marks={actMarks}
        bands={actBands}
        {live}
        bind:draft={actDraft}
        onsettle={onactuation}
        onhover={(u) => (hover = u)}
      />

      {#if showRt}
        <div class="rt">
          <VerticalTravel
            label="Press"
            value={showLinked ? (releaseDraft ?? rtPress) : rtPress}
            min={sensitivityMin}
            max={sensitivityMax}
            {span}
            {step}
            inherited={inherits?.rtPress}
            {disabled}
            height={TRACK_H}
            bind:draft={pressDraft}
            onsettle={settlePress}
          />
          <div class="link-col" class:linked={showLinked}>
            <span class="link-line" aria-hidden="true"></span>
            <button
              type="button"
              class="link"
              aria-pressed={showLinked}
              aria-label="Release uses the press sensitivity"
              {disabled}
              title={showLinked
                ? 'Linked: release uses the press sensitivity. Click to set it separately.'
                : 'Use the press sensitivity for release too'}
              onclick={toggleLink}
            >
              <svg viewBox="0 0 16 16" aria-hidden="true">
                {#if showLinked}
                  <path d="M6.5 9.5 9.5 6.5M7 4.5l1.2-1.2a2.6 2.6 0 0 1 3.7 3.7L10.7 8.2M9 11.5l-1.2 1.2a2.6 2.6 0 0 1-3.7-3.7L5.3 7.8" />
                {:else}
                  <path
                    d="M7 4.5l1.2-1.2a2.6 2.6 0 0 1 3.7 3.7L10.7 8.2M9 11.5l-1.2 1.2a2.6 2.6 0 0 1-3.7-3.7L5.3 7.8M3 3l1.5 1.5M13 13l-1.5-1.5"
                  />
                {/if}
              </svg>
            </button>
            <span class="link-line" aria-hidden="true"></span>
          </div>
          <VerticalTravel
            label="Release"
            value={showLinked ? (pressDraft ?? rtPress) : rtRelease}
            min={sensitivityMin}
            max={sensitivityMax}
            {span}
            {step}
            inherited={showLinked ? inherits?.rtPress : inherits?.rtRelease}
            {disabled}
            height={TRACK_H}
            bind:draft={releaseDraft}
            onsettle={settleRelease}
          />
          <p class="rt-caption">Rapid trigger sensitivity: how far the key moves before it presses or releases again.</p>
        </div>
      {/if}

      {#if onbottomdeadzone}
        <div class="dz">
          <VerticalTravel
            label="Bottom dead zone"
            value={bottomDeadZone}
            min={0}
            max={bottomDeadZoneMax}
            span={bottomDeadZoneMax}
            {step}
            {disabled}
            height={TRACK_H}
            bind:draft={deadZoneDraft}
            onsettle={onbottomdeadzone}
          />
          <p class="dz-caption">{bottomDeadZoneHint}</p>
        </div>
      {/if}
    </div>
    <p class="explain" aria-live="polite">{explain}</p>
  </div>
</div>

<style>
  .controls {
    display: grid;
    grid-template-columns: minmax(250px, 320px) minmax(0, 1fr);
    gap: 28px;
    align-items: start;
  }
  @container editor (max-width: 760px) {
    .controls {
      grid-template-columns: minmax(0, 1fr);
    }
  }
  .side {
    display: flex;
    flex-direction: column;
    gap: 22px;
  }
  .group {
    display: flex;
    flex-direction: column;
    gap: 10px;
  }
  .modes {
    display: flex;
    flex-direction: column;
    gap: 6px;
    margin: 0;
    padding: 0;
    border: 0;
    min-width: 0;
  }
  legend,
  h3 {
    display: flex;
    align-items: center;
    gap: 8px;
    padding: 0;
    margin-bottom: 4px;
    font-size: 11px;
    font-weight: 600;
    text-transform: uppercase;
    letter-spacing: 0.06em;
    color: var(--fg-muted);
  }
  h3 {
    margin: 0;
  }
  .tag {
    font-size: 10px;
    font-weight: 500;
    padding: 0 5px;
    border-radius: 3px;
    border: 1px solid var(--border);
  }
  .mode-card {
    display: flex;
    align-items: center;
    gap: 12px;
    padding: 9px 12px;
    border: 1px solid var(--border);
    border-radius: var(--radius-sm);
    background: var(--bg-raised);
    cursor: pointer;
    transition:
      border-color var(--duration) var(--ease),
      background var(--duration) var(--ease);
  }
  .mode-card:hover {
    border-color: var(--fg-muted);
  }
  .mode-card.checked {
    border-color: var(--fg);
    background: var(--surface-hover);
  }
  .mode-card:has(input:focus-visible) {
    outline: 2px solid var(--accent);
    outline-offset: 1px;
  }
  .mode-card input {
    position: absolute;
    opacity: 0;
    width: 1px;
    height: 1px;
    pointer-events: none;
  }
  .mode-art {
    flex: none;
    width: 64px;
    height: 30px;
  }
  .art-act {
    stroke: var(--fg-muted);
    stroke-dasharray: 2 2;
    stroke-width: 1;
    opacity: 0.7;
  }
  .art-path {
    fill: none;
    stroke: var(--fg-muted);
    stroke-width: 1.5;
    stroke-linejoin: round;
  }
  .checked .art-path {
    stroke: var(--fg);
  }
  .art-dot {
    fill: var(--surface);
    stroke: var(--fg-muted);
    stroke-width: 1.2;
  }
  .art-dot.down {
    fill: var(--accent);
    stroke: var(--accent);
  }
  .mode-text {
    display: flex;
    flex-direction: column;
    gap: 1px;
    min-width: 0;
  }
  .mode-name {
    font-size: 13px;
    font-weight: 600;
    color: var(--fg);
  }
  .mode-help {
    font-size: 12px;
    color: var(--fg-muted);
    line-height: 1.35;
  }

  .bench-wrap {
    display: flex;
    flex-direction: column;
    gap: 14px;
    min-width: 0;
  }
  .bench {
    display: flex;
    align-items: flex-start;
    gap: 28px;
    overflow-x: auto;
    padding-bottom: 4px;
  }
  .switch-col {
    display: flex;
    flex-direction: column;
    gap: 10px;
    flex: none;
  }
  .col-head {
    display: flex;
    flex-direction: column;
    gap: 2px;
    height: 34px;
  }
  .col-title {
    font-size: 12px;
    font-weight: 500;
  }
  .live-read,
  .live-status {
    font-size: 11px;
    color: var(--fg-muted);
  }
  .live-read {
    display: inline-flex;
    align-items: center;
    gap: 5px;
  }
  .live-read .mono {
    font-size: 11px;
    color: var(--fg);
    min-width: 4.5ch;
  }
  .live-read .dot {
    width: 6px;
    height: 6px;
    border-radius: 50%;
    background: var(--fg-muted);
  }
  .live-read.on {
    color: var(--success);
  }
  .live-read.on .dot {
    background: var(--success);
  }
  .rt {
    display: grid;
    grid-template-columns: auto 28px auto;
    column-gap: 4px;
    row-gap: 8px;
  }
  .rt-caption,
  .dz-caption {
    margin: 0;
    font-size: 11px;
    color: var(--fg-muted);
  }
  .rt-caption {
    grid-column: 1 / -1;
    max-width: 22ch;
  }
  .dz {
    display: flex;
    flex-direction: column;
    gap: 8px;
  }
  .dz-caption {
    max-width: 16ch;
  }
  .link-col {
    display: flex;
    flex-direction: column;
    align-items: center;
    padding-top: 44px;
    height: calc(44px + 240px);
  }
  .link-line {
    flex: 1;
    width: 0;
    border-left: 1px dashed var(--border);
  }
  .link-col.linked .link-line {
    border-left: 1px solid var(--fg-muted);
  }
  .link {
    display: grid;
    place-items: center;
    width: 26px;
    height: 26px;
    margin: 4px 0;
    padding: 0;
    border: 1px solid var(--border);
    border-radius: 50%;
    background: var(--bg-raised);
    color: var(--fg-muted);
    cursor: pointer;
  }
  .link:hover {
    color: var(--fg);
    border-color: var(--fg-muted);
  }
  .link[aria-pressed='true'] {
    color: var(--fg);
    border-color: var(--fg);
  }
  .link svg {
    width: 14px;
    height: 14px;
    fill: none;
    stroke: currentColor;
    stroke-width: 1.4;
    stroke-linecap: round;
  }
  .explain {
    margin: 0;
    max-width: 62ch;
    font-size: 12px;
    color: var(--fg-muted);
  }
</style>
