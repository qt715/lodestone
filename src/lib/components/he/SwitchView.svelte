<script lang="ts">
  import { BasicMode, FULL_TRAVEL } from '../../protocol/analog';
  import { appearance } from '../../state/appearance.svelte';
  import { thresholds } from './travel';
  import { formatTravelValue, STEP, unitsToY } from './vertical';

  interface Props {
    /** Where the keycap is drawn (0.1 mm): the hovered or dragged depth, else the live travel, else rest. */
    position: number;
    /** Draw the cap as pressed. */
    pressed: boolean;
    mode: BasicMode | undefined;
    /** undefined when the selection disagrees: no thresholds are drawn. */
    actuation: number | undefined;
    /** Full travel in 0.1 mm units. */
    span?: number;
    /** Formatting step in 0.1 mm units. */
    step?: number;
    /** Configurable bottom dead zone thickness (0.1 mm from the bottom); overrides firmware default when set. */
    bottomDeadZone?: number;
    /** Draw the regular-mode release line (Keychron's 0.3 mm hysteresis). */
    showRelease?: boolean;
    /** Same px height as the travel tracks beside it, so depths line up across the row. */
    height: number;
  }

  let { position, pressed, mode, actuation, span = FULL_TRAVEL, step = STEP, bottomDeadZone, showRelease = true, height }: Props = $props();

  const W = 150;
  const CAP_H = 30;
  const CAP_X = 10;
  const CAP_W = 66;
  /** Spring height left when bottomed out; the cap's underside then meets the housing's top. */
  const SPRING_MIN = 12;
  const HOUSING_H = 26;
  const COILS = 9;

  const y = (units: number) => unitsToY(units, height, span);
  const cx = CAP_X + CAP_W / 2;
  const capTop = $derived(y(position));
  const capBottom = $derived(capTop + CAP_H);
  const housingTop = $derived(height + CAP_H + SPRING_MIN);
  const total = $derived(housingTop + HOUSING_H + 18);
  const t = $derived(actuation === undefined ? undefined : thresholds(mode, actuation));
  const rapid = $derived(t?.reset !== undefined);
  const bottomEdge = $derived(
    bottomDeadZone !== undefined ? (bottomDeadZone > 0 ? Math.max(0, span - bottomDeadZone) : undefined) : t?.bottomDeadZone,
  );
  const fmt = (u: number) => formatTravelValue(u, appearance.travelUnit, span, step);

  const spring = $derived.by(() => {
    const top = capBottom + 2;
    const len = housingTop - top;
    const pts = [`${cx},${top}`];
    for (let i = 0; i < COILS * 2; i++) pts.push(`${cx + (i % 2 ? 9 : -9)},${top + (len * (i + 0.5)) / (COILS * 2)}`);
    pts.push(`${cx},${housingTop}`);
    return pts.join(' ');
  });

  interface Line {
    at: number;
    label: string;
    kind: 'act' | 'release';
  }
  const lines = $derived.by((): Line[] => {
    if (actuation === undefined || !t) return [];
    const out: Line[] = [{ at: actuation, label: 'Actuation', kind: 'act' }];
    if (!rapid && showRelease) out.push({ at: t.release, label: 'Release', kind: 'release' });
    else if (mode === BasicMode.Rapid && t.reset !== undefined) out.push({ at: t.reset, label: 'RT reset', kind: 'release' });
    return out;
  });

  /** Line and zone labels in priority order; one that would overlap a label already placed is left out. */
  const labels = $derived.by(() => {
    const candidates: { y: number; text: string; kind: string }[] = lines.map((l) => ({ y: y(l.at) - 4, text: l.label, kind: l.kind }));
    if (bottomEdge !== undefined) candidates.push({ y: y(bottomEdge) - 4, text: 'No release', kind: 'zone' });
    if (t?.topDeadZone) candidates.push({ y: y(t.topDeadZone) + 11, text: 'Top dead zone', kind: 'zone' });
    const placed: typeof candidates = [];
    for (const c of candidates) if (placed.every((p) => Math.abs(p.y - c.y) >= 11)) placed.push(c);
    return placed;
  });

  const description = $derived(
    actuation === undefined
      ? 'Switch side view; the selected keys have different actuation points.'
      : `Switch side view at ${fmt(position)}: actuates at ${fmt(actuation)}${
          mode === BasicMode.RapidContinuous
            ? ', continuous rapid trigger until the key is back at the top'
            : rapid
              ? `, rapid trigger until it rises above ${fmt(t!.reset!)}`
              : showRelease
                ? `, releases above ${fmt(t!.release)}`
                : ''
        }.`,
  );
