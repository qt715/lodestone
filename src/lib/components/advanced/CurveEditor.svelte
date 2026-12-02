<script lang="ts">
  import { FULL_TRAVEL, type CurvePoint } from '../../protocol/analog';
  import { CURVE_PRESETS, CURVE_Y_MAX, curveOutline, moveCurvePoint } from './model';

  interface Props {
    points: CurvePoint[];
    /** One call per gesture; resolves when the keyboard has (or rejected) the curve. */
    oncommit: (points: CurvePoint[]) => Promise<unknown>;
  }

  let { points, oncommit }: Props = $props();

  // Plot geometry in SVG units.
  const W = 480;
  const H = 260;
  const PAD = { l: 38, r: 14, t: 12, b: 30 };
  const px = (x: number) => PAD.l + (x / FULL_TRAVEL) * (W - PAD.l - PAD.r);
  const py = (y: number) => H - PAD.b - (y / CURVE_Y_MAX) * (H - PAD.t - PAD.b);

  let live = $state<CurvePoint[] | null>(null);
  const shown = $derived(live ?? points);
  const outline = $derived(
    curveOutline(shown)
      .map((p) => `${px(p.x)},${py(p.y)}`)
      .join(' '),
  );
  let svg = $state<SVGSVGElement>();
  let dragging = $state<number | null>(null);
  let focused = $state<number | null>(null);
  let settle: ReturnType<typeof setTimeout> | undefined;

  async function commit() {
    clearTimeout(settle);
    const next = live;
    if (next && next.some((p, i) => p.x !== points[i].x || p.y !== points[i].y)) await oncommit(next);
    if (live === next && dragging === null) live = null;
  }

  function toPlot(e: PointerEvent): { x: number; y: number } {
    const m = svg!.getScreenCTM()!.inverse();
    const p = new DOMPoint(e.clientX, e.clientY).matrixTransform(m);
    return {
      x: ((p.x - PAD.l) / (W - PAD.l - PAD.r)) * FULL_TRAVEL,
      y: ((H - PAD.b - p.y) / (H - PAD.t - PAD.b)) * CURVE_Y_MAX,
    };
  }

  function down(e: PointerEvent, i: number) {
    if (e.button !== 0) return;
    e.preventDefault();
    (e.currentTarget as SVGElement).setPointerCapture(e.pointerId);
    (e.currentTarget as SVGElement).focus();
    dragging = i;
  }

  function move(e: PointerEvent) {
    if (dragging === null) return;
    const { x, y } = toPlot(e);
    live = moveCurvePoint(shown, dragging, x, y);
  }

  function up() {
    if (dragging === null) return;
    dragging = null;
    void commit();
  }

  function key(e: KeyboardEvent, i: number) {
    const step = e.shiftKey ? 5 : 1;
    const d = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowDown: [0, -step], ArrowUp: [0, step] }[e.key];
    if (!d) return;
    e.preventDefault();
    live = moveCurvePoint(shown, i, shown[i].x + d[0], shown[i].y + d[1]);
    clearTimeout(settle);
    settle = setTimeout(commit, 450);
  }

  function preset(p: CurvePoint[]) {
    live = p.map((q) => ({ ...q }));
    void commit();
  }

  const active = $derived(dragging ?? focused);
</script>

