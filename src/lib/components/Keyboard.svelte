<script lang="ts">
  import type { Snippet } from 'svelte';
  import { keyId, type KeyboardDefinition, type LayoutKey } from '../device/layout';
  import { KEY_GAP, keyAt, keysInRect, rectFrom, type Point } from './keyboard/geometry';
  import { indexByKeycode, isModifierCode, keysForCode, PressGesture } from './keyboard/physical';
  import { pressToSelect } from './keyboard/prefs.svelte';
  import { combine, selectAll, type Combine } from './keyboard/selection';

  interface Props {
    definition: KeyboardDefinition;
    /** Selected key ids (`"row,col"`). */
    selected?: Set<string>;
    /**
     * none: display only; single: one key; multi: click, drag across keys, drag a box from empty space,
     * Ctrl/Cmd-click to toggle, Shift-click to add, Ctrl/Cmd+A for all, Esc to clear.
     */
    mode?: 'none' | 'single' | 'multi';
    /** Content drawn inside each keycap: the first element sits top-left, the rest along the bottom. */
    keycap?: Snippet<[LayoutKey]>;
    /** Extra inline style per key, e.g. `--cap-fill: ...` for heatmaps. */
    keyStyle?: (key: LayoutKey) => string | undefined;
    /** Extra class names per key; `pressed` draws the built-in pressed outline. */
    keyClass?: (key: LayoutKey) => string | undefined;
    onselectionchange?: (selected: Set<string>) => void;
    /** Largest key unit in px; the board scales down to fit its container. */
    maxUnit?: number;
    /** Smallest key unit in px; narrower containers scroll the board sideways instead. */
    minUnit?: number;
    /**
     * Base-layer QMK keycode of a key. When given (and mode is not none), pressing keys on a physical
     * keyboard selects the keys that type them.
     */
    keycodeOf?: (key: LayoutKey) => number | undefined;
    /** Per-key details shown while a key is hovered or keyboard-focused. */
    tooltip?: Snippet<[LayoutKey]>;
  }

  let {
    definition,
    selected = $bindable(new Set<string>()),
    mode = 'none',
    keycap,
    keyStyle,
    keyClass,
    onselectionchange,
    maxUnit = 58,
    minUnit = 34,
    keycodeOf,
    tooltip,
  }: Props = $props();

  const uid = $props.id();
  // Room around the board for selection rings and cap shadows, which the scroll container would clip.
  const PAD = 4;
  let viewportWidth = $state(0);
  const unit = $derived(Math.max(minUnit, Math.min(maxUnit, (viewportWidth - 2 * PAD) / definition.width)));
  let board = $state<HTMLElement>();

  function commit(next: Set<string>) {
    selected = next;
    onselectionchange?.(next);
  }

  // ---- Pointer: click, drag-paint across keys, marquee from empty space ----

  type Drag =
    | { kind: 'paint'; pointer: number }
    | { kind: 'marquee'; pointer: number; start: Point; current: Point; base: Set<string>; how: Combine; moved: boolean };
  let drag = $state<Drag>();

  function toUnits(event: PointerEvent): Point {
    const rect = board!.getBoundingClientRect();
    return [(event.clientX - rect.left) / unit + definition.minX, (event.clientY - rect.top) / unit + definition.minY];
  }

  function select(id: string, event: { ctrlKey: boolean; metaKey: boolean; shiftKey: boolean }): 'paint' | undefined {
    if (mode === 'single') return void commit(new Set([id]));
    if (event.ctrlKey || event.metaKey) return void commit(combine(selected, [id], 'toggle'));
    commit(event.shiftKey ? combine(selected, [id], 'add') : new Set([id]));
    return 'paint';
  }

  function pointerdown(event: PointerEvent) {
    hideTip();
    if (mode === 'none' || event.button !== 0 || !board) return;
    const id = (event.target as Element).closest<HTMLElement>('.key')?.dataset.key;
    if (id !== undefined) {
      if (select(id, event) === 'paint') {
        drag = { kind: 'paint', pointer: event.pointerId };
        board.setPointerCapture(event.pointerId);
      }
      return;
    }
    if (mode !== 'multi') return;
    board.focus({ preventScroll: true });
    const start = toUnits(event);
    const how: Combine = event.ctrlKey || event.metaKey ? 'toggle' : event.shiftKey ? 'add' : 'replace';
    drag = { kind: 'marquee', pointer: event.pointerId, start, current: start, base: new Set(selected), how, moved: false };
    board.setPointerCapture(event.pointerId);
  }

  function pointermove(event: PointerEvent) {
    if (!drag || event.pointerId !== drag.pointer) return;
    const point = toUnits(event);
    if (drag.kind === 'paint') {
      const key = keyAt(definition.keys, point);
      if (key && !selected.has(keyId(key))) commit(combine(selected, [keyId(key)], 'add'));
      return;
    }
    drag.current = point;
    // A few pixels of jitter on a click should not draw a box.
    drag.moved ||= Math.hypot(point[0] - drag.start[0], point[1] - drag.start[1]) * unit > 4;
    if (!drag.moved) return;
    const hits = keysInRect(definition.keys, rectFrom(drag.start, point)).map(keyId);
    const next = combine(drag.base, hits, drag.how);
    // Boxes fire on every pointer move; only report real changes (clicks always report, so a
    // panel can re-apply a brush to the key already selected).
    if (next.size !== selected.size || [...next].some((id) => !selected.has(id))) commit(next);
  }

  function pointerup(event: PointerEvent) {
    if (!drag || event.pointerId !== drag.pointer) return;
    if (drag.kind === 'marquee' && !drag.moved && drag.how === 'replace' && selected.size) commit(new Set());
    drag = undefined;
  }

  const marquee = $derived(drag?.kind === 'marquee' && drag.moved ? rectFrom(drag.start, drag.current) : undefined);

  // ---- Physical keys: pressing a key on a real keyboard selects the keys that type it ----

  const index = $derived(keycodeOf ? indexByKeycode(definition.keys, keycodeOf) : new Map<number, string[]>());
  const physical = $derived(mode !== 'none' && index.size > 0 && pressToSelect.enabled);
  const gesture = new PressGesture();
  // Navigation keys keep their job (moving between and pressing controls) while someone is
  // driving the page from the keyboard; after a click they select the keys they name instead.
  let modality: 'pointer' | 'keyboard' = 'pointer';
  const navigation: Readonly<Record<string, true>> = {
    Enter: true,
    NumpadEnter: true,
    Space: true,
    ArrowUp: true,
    ArrowDown: true,
    ArrowLeft: true,
    ArrowRight: true,
    Home: true,
    End: true,
    PageUp: true,
    PageDown: true,
  };
  let struck = $state(new Set<string>());
  let strikeTimer: ReturnType<typeof setTimeout> | undefined;

  function typesText(target: EventTarget | null): boolean {
    if (!(target instanceof HTMLElement)) return false;
    if (target.isContentEditable || target instanceof HTMLTextAreaElement || target instanceof HTMLSelectElement) return true;
    return target instanceof HTMLInputElement && !['checkbox', 'radio', 'button', 'submit', 'reset', 'color', 'file'].includes(target.type);
  }

  /** Focus is on nothing in particular, or on this board. */
  function focusIsHere(): boolean {
    const active = document.activeElement;
    return !active || active === document.body || !!board?.contains(active);
  }

  function apply(ids: string[], how: 'replace' | 'add') {
    commit(mode === 'single' ? new Set([ids[0]]) : combine(selected, ids, how));
    struck = new Set(ids);
    clearTimeout(strikeTimer);
    strikeTimer = setTimeout(() => (struck = new Set()), 160);
    // A key focused by an earlier click would now show a focus ring that reads as a selection;
    // the board itself keeps focus so Ctrl/Cmd+A and Esc still apply.
    if (board && document.activeElement !== board && board.contains(document.activeElement)) board.focus({ preventScroll: true });
  }

  function keydown(event: KeyboardEvent) {
    if (event.code === 'Tab') {
      modality = 'keyboard';
      gesture.cancel();
      return;
    }
    if (mode === 'none' || event.defaultPrevented || event.isComposing || typesText(event.target)) return;
    const shortcut = event.ctrlKey || event.metaKey;
    if (
      mode === 'multi' &&
      shortcut &&
      !event.altKey &&
      !event.shiftKey &&
      event.code === 'KeyA' &&
      board?.contains(document.activeElement)
    ) {
      event.preventDefault();
      gesture.cancel();
      return commit(selectAll(definition.keys));
    }
    if (mode === 'multi' && event.code === 'Escape' && selected.size && focusIsHere()) {
      event.preventDefault();
      return commit(new Set());
    }
    if (!physical) return;
    if (isModifierCode(event.code)) {
      if (!event.repeat) gesture.modifierDown(event.code);
      return;
    }
    if (shortcut || event.altKey) return gesture.cancel();
    if (navigation[event.code] && modality === 'keyboard' && !focusIsHere()) return;
    const ids = keysForCode(index, event.code);
    if (!ids.length) return;
    event.preventDefault();
    if (!event.repeat) apply(ids, gesture.press(event.code, event.timeStamp, event.shiftKey));
  }

  function keyup(event: KeyboardEvent) {
    gesture.release(event.code);
    if (!physical || !isModifierCode(event.code)) return;
    const how = gesture.modifierUp(event.code, event.timeStamp);
    const ids = how && !typesText(event.target) ? keysForCode(index, event.code) : [];
    if (!how || !ids.length) return;
    event.preventDefault();
    apply(ids, how);
  }

  function keyButtonKeydown(event: KeyboardEvent, key: LayoutKey) {
    if (mode === 'none' || (event.key !== 'Enter' && event.key !== ' ')) return;
    // After a click, Enter and Space are keys to select by pressing them (see keydown).
    if (physical && modality === 'pointer') return;
    event.preventDefault();
    select(keyId(key), event);
  }

  // ---- Tooltip ----

  let tip = $state<{ key: LayoutKey; anchor: DOMRect }>();
  let tipElement = $state<HTMLElement>();
  let tipTimer: ReturnType<typeof setTimeout> | undefined;

  function showTip(key: LayoutKey, element: HTMLElement, delay: number) {
    if (!tooltip || drag) return;
    clearTimeout(tipTimer);
    tipTimer = setTimeout(() => (tip = { key, anchor: element.getBoundingClientRect() }), delay);
  }

  function hideTip() {
    clearTimeout(tipTimer);
    tip = undefined;
  }

  $effect(() => {
    const element = tipElement;
    if (!tip || !element) return;
    if (!element.matches(':popover-open')) element.showPopover();
    const { anchor } = tip;
    const margin = 8;
    const { offsetWidth: w, offsetHeight: h } = element;
    const above = anchor.top - h - 6;
    const top = above >= margin ? above : Math.min(anchor.bottom + 6, innerHeight - h - margin);
    const left = Math.min(Math.max(anchor.left + anchor.width / 2 - w / 2, margin), innerWidth - w - margin);
    element.style.left = `${Math.max(left, margin)}px`;
    element.style.top = `${Math.max(top, margin)}px`;
  });

  $effect(() => () => {
    clearTimeout(tipTimer);
    clearTimeout(strikeTimer);
  });
