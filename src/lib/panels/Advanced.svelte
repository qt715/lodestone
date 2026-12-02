<script lang="ts">
  import { onMount } from 'svelte';
  import Keyboard from '../components/Keyboard.svelte';
  import ControllerSettings from '../components/advanced/ControllerSettings.svelte';
  import DksEditor from '../components/advanced/DksEditor.svelte';
  import GamepadTarget from '../components/advanced/GamepadTarget.svelte';
  import ProfileSwitcher from '../components/advanced/ProfileSwitcher.svelte';
  import SocdPairs from '../components/advanced/SocdPairs.svelte';
  import { controller } from '../components/advanced/controller.svelte';
  import { gamepadTag, gamepadTarget, socdPairs } from '../components/advanced/model';
  import { legends } from '../components/he/legends.svelte';
  import { keyId, type LayoutKey } from '../device/layout';
  import { AdvancedMode, GAMEPAD_AXES, GAMEPAD_BUTTON_0, type MatrixPos } from '../protocol/analog';
  import { keyboard } from '../state/keyboard.svelte';
  import { profiles } from '../state/profiles.svelte';

  type Choice = 'none' | 'dks' | 'toggle' | 'gamepad';

  const MODE_OF: Record<number, Choice> = {
    [AdvancedMode.None]: 'none',
    [AdvancedMode.Dks]: 'dks',
    [AdvancedMode.Toggle]: 'toggle',
    [AdvancedMode.Gamepad]: 'gamepad',
  };
  const CHOICES: { id: Choice; label: string }[] = [
    { id: 'none', label: 'Normal' },
    { id: 'dks', label: 'Dynamic keystroke' },
    { id: 'toggle', label: 'Toggle' },
    { id: 'gamepad', label: 'Gamepad' },
  ];
  const MODE_COLOR: Record<Choice, string> = { none: '', dks: 'var(--accent)', toggle: 'var(--travel-1)', gamepad: 'var(--success)' };

  onMount(() => {
    void profiles.ensureLoaded();
    void controller.ensureLoaded();
    void legends.ensureLoaded();
  });

  const definition = $derived(keyboard.definition!);
  const index = $derived(profiles.editing);
  const profile = $derived(profiles.current);

  let selected = $state(new Set<string>());
  /** Mode picked for the selected key before the keyboard has it (DKS waits for its first keycode). */
  let pendingChoice = $state<Choice | null>(null);
  let socdPicking = $state<MatrixPos[] | null>(null);
  let socdHighlight = $state<number | null>(null);
  let socd = $state<ReturnType<typeof SocdPairs>>();
  let busy = $state(false);

  const selectedPos = $derived.by((): MatrixPos | null => {
    const [id] = selected;
    if (!id) return null;
    const [row, col] = id.split(',').map(Number);
    return { row, col };
  });
  const selectedCfg = $derived(selectedPos && profile ? profile.keys[selectedPos.row][selectedPos.col] : null);
  const storedChoice = $derived(selectedCfg ? (MODE_OF[selectedCfg.advanced] ?? 'none') : 'none');
  const choice = $derived(pendingChoice ?? storedChoice);

  const pairs = $derived(profile ? socdPairs(profile) : []);
  /** SOCD slots each key belongs to, numbered like the list (1-based slot). */
  const socdOf = $derived.by(() => {
    const m = new Map<string, number[]>();
    for (const p of pairs) for (const k of [p.key1, p.key2]) m.set(keyId(k), [...(m.get(keyId(k)) ?? []), p.slot]);
    return m;
  });
  const counts = $derived.by(() => {
    const c = { dks: 0, toggle: 0, gamepad: 0 };
    if (!profile) return c;
    for (const key of definition.keys) {
      const mode = MODE_OF[profile.keys[key.row][key.col].advanced];
      if (mode && mode !== 'none') c[mode]++;
    }
    return c;
  });

  function keyName(pos: MatrixPos): string {
    const key = definition.keys.find((k) => k.row === pos.row && k.col === pos.col);
    return (key && legends.label(key)) || `R${pos.row}C${pos.col}`;
  }

  let lastSelected = new Set<string>();

  function onSelection(next: Set<string>) {
    pendingChoice = null;
    if (socdPicking) {
      // While adding a SOCD pair the keyboard picks keys for it and the key editor keeps its key.
      const [id] = next;
      if (id) {
        const [row, col] = id.split(',').map(Number);
        void socd?.pick({ row, col });
      }
      selected = lastSelected;
      return;
    }
    lastSelected = next;
  }

  async function choose(next: Choice) {
    const analog = keyboard.analog;
    const pos = selectedPos;
    if (!analog || !pos || !profile || next === choice) return;
    const i = index;
    if (next === 'dks') {
      pendingChoice = 'dks';
      return;
    }
    pendingChoice = null;
    if (next === storedChoice) return;
    busy = true;
    if (next === 'none') await profiles.change(i, 'Resetting key mode', () => analog.clearAdvanced(i, pos));
    else if (next === 'toggle') await profiles.change(i, 'Setting toggle mode', () => analog.setToggle(i, pos));
    else await profiles.change(i, 'Mapping gamepad', () => analog.setGamepad(i, pos, firstFreeAxis()));
    busy = false;
  }

  /** New gamepad keys take the first half-axis nobody uses yet, else button 1. */
  function firstFreeAxis(): number {
    const used = new Set<number>();
    for (const row of profile!.keys) for (const k of row) if (k.advanced === AdvancedMode.Gamepad) used.add(k.advancedData);
    const axis = GAMEPAD_AXES.findIndex((_, t) => !used.has(t) && !gamepadTarget(t, controller.xinput).inactive);
    return axis >= 0 ? axis : GAMEPAD_BUTTON_0;
  }

  async function setGamepad(target: number) {
    const analog = keyboard.analog;
    const pos = selectedPos;
    if (!analog || !pos) return;
    const i = index;
    await profiles.change(i, 'Mapping gamepad', () => analog.setGamepad(i, pos, target));
  }

  function tagOf(key: LayoutKey): { text: string; mode: Choice } | null {
    const cfg = profile?.keys[key.row][key.col];
    if (!cfg) return null;
    switch (cfg.advanced) {
      case AdvancedMode.Dks:
        return { text: 'DKS', mode: 'dks' };
      case AdvancedMode.Toggle:
        return { text: 'TGL', mode: 'toggle' };
      case AdvancedMode.Gamepad:
        return { text: gamepadTag(cfg.advancedData, controller.xinput), mode: 'gamepad' };
      default:
        return null;
    }
  }

  function keyStyle(key: LayoutKey): string | undefined {
    const id = keyId(key);
    const styles: string[] = [];
    const tag = tagOf(key);
    if (tag)
      styles.push(`--cap-border: ${MODE_COLOR[tag.mode]}`, `--cap-fill: color-mix(in srgb, ${MODE_COLOR[tag.mode]} 16%, var(--cap))`);
    const slots = socdOf.get(id);
    if (socdHighlight !== null && slots?.includes(socdHighlight))
      styles.push('--cap-border: var(--travel-2)', '--cap-fill: color-mix(in srgb, var(--travel-2) 28%, var(--cap))');
    else if (socdPicking?.some((p) => keyId(p) === id))
      styles.push('--cap-border: var(--travel-2)', '--cap-fill: color-mix(in srgb, var(--travel-2) 28%, var(--cap))');
    return styles.join(';') || undefined;
  }
