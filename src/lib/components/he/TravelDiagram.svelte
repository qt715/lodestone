<script lang="ts">
  import { BasicMode, FULL_TRAVEL } from '../../protocol/analog';
  import { isRapid, mm } from './travel';

  interface Props {
    mode: BasicMode | undefined;
    actuation: number | undefined;
    rtPress: number | undefined;
    rtRelease: number | undefined;
  }

  let { mode, actuation, rtPress, rtRelease }: Props = $props();

  // Geometry in SVG user units; depth runs left (top of travel) to right (bottom).
  const W = 420;
  const L = 14;
  const R = W - 14;
  const AXIS = 52;
  const x = (units: number) => L + ((R - L) * Math.min(FULL_TRAVEL, Math.max(0, units))) / FULL_TRAVEL;
  const ticks = Array.from({ length: FULL_TRAVEL / 5 + 1 }, (_, i) => i * 5);

  const rapid = $derived(mode !== undefined && isRapid(mode));
  // Firmware: regular release 0.3 mm above actuation; RT runs from that reset point (continuous: 0.1 mm)
  // down to the 3.8 mm bottom dead zone.
  const release = $derived(actuation === undefined ? undefined : Math.max(0, actuation - 3));
  const resetPt = $derived(mode === BasicMode.RapidContinuous ? Math.min(1, release ?? 1) : release);
</script>

<svg
  viewBox="0 0 {W} 112"
  role="img"
  aria-label="Travel diagram: actuation {actuation === undefined ? 'mixed' : `${mm(actuation)} mm`}{rapid
    ? `, rapid trigger press ${rtPress === undefined ? 'mixed' : mm(rtPress)} mm, release ${rtRelease === undefined ? 'mixed' : mm(rtRelease)} mm`
    : ''}"
>
  {#if rapid && resetPt !== undefined}
    <rect class="zone" x={x(resetPt)} y={AXIS - 30} width={x(38) - x(resetPt)} height="30" rx="3" />
    <text class="zone-label" x={x(38) - 6} y={AXIS - 11} text-anchor="end">
      {mode === BasicMode.RapidContinuous ? 'RT ends back at the top' : `RT ends above ${mm(resetPt)}`}
    </text>
  {/if}

  <line class="axis" x1={L} x2={R} y1={AXIS} y2={AXIS} />
  {#each ticks as t (t)}
    <line class="tick" x1={x(t)} x2={x(t)} y1={AXIS} y2={AXIS + (t % 10 === 0 ? 6 : 3)} />
    {#if t % 10 === 0}<text class="tick-label" x={x(t)} y={AXIS + 17} text-anchor="middle">{t / 10}</text>{/if}
  {/each}
  <text class="end" x={L} y="10">top</text>
  <text class="end" x={R} y="10" text-anchor="end">bottom · mm</text>

  {#if actuation !== undefined}
    {#if !rapid && release !== undefined}
      <line class="release" x1={x(release)} x2={x(release)} y1={AXIS - 26} y2={AXIS} />
    {/if}
    <line class="act" x1={x(actuation)} x2={x(actuation)} y1={AXIS - 34} y2={AXIS + 4} />
    <circle class="act-dot" cx={x(actuation)} cy={AXIS} r="3.5" />
    <text class="act-label" x={x(actuation)} y={AXIS - 38} text-anchor={actuation > 30 ? 'end' : actuation < 6 ? 'start' : 'middle'}>
      actuate {mm(actuation)}
    </text>

    {#if rapid}
      {#if rtRelease !== undefined}
        <g class="bracket rel">
          <path d="M{x(actuation)} {AXIS + 28} h{x(actuation - rtRelease) - x(actuation)} m0 -4 v8 M{x(actuation)} {AXIS + 24} v8" />
          <text x={x(actuation) - 6} y={AXIS + 42} text-anchor="end">↑ {mm(rtRelease)} releases</text>
        </g>
      {/if}
      {#if rtPress !== undefined}
        <g class="bracket press">
          <path d="M{x(actuation)} {AXIS + 28} h{x(actuation + rtPress) - x(actuation)} m0 -4 v8" />
          <text x={x(actuation) + 6} y={AXIS + 42}>↓ {mm(rtPress)} presses</text>
        </g>
      {/if}
    {:else if release !== undefined}
      <text class="release-label" x={x(release) - 4} y={AXIS + 34} text-anchor="end">releases above {mm(release)}</text>
    {/if}
  {/if}
</svg>

<style>
  svg {
    width: 100%;
    height: auto;
    display: block;
    font-size: 11px;
    font-variant-numeric: tabular-nums;
  }
  text {
    fill: var(--fg-muted);
  }
  .axis,
  .tick {
    stroke: var(--border);
    stroke-width: 1.5;
  }
  .tick-label,
  .end {
    font-size: 10px;
  }
  .zone {
    fill: color-mix(in srgb, var(--accent) 12%, transparent);
    stroke: color-mix(in srgb, var(--accent) 35%, transparent);
    stroke-dasharray: 3 3;
  }
  .zone-label {
    fill: color-mix(in srgb, var(--accent) 80%, var(--fg));
    font-size: 10px;
  }
  .act {
    stroke: var(--accent);
    stroke-width: 2;
  }
  .act-dot {
    fill: var(--accent);
  }
  .act-label {
    fill: var(--fg);
    font-weight: 600;
  }
  .release {
    stroke: var(--fg-muted);
    stroke-dasharray: 2 3;
  }
  .bracket path {
    fill: none;
    stroke-width: 2;
  }
  .rel path {
    stroke: var(--travel-0);
  }
  .press path {
    stroke: var(--travel-2);
  }
  .bracket text {
    font-size: 10.5px;
  }
</style>