</script>

<svg class="switch" class:pressed viewBox="0 0 {W} {total}" width={W} height={total} role="img" aria-label={description}>
  <!-- Zones first so the moving parts draw over them. -->
  {#if t?.topDeadZone !== undefined}
    <rect class="hatch" x="0" y="0" width={W} height={y(t.topDeadZone)} />
  {/if}
  {#if bottomEdge !== undefined}
    <rect class="hatch" x="0" y={y(bottomEdge)} width={W} height={y(span) - y(bottomEdge)} />
  {/if}
  {#if t?.rapidFrom !== undefined}
    {@const rtBottom = bottomEdge ?? span}
    <rect class="rt-zone" x={W - 4} y={y(t.rapidFrom)} width="3" height={Math.max(0, y(rtBottom) - y(t.rapidFrom))} rx="1.5" />
    <text class="rt-label" x={W - 9} y={(y(t.rapidFrom) + y(rtBottom)) / 2} text-anchor="end">Rapid trigger</text>
  {/if}

  <!-- Stem and spring between the cap and the housing. -->
  <rect class="stem" x={cx - 3} y={capBottom} width="6" height={housingTop - capBottom + 10} />
  <polyline class="spring" points={spring} />

  <!-- Housing (hiding the stem's lower end), PCB and Hall sensor. -->
  <path
    class="housing"
    d="M {CAP_X + 8} {housingTop} H {CAP_X + CAP_W - 8} L {CAP_X + CAP_W - 2} {housingTop + 12} V {housingTop + HOUSING_H} H {CAP_X +
      2} V {housingTop + 12} Z"
  />
  <line class="seam" x1={CAP_X + 2} x2={CAP_X + CAP_W - 2} y1={housingTop + 12} y2={housingTop + 12} />
  <line class="pcb" x1="0" x2={W} y1={housingTop + HOUSING_H + 4} y2={housingTop + HOUSING_H + 4} />
  <rect class="sensor" x={cx - 7} y={housingTop + HOUSING_H + 5} width="14" height="5" rx="1" />
  <text class="part-label" x={cx + 12} y={housingTop + HOUSING_H + 15}>Hall sensor</text>

  <!-- The cap moves over the zones and the housing. -->
  <path
    class="cap"
    d="M {CAP_X + 6} {capTop} H {CAP_X + CAP_W - 6} Q {CAP_X + CAP_W - 3} {capTop} {CAP_X + CAP_W - 2} {capTop + 4} L {CAP_X +
      CAP_W} {capBottom} H {CAP_X} L {CAP_X + 2} {capTop + 4} Q {CAP_X + 3} {capTop} {CAP_X + 6} {capTop} Z"
  />

  {#each lines as l (l.kind)}
    <line class="threshold {l.kind}" x1="0" x2={W} y1={y(l.at)} y2={y(l.at)} />
  {/each}
  {#each labels as l (l.text)}
    <text class="label-{l.kind}" x={W} y={l.y} text-anchor="end">{l.text}</text>
  {/each}
</svg>

<style>
  .switch {
    display: block;
    overflow: visible;
  }
  .cap {
    fill: var(--cap);
    stroke: var(--fg-muted);
    stroke-width: 1;
    transition: fill var(--duration) var(--ease);
  }
  .pressed .cap {
    fill: color-mix(in srgb, var(--success) 30%, var(--cap));
    stroke: var(--success);
  }
  .stem {
    fill: color-mix(in srgb, var(--fg-muted) 45%, var(--bg-raised));
  }
  .spring {
    fill: none;
    stroke: var(--fg-muted);
    stroke-width: 1;
    opacity: 0.8;
    stroke-linejoin: round;
  }
  .housing {
    fill: var(--surface-hover);
    stroke: var(--border);
  }
  .seam {
    stroke: var(--border);
  }
  .pcb {
    stroke: var(--border);
    stroke-width: 2;
  }
  .sensor {
    fill: var(--accent);
  }
  .hatch {
    fill: color-mix(in srgb, var(--fg-muted) 14%, transparent);
  }
  .rt-zone {
    fill: var(--accent);
  }
  .threshold {
    stroke-width: 1;
  }
  .threshold.act {
    stroke: var(--accent);
  }
  .threshold.release {
    stroke: var(--fg-muted);
    stroke-dasharray: 3 3;
  }
  text {
    font-size: 10px;
    fill: var(--fg-muted);
  }
  .label-act {
    fill: var(--accent);
    font-weight: 600;
  }
  .rt-label {
    fill: var(--accent);
    writing-mode: vertical-rl;
    text-anchor: middle;
  }
</style>
