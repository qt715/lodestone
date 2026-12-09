<script lang="ts" module>
  export interface GraphSample {
    at: number;
    /** 0.1 mm */
    travel: number;
    /** As reported by the keyboard. */
    pressed: boolean;
    /** Thresholds from TriggerModel, 0.1 mm. */
    press?: number;
    release?: number;
    /** True when the transition from the previous sample crosses skipped stream reports. */
    gap?: boolean;
  }
</script>

<script lang="ts">
  import { FULL_TRAVEL } from '../../protocol/analog';

  interface Props {
    /** Oldest first; the component reads it every frame, so callers push into it in place. */
    samples: GraphSample[];
    /** 0.1 mm; undefined for keys in an advanced mode. */
    actuation?: number;
    /** Seconds of history shown. */
    window?: number;
  }

  let { samples, actuation, window = 5 }: Props = $props();

  let canvas = $state<HTMLCanvasElement>();
  let width = $state(0);
  const HEIGHT = 220;

  $effect(() => {
    const el = canvas;
    if (!el || width === 0) return;
    const ctx = el.getContext('2d');
    if (!ctx) return;
    const dpr = devicePixelRatio || 1;
    el.width = Math.round(width * dpr);
    el.height = Math.round(HEIGHT * dpr);
    const css = getComputedStyle(el);
    const color = (name: string) => css.getPropertyValue(name).trim();
    const palette = {
      grid: color('--border'),
      muted: color('--fg-muted'),
      accent: color('--accent'),
      line: color('--travel-1'),
      pressed: color('--success'),
      press: color('--travel-2'),
      release: color('--travel-0'),
    };
    const act = actuation;
    let frame = 0;

    const draw = () => {
      frame = requestAnimationFrame(draw);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, width, HEIGHT);
      const top = 10;
      const left = 34;
      const plotW = width - left - 8;
      const plotH = HEIGHT - top - 20;
      const y = (t: number) => top + (plotH * t) / FULL_TRAVEL;
      const now = performance.now();
      const x = (at: number) => left + plotW * (1 - (now - at) / (window * 1000));

      ctx.font = '10px ui-monospace, monospace';
      ctx.textAlign = 'right';
      ctx.textBaseline = 'middle';
      for (let mm = 0; mm <= 4; mm++) {
        ctx.strokeStyle = palette.grid;
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.moveTo(left, Math.round(y(mm * 10)) + 0.5);
        ctx.lineTo(left + plotW, Math.round(y(mm * 10)) + 0.5);
        ctx.stroke();
        ctx.fillStyle = palette.muted;
        ctx.fillText(`${mm}.0`, left - 6, y(mm * 10));
      }
      ctx.textAlign = 'left';
      ctx.fillText(`−${window} s`, left, HEIGHT - 6);
      ctx.textAlign = 'right';
      ctx.fillText('now', left + plotW, HEIGHT - 6);

      // First sample still on screen (one earlier, so the line enters from the left edge).
      let first = samples.length;
      while (first > 0 && now - samples[first - 1].at <= window * 1000) first--;
      first = Math.max(0, first - 1);
      const end = samples.length;
      const xEnd = (i: number) => (i + 1 < end ? x(samples[i + 1].at) : x(now));
      ctx.save();
      ctx.beginPath();
      ctx.rect(left, top - 2, plotW, plotH + 4);
      ctx.clip();

      // Pressed spans as reported by the keyboard.
      ctx.fillStyle = palette.pressed;
      ctx.globalAlpha = 0.14;
      for (let i = first; i < end; i++) {
        if (!samples[i].pressed) continue;
        const x0 = x(samples[i].at);
        ctx.fillRect(x0, top, Math.max(0, xEnd(i) - x0), plotH);
      }
      ctx.globalAlpha = 1;

      if (act !== undefined) {
        ctx.strokeStyle = palette.accent;
        ctx.setLineDash([5, 4]);
        ctx.lineWidth = 1.5;
        ctx.beginPath();
        ctx.moveTo(left, y(act));
        ctx.lineTo(left + plotW, y(act));
        ctx.stroke();
        ctx.setLineDash([]);
      }

      // Dynamic thresholds as step lines: where the key would release (while pressed) or press again.
      const steps = (key: 'press' | 'release', stroke: string) => {
        ctx.strokeStyle = stroke;
        ctx.lineWidth = 1.5;
        ctx.beginPath();
        let open = false;
        for (let i = first; i < end; i++) {
          const v = samples[i][key];
          if (v === undefined) {
            open = false;
            continue;
          }
          const x0 = x(samples[i].at);
          if (open) ctx.lineTo(x0, y(v));
          else ctx.moveTo(x0, y(v));
          ctx.lineTo(xEnd(i), y(v));
          open = true;
        }
        ctx.stroke();
      };
      steps('release', palette.release);
      steps('press', palette.press);

      ctx.strokeStyle = palette.line;
      ctx.lineWidth = 2;
      ctx.lineJoin = 'round';
      let hasGaps = false;
      ctx.beginPath();
      for (let i = first; i < end; i++) {
        const s = samples[i];
        if (i === first || s.gap) {
          if (i > first && s.gap) hasGaps = true;
          ctx.moveTo(x(s.at), y(s.travel));
        } else {
          ctx.lineTo(x(s.at), y(s.travel));
        }
      }
      ctx.stroke();

      if (hasGaps) {
        ctx.setLineDash([4, 4]);
        ctx.lineWidth = 1.5;
        ctx.globalAlpha = 0.55;
        ctx.beginPath();
        for (let i = first + 1; i < end; i++) {
          const s = samples[i];
          if (!s.gap) continue;
          ctx.moveTo(x(samples[i - 1].at), y(samples[i - 1].travel));
          ctx.lineTo(x(s.at), y(s.travel));
        }
        ctx.stroke();
        ctx.setLineDash([]);
        ctx.globalAlpha = 1;
      }
      ctx.restore();
    };
    draw();
    return () => cancelAnimationFrame(frame);
  });
</script>

<div class="graph" bind:clientWidth={width}>
  <canvas bind:this={canvas} style:height="{HEIGHT}px" aria-label="Travel over the last {window} seconds"></canvas>
</div>

<style>
  .graph {
    width: 100%;
  }
  canvas {
    display: block;
    width: 100%;
    border-radius: var(--radius-sm);
    background: var(--bg-raised);
  }
</style>