</script>

<svelte:window onkeydown={(e) => e.key === 'Escape' && socdPicking && (socdPicking = null)} />

<section class="panel">
  <header>
    <h1>Advanced keys</h1>
    {#if profiles.list.length}<ProfileSwitcher />{/if}
  </header>

  {#if !profile}
    <div class="card"><p class="muted">{profiles.loading ? 'Reading profiles…' : 'Profiles could not be read from the keyboard.'}</p></div>
  {:else}
    <div class="card board" class:picking={socdPicking}>
      <Keyboard {definition} mode="single" bind:selected onselectionchange={onSelection} {keyStyle} maxUnit={54}>
        {#snippet keycap(key)}
          {@const tag = tagOf(key)}
          {@const slots = socdOf.get(keyId(key))}
          <span class="legend">{legends.label(key)}</span>
          {#if tag}<span class="tag" style:color={MODE_COLOR[tag.mode]}>{tag.text}</span>{/if}
          {#if slots}<span class="socd-mark" title="SOCD pair">⇄</span>{/if}
        {/snippet}
      </Keyboard>
      <div class="legend-row">
        <span class="sw" style:--c={MODE_COLOR.dks}>Dynamic keystroke <b class="mono">{counts.dks}/{profile.dks.length}</b></span>
        <span class="sw" style:--c={MODE_COLOR.toggle}>Toggle <b class="mono">{counts.toggle}</b></span>
        <span class="sw" style:--c={MODE_COLOR.gamepad}>Gamepad <b class="mono">{counts.gamepad}</b></span>
        <span class="sw" style:--c="var(--travel-2)">⇄ Snap tap pair <b class="mono">{pairs.length}/{profile.socd.length}</b></span>
      </div>
    </div>

    <div class="columns">
      <section class="card editor">
        {#if !selectedPos || !selectedCfg}
          <h2>Key</h2>
          <p class="muted">Select a key to give it a dynamic keystroke, make it latch (toggle) or turn it into a gamepad axis or button.</p>
        {:else}
          <header class="editor-head">
            <h2>Key <span class="cap mono">{keyName(selectedPos)}</span></h2>
            <div class="seg" role="group" aria-label="Key mode" aria-busy={busy}>
              {#each CHOICES as c (c.id)}
                <button aria-pressed={choice === c.id} disabled={busy} onclick={() => choose(c.id)}>{c.label}</button>
              {/each}
            </div>
          </header>
          {#if choice === 'none'}
            <p class="muted">Types its keymap keycode at its actuation point, using the settings from Performance.</p>
          {:else if choice === 'toggle'}
            <p>
              Each press past the actuation point flips the key between <strong>held</strong> and <strong>released</strong>; letting go of
              the switch does not release it. Handy for walk/crouch toggles or holding a modifier.
            </p>
          {:else if choice === 'gamepad'}
            <GamepadTarget value={selectedCfg.advancedData} onchange={setGamepad} />
          {:else}
            {#key `${index}:${keyId(selectedPos)}`}
              <DksEditor profileIndex={index} pos={selectedPos} {profile} />
            {/key}
          {/if}
        {/if}
      </section>

      <SocdPairs bind:this={socd} profileIndex={index} {profile} bind:picking={socdPicking} bind:highlight={socdHighlight} {keyName} />
    </div>

    <ControllerSettings />
  {/if}
</section>

<style>
  .board.picking {
    border-color: var(--travel-2);
  }
  .legend {
    font-size: 11px;
    max-width: 100%;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .tag {
    font-size: 10px;
    font-weight: 700;
    letter-spacing: 0.02em;
  }
  .socd-mark {
    position: absolute;
    top: 2px;
    right: 4px;
    font-size: 10px;
    color: var(--travel-2);
  }
  .legend-row {
    display: flex;
    flex-wrap: wrap;
    gap: 6px 18px;
    font-size: 12px;
    color: var(--fg-muted);
  }
  .sw {
    display: inline-flex;
    align-items: center;
    gap: 6px;
  }
  .sw::before {
    content: '';
    width: 10px;
    height: 10px;
    border-radius: 3px;
    border: 1px solid var(--c);
    background: color-mix(in srgb, var(--c) 30%, transparent);
  }
  .sw b {
    color: var(--fg);
    font-weight: 500;
  }
  .columns {
    display: grid;
    grid-template-columns: minmax(0, 1fr) 340px;
    gap: 16px;
    align-items: start;
  }
  @media (max-width: 1200px) {
    .columns {
      grid-template-columns: minmax(0, 1fr);
    }
  }
  h2 {
    margin: 0;
  }
  .editor p {
    margin: 0;
  }
  .editor-head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    flex-wrap: wrap;
    gap: 10px;
  }
  .editor-head h2 {
    display: flex;
    align-items: center;
    gap: 8px;
  }
  .cap {
    padding: 2px 8px;
    font-size: 13px;
    font-weight: 500;
    border: 1px solid var(--cap-edge);
    border-radius: var(--cap-radius);
    background: var(--cap-sheen), var(--cap);
    box-shadow: var(--cap-shadow);
    color: var(--cap-fg);
  }
</style>
