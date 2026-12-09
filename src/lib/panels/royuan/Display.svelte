<script module lang="ts">
  import { pictureStorageKey } from '../../components/royuan/display/picture';
  import { picturePixels, PICTURE_MAX_BYTES } from '../../protocol/royuan';
  import { keyboard, type RoyuanSession } from '../../state/keyboard.svelte';
  import { run, toasts } from '../../state/toast.svelte';

  class Pictures {
    readonly screen;
    private readonly session: RoyuanSession;
    private readonly keys: string[];
    current = $state<(string | undefined)[]>([]);
    uploading = $state<number>();
    progress = $state(0);

    constructor(session: RoyuanSession) {
      this.session = session;
      this.screen = session.model.screen!;
      this.keys = Array.from({ length: this.screen.slots }, (_, slot) => pictureStorageKey(session.deviceId, slot, !!keyboard.royuanMock));
      this.current = this.keys.map((key) => {
        try {
          return localStorage.getItem(key) ?? undefined;
        } catch {
          return undefined;
        }
      });
    }

    async upload(slot: number, canvas: HTMLCanvasElement): Promise<void> {
      if (this.uploading !== undefined || keyboard.royuan !== this.session) return;
      const { width, height } = this.screen;
      if (width * height * 2 > PICTURE_MAX_BYTES) {
        toasts.push('Picture is too large for the keyboard display.', 'error');
        return;
      }
      this.uploading = slot;
      this.progress = 0;
      try {
        await run(`Upload picture to slot ${slot + 1}`, async () => {
          const rgba = canvas.getContext('2d')!.getImageData(0, 0, width, height);
          const pixels = picturePixels(rgba.data, width, height);
          const png = canvas.toDataURL('image/png');
          await this.session.operation(async () => {
            if (keyboard.royuan !== this.session) return;
            // An interrupted upload may overwrite the slot before it fails; the old cached image is no longer reliable.
            this.current[slot] = undefined;
            try {
              localStorage.removeItem(this.keys[slot]);
            } catch {
              // Upload still works when browser storage is unavailable.
            }
            await this.session.api.uploadPicture(slot, pixels, width, height, (done, total) => (this.progress = done / total));
            this.current[slot] = png;
            try {
              localStorage.setItem(this.keys[slot], png);
            } catch {
              toasts.push('Picture uploaded, but browser storage could not remember it.', 'error');
              return;
            }
            toasts.push(`Picture uploaded to slot ${slot + 1}.`, 'success');
          });
        });
      } finally {
        this.uploading = undefined;
      }
    }
  }

  // Keep the upload and its progress attached to the connection, even if the user switches panels.
  const sessions = new WeakMap<RoyuanSession, Pictures>();
  function picturesFor(session: RoyuanSession): Pictures {
    let pictures = sessions.get(session);
    if (!pictures) sessions.set(session, (pictures = new Pictures(session)));
    return pictures;
  }
</script>

<script lang="ts">
  import PictureSlot from '../../components/royuan/display/PictureSlot.svelte';

  const pictures = picturesFor(keyboard.royuan!);
  const { width, height, slots } = pictures.screen;
</script>

<section class="panel">
  <header>
    <h1>Display</h1>
    <span class="chip">{width} × {height} px · {slots} pictures</span>
  </header>
  <p class="muted description">
    Use the keyboard's Fn keys to choose which picture the screen shows. Uploads require the USB cable; keep it connected until the upload
    finishes. Pictures cannot be read back, so only the last pictures uploaded by Lodestone on this device ID are shown below. Animated
    images use their first frame.
  </p>
  {#each Array(slots) as _, slot (slot)}
    <PictureSlot
      {slot}
      {width}
      {height}
      current={pictures.current[slot]}
      busy={pictures.uploading !== undefined}
      progress={pictures.uploading === slot ? pictures.progress : undefined}
      onupload={(canvas) => pictures.upload(slot, canvas)}
    />
  {/each}
</section>

<style>
  .description {
    margin: 0;
    font-size: 13px;
  }
</style>