</script>

<svelte:window
  onkeydown={keydown}
  onkeyup={keyup}
  onblur={() => gesture.reset()}
  onpointerdowncapture={() => {
    modality = 'pointer';
    gesture.cancel();
  }}
  onscrollcapture={hideTip}
/>

<div class="keyboard">
  <div class="viewport" bind:clientWidth={viewportWidth} style:padding="{PAD}px">
    <div
      class="board"
      class:marqueeing={!!marquee}
      bind:this={board}
      role="group"
      aria-label="{definition.name} keys"
      tabindex="-1"
      style:width="{definition.width * unit}px"
      style:height="{definition.height * unit}px"
      style:--u="{unit}px"
      onpointerdown={pointerdown}
      onpointermove={pointermove}
      onpointerup={pointerup}
      onpointercancel={pointerup}
    >
      {#each definition.keys as key (keyId(key))}
        {@const id = keyId(key)}
        <button
          type="button"
          class="key {keyClass?.(key) ?? ''}"
          class:selected={selected.has(id)}
          class:interactive={mode !== 'none'}
          class:mod={key.color !== '#cccccc'}
          class:encoder={key.encoder !== undefined}
          class:struck={struck.has(id)}
          data-key={id}
          style:left="{(key.x - definition.minX + KEY_GAP / 2) * unit}px"
          style:top="{(key.y - definition.minY + KEY_GAP / 2) * unit}px"
          style:width="{(key.w - KEY_GAP) * unit}px"
          style:height="{(key.h - KEY_GAP) * unit}px"
          style:transform={key.r ? `rotate(${key.r}deg)` : undefined}
          style:transform-origin={key.r
            ? `${(key.rx - key.x - KEY_GAP / 2) * unit}px ${(key.ry - key.y - KEY_GAP / 2) * unit}px`
            : undefined}
          style={keyStyle?.(key)}
          tabindex={mode === 'none' ? -1 : 0}
          aria-pressed={mode === 'none' ? undefined : selected.has(id)}
          aria-describedby={tip?.key === key ? `${uid}-tip` : undefined}
          onkeydown={(event) => keyButtonKeydown(event, key)}
          onpointerenter={(event) => event.pointerType !== 'touch' && showTip(key, event.currentTarget, 350)}
          onpointerleave={hideTip}
          onfocus={(event) => event.currentTarget.matches(':focus-visible') && showTip(key, event.currentTarget, 0)}
          onblur={hideTip}
        >
          {#if key.encoder !== undefined}
            <svg class="knob" viewBox="0 0 100 100" aria-hidden="true">
              <path d="M 21.7 21.7 A 40 40 0 0 1 78.3 21.7" />
              <path d="M 21.7 21.7 l 7.9 -1.4 M 21.7 21.7 l 1.4 -7.9 M 78.3 21.7 l -7.9 -1.4 M 78.3 21.7 l -1.4 -7.9" />
            </svg>
          {/if}
          <span class="face">
            {#if keycap}{@render keycap(key)}{/if}
          </span>
        </button>
      {/each}
      {#if marquee}
        <div
          class="marquee"
          style:left="{(marquee.x - definition.minX) * unit}px"
          style:top="{(marquee.y - definition.minY) * unit}px"
          style:width="{marquee.w * unit}px"
          style:height="{marquee.h * unit}px"
        ></div>
      {/if}
    </div>
  </div>

  {#if keycodeOf && mode !== 'none' && index.size}
    <div class="press-hint">
      <button
        type="button"
        class="chip toggle"
        role="switch"
        aria-checked={pressToSelect.enabled}
        title="Selects the keys that type what you press, while no text field has focus. Tab keeps moving focus; Esc clears a multi-key selection."
        onclick={() => pressToSelect.set(!pressToSelect.enabled)}
      >
        <span class="switch" aria-hidden="true"></span>
        Press keys on your keyboard to select them
      </button>
      {#if pressToSelect.enabled && mode === 'multi'}
        <span class="detail">Quick presses or Shift add to the selection · Esc clears</span>
      {/if}
    </div>
  {/if}

  {#if tooltip && tip}
    <div class="tip" id="{uid}-tip" role="tooltip" popover="manual" bind:this={tipElement}>
      {@render tooltip(tip.key)}
    </div>
  {/if}
</div>

<style>
  .keyboard {
    display: flex;
    flex-direction: column;
    gap: 8px;
    min-width: 0;
  }
  .viewport {
    overflow-x: auto;
    overflow-y: hidden;
  }
  .board {
    position: relative;
    user-select: none;
    touch-action: none;
    outline: none;
  }
  .board.marqueeing {
    cursor: crosshair;
  }
  .key {
    position: absolute;
    display: flex;
    padding: 0;
    overflow: hidden;
    border-radius: var(--cap-radius);
    border: 1px solid var(--cap-border, var(--cap-edge));
    background: var(--cap-sheen), var(--cap-fill, var(--cap));
    color: var(--cap-fg);
    box-shadow: var(--cap-shadow);
    font: inherit;
    font-size: clamp(9px, calc(var(--u) * 0.2), 12px);
    line-height: 1.15;
    text-align: left;
    cursor: default;
    transition:
      border-color var(--duration) var(--ease),
      translate var(--duration) var(--ease);
  }
  .key.mod {
    background: var(--cap-sheen), var(--cap-fill, var(--cap-mod));
  }
  /* Legends: the first element top-left, everything after it along the bottom edge. */
  .face {
    position: relative;
    display: flex;
    flex-direction: column;
    align-items: flex-start;
    gap: 1px;
    width: 100%;
    min-width: 0;
    padding: 0.32em 0.45em 0.4em;
  }
  .face > :global(:nth-child(2)) {
    margin-top: auto;
  }
  .key.interactive {
    cursor: pointer;
  }
  .key.interactive:hover {
    border-color: color-mix(in oklab, var(--cap-border, var(--cap-edge)), var(--fg) 40%);
  }
  .key:focus-visible {
    outline: 2px solid var(--focus-color);
    outline-offset: 2px;
    z-index: 1;
  }
  .key.selected {
    border-color: var(--accent);
    box-shadow:
      inset 0 0 0 1px var(--accent),
      0 0 0 2px color-mix(in srgb, var(--accent) 35%, transparent),
      var(--cap-shadow);
  }
  .key:global(.pressed) {
    border-color: var(--success);
    box-shadow:
      inset 0 0 0 1px var(--success),
      var(--cap-shadow);
    translate: 0 1px;
  }
  .key.struck {
    translate: 0 1px;
  }
  .key.encoder {
    border-radius: 50%;
  }
  .key.encoder .face {
    align-items: center;
    justify-content: center;
    text-align: center;
    padding: 24% 10% 8%;
  }
  .key.encoder .face > :global(:nth-child(2)) {
    margin-top: 0;
  }
  .knob {
    position: absolute;
    inset: 0;
    width: 100%;
    height: 100%;
    fill: none;
    stroke: var(--fg-muted);
    stroke-width: 3.5;
    stroke-linecap: round;
    stroke-linejoin: round;
    opacity: 0.6;
    pointer-events: none;
  }
  .marquee {
    position: absolute;
    border: 1px solid var(--accent);
    border-radius: 2px;
    background: color-mix(in srgb, var(--accent) 12%, transparent);
    pointer-events: none;
  }

  .press-hint {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 6px 10px;
    font-size: 12px;
  }
  .toggle {
    gap: 8px;
    padding: 3px 10px 3px 4px;
    background: transparent;
    font: inherit;
    font-size: 12px;
    cursor: pointer;
  }
  .toggle:hover {
    color: var(--fg);
    border-color: var(--fg-muted);
  }
  .switch {
    position: relative;
    width: 24px;
    height: 14px;
    border-radius: 999px;
    background: var(--border);
    transition: background-color var(--duration) var(--ease);
  }
  .switch::after {
    content: '';
    position: absolute;
    top: 2px;
    left: 2px;
    width: 10px;
    height: 10px;
    border-radius: 50%;
    background: var(--fg);
    transition: translate var(--duration) var(--ease);
  }
  .toggle[aria-checked='true'] {
    color: var(--fg);
  }
  .toggle[aria-checked='true'] .switch {
    background: var(--accent);
  }
  .toggle[aria-checked='true'] .switch::after {
    translate: 10px 0;
    background: var(--accent-fg);
  }
  .detail {
    color: var(--fg-muted);
  }

  .tip {
    position: fixed;
    inset: auto;
    margin: 0;
    max-width: min(320px, calc(100vw - 16px));
    padding: 7px 10px;
    border: 1px solid var(--border);
    border-radius: var(--radius-sm);
    background: var(--bg-raised);
    color: var(--fg);
    box-shadow: var(--shadow-popover);
    font-size: 12px;
    line-height: 1.4;
    pointer-events: none;
    overflow: visible;
  }
</style>