<div class="curve">
  <svg
    bind:this={svg}
    viewBox="0 0 {W} {H}"
    role="group"
    aria-label="Analog response curve"
    onpointermove={move}
    onpointerup={up}
    onpointercancel={up}
  >
    {#each [0, 10, 20, 30, 40] as t (t)}
      <line class="grid" x1={px(t)} x2={px(t)} y1={py(0)} y2={py(CURVE_Y_MAX)} />
      <text class="axis" x={px(t)} y={H - 10} text-anchor="middle">{t / 10}</text>
    {/each}
    {#each [0, 32, 64, 96, 127] as v (v)}
      <line class="grid" x1={px(0)} x2={px(FULL_TRAVEL)} y1={py(v)} y2={py(v)} />
      <text class="axis" x={PAD.l - 8} y={py(v) + 4} text-anchor="end">{Math.round((v / CURVE_Y_MAX) * 100)}%</text>
    {/each}
    <line class="diag" x1={px(0)} y1={py(0)} x2={px(FULL_TRAVEL)} y2={py(CURVE_Y_MAX)} />
    <polygon class="fill" points="{outline} {px(FULL_TRAVEL)},{py(0)}" />
    <polyline class="line" points={outline} />
    {#each shown as p, i (i)}
      <!-- svelte-ignore a11y_no_noninteractive_tabindex -->
      <g
        class="pt"
        class:active={active === i}
        transform="translate({px(p.x)} {py(p.y)})"
        tabindex="0"
        role="slider"
        aria-label="Point {i + 1}"
        aria-valuenow={p.y}
        aria-valuetext="{(p.x / 10).toFixed(1)} millimetres, {Math.round((p.y / CURVE_Y_MAX) * 100)} percent"
        onpointerdown={(e) => down(e, i)}
        onkeydown={(e) => key(e, i)}
        onfocus={() => (focused = i)}
        onblur={() => (focused = null)}
      >
        <circle class="hit" r="14" />
        <circle class="dot" r="6" />
      </g>
    {/each}
  </svg>
  <div class="side">
    <table class="readout">
      <thead><tr><th></th><th>Travel</th><th>Output</th></tr></thead>
      <tbody>
        {#each shown as p, i (i)}
          <tr class:active={active === i}>
            <td class="muted">{i + 1}</td>
            <td class="mono">{(p.x / 10).toFixed(1)} mm</td>
            <td class="mono">{Math.round((p.y / CURVE_Y_MAX) * 100)}%</td>
          </tr>
        {/each}
      </tbody>
    </table>
    <div class="presets">
      <span class="muted">Presets</span>
      <div class="row">
        {#each CURVE_PRESETS as p (p.name)}
          <button class="btn" onclick={() => preset(p.points)}>{p.name}</button>
        {/each}
      </div>
    </div>
    <p class="muted hint">
      Drag the points, or focus one and use the arrow keys (Shift for 0.5 mm / 5 steps). Output is 0 until the first point's travel.
    </p>
  </div>
</div>

<style>
  .curve {
    display: grid;
    grid-template-columns: minmax(0, 560px) 240px;
    gap: 20px;
    align-items: start;
  }
  svg {
    width: 100%;
    height: auto;
    touch-action: none;
    user-select: none;
    background: var(--bg-raised);
    border: 1px solid var(--border);
    border-radius: var(--radius-sm);
  }
  .grid {
    stroke: var(--border);
    stroke-width: 1;
  }
  .axis {
    fill: var(--fg-muted);
    font-size: 11px;
  }
  .diag {
    stroke: var(--fg-muted);
    stroke-dasharray: 3 4;
    opacity: 0.5;
  }
  .fill {
    fill: color-mix(in srgb, var(--accent) 12%, transparent);
  }
  .line {
    fill: none;
    stroke: var(--accent);
    stroke-width: 2;
    stroke-linejoin: round;
  }
  .pt {
    cursor: grab;
    outline: none;
  }
  .pt .hit {
    fill: transparent;
  }
  .pt .dot {
    fill: var(--bg-raised);
    stroke: var(--accent);
    stroke-width: 2;
  }
  .pt:hover .dot,
  .pt.active .dot {
    fill: var(--accent);
  }
  .pt:focus-visible .dot {
    stroke: var(--fg);
  }
  .side {
    display: flex;
    flex-direction: column;
    gap: 14px;
  }
  .readout {
    border-collapse: collapse;
    font-size: 12px;
  }
  .readout th {
    text-align: left;
    font-weight: 500;
    color: var(--fg-muted);
    padding: 0 8px 4px 0;
  }
  .readout td {
    padding: 3px 8px 3px 0;
  }
  .readout tr.active td {
    color: var(--accent);
  }
  .presets {
    display: flex;
    flex-direction: column;
    gap: 6px;
    font-size: 12px;
  }
  .presets .btn {
    padding: 4px 10px;
    font-size: 12px;
  }
  .hint {
    margin: 0;
    font-size: 12px;
  }
</style>
