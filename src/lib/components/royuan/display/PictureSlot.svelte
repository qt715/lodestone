<script lang="ts">
  import { attempt } from '../../../state/toast.svelte';
  import { pictureRect, quantizePicture, type FitMode } from './picture';

  interface Props {
    slot: number;
    width: number;
    height: number;
    current: string | undefined;
    busy: boolean;
    progress: number | undefined;
    onupload: (canvas: HTMLCanvasElement) => Promise<void>;
  }

  let fileInput: HTMLInputElement;
  let { slot, width, height, current, busy, progress, onupload }: Props = $props();
  let canvas: HTMLCanvasElement | undefined = $state();
  let source: HTMLImageElement | undefined = $state.raw();
  let filename = $state('');
  let loading = $state(false);
  let mode = $state<FitMode>('fit');
  let background = $state('#000000');
  let positionX = $state(50);
  let positionY = $state(50);
  let confirming = $state(false);
  const panX = $derived(source && source.naturalWidth * height > source.naturalHeight * width);
  const panY = $derived(source && source.naturalWidth * height < source.naturalHeight * width);

  async function chooseImage(input: HTMLInputElement) {
    const file = input.files?.[0];
    input.value = '';
    if (!file) return;
    loading = true;
    const image = await attempt('Open image', async () => {
      const img = new Image();
      const url = URL.createObjectURL(file);
      try {
        img.src = url;
        await img.decode();
        return img;
      } finally {
        URL.revokeObjectURL(url);
      }
    });
    if (image) {
      source = image;
      filename = file.name;
      positionX = positionY = 50;
    }
    loading = false;
  }

  $effect(() => {
    if (!canvas || !source) return;
    const ctx = canvas.getContext('2d', { alpha: false, willReadFrequently: true })!;
    const rect = pictureRect(source.naturalWidth, source.naturalHeight, width, height, mode, positionX, positionY);
    ctx.fillStyle = mode === 'fit' ? background : '#000000';
    ctx.fillRect(0, 0, width, height);
    ctx.imageSmoothingQuality = 'high';
    // Canvas draws the default image (the first GIF frame), not the animation's playhead.
    ctx.drawImage(source, rect.x, rect.y, rect.width, rect.height);
    const frame = ctx.getImageData(0, 0, width, height);
    quantizePicture(frame.data);
    ctx.putImageData(frame, 0, 0);
  });

  async function upload() {
    if (busy || !canvas || !source || !confirming) return;
    confirming = false;
    await onupload(canvas);
  }
</script>

<section class="card" aria-label={`Picture slot ${slot + 1}`}>
  <h2>Slot {slot + 1}</h2>
  <div class="pictures" style:--preview-width={`${width * 2}px`} style:--preview-ratio={`${width} / ${height}`}>
    <div class="stack">
      <h3>Current picture</h3>
      {#if current}
        <img class="screen" src={current} alt={`Last uploaded picture in slot ${slot + 1}`} />
        <p class="muted small">Last uploaded by Lodestone</p>
      {:else}
        <div class="screen unknown muted">Unknown (set on the keyboard or by another app)</div>
      {/if}
    </div>
    <div class="stack">
      <h3>New picture</h3>
      {#if source}
        <canvas class="screen" {width} {height} bind:this={canvas} aria-label={`RGB565 preview for slot ${slot + 1}`}></canvas>
      {/if}
      <div class="row">
        <button class="btn" disabled={busy || confirming || loading} onclick={() => fileInput.click()}>
          {loading ? 'Opening image…' : 'Choose image…'}
        </button>
        <input bind:this={fileInput} type="file" accept="image/*" hidden onchange={(e) => chooseImage(e.currentTarget)} />
        {#if filename}<span class="filename muted small" title={filename}>{filename}</span>{/if}
      </div>
      {#if source}
        <div class="fit-controls">
          <label class="field">
            Sizing
            <select bind:value={mode} disabled={busy || confirming || loading}>
              <option value="fit">Fit</option>
              <option value="fill">Fill</option>
              <option value="stretch">Stretch</option>
            </select>
          </label>
          {#if mode === 'fit'}
            <label class="field">
              Background color
              <input type="color" bind:value={background} disabled={busy || confirming || loading} />
            </label>
          {:else if mode === 'fill'}
            {#if panX}
              <label class="field">
                Horizontal position
                <input type="range" min="0" max="100" bind:value={positionX} disabled={busy || confirming || loading} />
              </label>
            {:else if panY}
              <label class="field">
                Vertical position
                <input type="range" min="0" max="100" bind:value={positionY} disabled={busy || confirming || loading} />
              </label>
            {/if}
          {/if}
        </div>
      {/if}
      {#if confirming}
        <div class="confirmation">
          <p>The board cannot send pictures back, so what is in this slot now will be lost.</p>
          <div class="row">
            <button type="button" class="btn primary" disabled={busy} onclick={upload}>Replace picture</button>
            <button type="button" class="btn" onclick={() => (confirming = false)}>Cancel</button>
          </div>
        </div>
      {:else}
        <button type="button" class="btn primary upload" disabled={busy || loading || !source} onclick={() => (confirming = true)}>
          Upload picture
        </button>
      {/if}
      {#if progress !== undefined}
        <div class="stack" role="status">
          <progress max="1" value={progress} aria-label={`Slot ${slot + 1} upload progress`}></progress>
          <span class="muted small">
            {progress === 0 ? 'Preparing display…' : progress === 1 ? 'Saving to display…' : `Uploading… ${Math.floor(progress * 100)}%`}
          </span>
        </div>
      {/if}
    </div>
  </div>
</section>

<style>
  .pictures {
    display: grid;
    grid-template-columns: minmax(0, var(--preview-width)) minmax(0, 1fr);
    gap: 18px 24px;
    align-items: start;
  }
  .stack {
    display: grid;
    min-width: 0;
    gap: 8px;
  }
  h3 {
    font-size: 13px;
    font-weight: 500;
    color: var(--fg-muted);
    margin: 0;
  }
  .screen {
    width: var(--preview-width);
    max-width: 100%;
    aspect-ratio: var(--preview-ratio);
    height: auto;
    image-rendering: pixelated;
    outline: 1px solid var(--border);
    border-radius: var(--radius-sm);
    display: block;
  }
  .unknown {
    display: grid;
    text-align: center;
    place-content: center;
    padding: 12px;
    background: var(--bg-raised);
    font-size: 13px;
  }
  .small {
    font-size: 12px;
    margin: 0;
  }
  .fit-controls {
    display: grid;
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: 8px 12px;
    align-items: start;
  }
  input[type='color'] {
    width: 100%;
    height: var(--control-h);
    padding: 2px;
    border: 1px solid var(--border);
    border-radius: var(--radius-sm);
    background: var(--bg-raised);
  }
  .filename {
    overflow-wrap: anywhere;
    min-width: 0;
  }
  .upload {
    justify-self: start;
  }
  .confirmation {
    display: grid;
    gap: 8px;
    font-size: 13px;
    color: var(--danger);
  }
  .confirmation p {
    margin: 0;
  }
  progress {
    width: 100%;
    accent-color: var(--accent);
  }
  @media (max-width: 850px) {
    .pictures {
      grid-template-columns: minmax(0, 1fr);
    }
  }
</style>
