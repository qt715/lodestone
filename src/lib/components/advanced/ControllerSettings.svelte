<script lang="ts">
  import { GC_MASK_TYPING, GC_MASK_XINPUT } from '../../protocol/analog';
  import { controller } from './controller.svelte';
  import CurveEditor from './CurveEditor.svelte';

  /** Mode at load time: XInput vs DirectInput is chosen in the USB descriptors when the keyboard enumerates. */
  let loadedXinput = $state<boolean | null>(null);
  $effect(() => {
    if (loadedXinput === null && controller.mode !== null) loadedXinput = controller.xinput;
  });

  const typing = $derived(((controller.mode ?? 0) & GC_MASK_TYPING) !== 0);

  function setXinput(on: boolean) {
    if (controller.mode === null || on === controller.xinput) return;
    void controller.setMode(on ? controller.mode | GC_MASK_XINPUT : controller.mode & ~GC_MASK_XINPUT);
  }

  function setTyping(on: boolean) {
    if (controller.mode === null) return;
    void controller.setMode(on ? controller.mode | GC_MASK_TYPING : controller.mode & ~GC_MASK_TYPING);
  }
</script>

<section class="card">
  <h2>Game controller</h2>
  {#if controller.mode === null}
    <p class="muted">Could not read the game controller settings.</p>
  {:else}
    <div class="settings">
      <div class="field">
        Output
        <div class="seg" role="group" aria-label="Controller output">
          <button aria-pressed={controller.xinput} onclick={() => setXinput(true)}>XInput</button>
          <button aria-pressed={!controller.xinput} onclick={() => setXinput(false)}>DirectInput</button>
        </div>
      </div>
      <p class="explain muted">
        {#if controller.xinput}
          Shows up as an Xbox controller: two sticks, analog triggers, 15 buttons. Best supported by games on Windows.
        {:else}
          A generic HID joystick: six axes and 16 buttons. Works everywhere, but games may need manual binding.
        {/if}
        {#if loadedXinput !== null && loadedXinput !== controller.xinput}
          <span class="warn">Unplug and replug the USB cable to switch; the keyboard picks its controller type when it connects.</span>
        {/if}
      </p>
      <label class="toggle">
        <input type="checkbox" checked={typing} onchange={(e) => setTyping(e.currentTarget.checked)} />
        <span>
          <strong>Keep typing</strong>
          <span class="muted">
            Gamepad keys also send their keymap keycode once pressed past their actuation point. Off: they only drive the controller.
          </span>
        </span>
      </label>
    </div>
  {/if}

  <h3>Analog curve</h3>
  {#if controller.curve}
    <CurveEditor points={controller.curve} oncommit={(p) => controller.setCurve(p)} />
  {:else}
    <p class="muted">Could not read the analog curve.</p>
  {/if}
</section>

<style>
  h2,
  h3 {
    margin: 0;
  }
  .settings {
    display: grid;
    grid-template-columns: auto minmax(0, 1fr);
    gap: 12px 20px;
    align-items: start;
  }
  .explain {
    margin: 18px 0 0;
    font-size: 13px;
    max-width: 62ch;
  }
  .warn {
    display: block;
    margin-top: 4px;
    color: var(--warning);
  }
  .toggle {
    grid-column: 1 / -1;
    display: flex;
    gap: 10px;
    align-items: flex-start;
    font-size: 13px;
    cursor: pointer;
  }
  .toggle input {
    margin-top: 3px;
    accent-color: var(--accent);
  }
  .toggle span span {
    display: block;
  }
</style>
