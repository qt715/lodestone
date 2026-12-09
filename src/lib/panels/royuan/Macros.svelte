<script lang="ts">
  import { onMount } from 'svelte';
  import KeycodePicker from '../../components/KeycodePicker.svelte';
  import { clampInteger, isKeyboardUsage, KeyRecording, sameMacro } from '../../components/royuan/macros/recording';
  import { hex } from '../../hid/transport';
  import { keycodeLabel } from '../../keycodes';
  import { MACRO_SLOTS } from '../../protocol/royuan';
  import {
    decodeMacro,
    encodeMacro,
    macroSize,
    MACRO_CAPACITY,
    MAX_DELAY,
    MAX_MOVE_DELAY,
    MOUSE_BUTTONS,
    type Macro,
    type MacroEvent,
  } from '../../protocol/royuan-macros';
  import { keyboard } from '../../state/keyboard.svelte';
  import { attempt, toasts } from '../../state/toast.svelte';

  const session = keyboard.royuan!;
  const { api } = session;
  const keyActions = { down: 'Key down', up: 'Key up', tap: 'Tap key' } as const;
  type KeyAction = keyof typeof keyActions;
  const DEFAULT_DELAY = 20;
  let mounted = false;
  const active = () => mounted && keyboard.royuan === session;
  let slots = $state<(Macro | undefined)[]>(Array(MACRO_SLOTS).fill(undefined));
  let drafts = $state<Partial<Record<number, Macro>>>({});
  let slot = $state(0);
  let loading = $state(false);
  let saving = $state(false);
  let choosing = $state<number>();
  let pendingKey = $state<KeyAction>();
  let recorder = $state.raw<KeyRecording>();
  let recorded = $state.raw<MacroEvent[]>([]);
  let useFixedDelay = $state(false);
  let fixedDelay = $state(DEFAULT_DELAY);

  const current = $derived(drafts[slot] ?? slots[slot]);
  const actions = $derived(current ? (recorder ? [...current.events, ...recorded] : current.events) : []);
  const readCount = $derived(slots.filter(Boolean).length);
  const dirty = $derived(drafts[slot] !== undefined);
  const anyDirty = $derived(Object.keys(drafts).length > 0);
  const used = $derived(current ? macroSize({ repeat: current.repeat, events: actions }) : 0);
  const over = $derived(used > MACRO_CAPACITY);
  const editing = $derived(!saving && !recorder);
  const disconnectPicker = () => {
    choosing = undefined;
    pendingKey = undefined;
  };
  const labelUsage = (usage: number) => (isKeyboardUsage(usage) ? keycodeLabel(usage) : 'HID key');
  const delayMax = (event: MacroEvent) => (event.kind === 'move' ? MAX_MOVE_DELAY : MAX_DELAY);

  async function load(reload = false) {
    if (loading || saving || !active()) return;
    loading = true;
    if (reload) slots = Array(MACRO_SLOTS).fill(undefined);
    for (let i = 0; i < MACRO_SLOTS && active(); i++) {
      if (slots[i]) continue;
      const blob = await attempt(`Read macro M${i + 1}`, () => session.operation(async () => (active() ? api.readMacro(i) : undefined)));
      if (!active() || !blob) break;
      slots[i] = decodeMacro(blob);
    }
    if (active()) loading = false;
  }

  function edit(macro: Macro) {
    const saved = slots[slot];
    if (saved && sameMacro(saved, macro)) delete drafts[slot];
    else drafts[slot] = macro;
  }

  function selectSlot(index: number) {
    slot = index;
    disconnectPicker();
  }

  async function save() {
    if (!current || !dirty || !active() || saving || loading || over || recorder) return;
    const index = slot;
    const macro = $state.snapshot(current);
    disconnectPicker();
    saving = true;
    const actual = await attempt(`Save macro M${index + 1}`, () =>
      session.operation(async () => {
        if (keyboard.royuan !== session) return;
        await api.writeMacro(index, encodeMacro(macro));
        if (keyboard.royuan !== session) return;
        return decodeMacro(await api.readMacro(index));
      }),
    );
    if (!active()) return;
    if (actual) {
      slots[index] = actual;
      if (sameMacro(actual, macro)) delete drafts[index];
      else toasts.push(`Macro M${index + 1} differs from the saved draft. Retry to write the draft again.`, 'error');
    }
    saving = false;
  }

  function replaceActions(events: MacroEvent[]) {
    if (current) edit({ repeat: current.repeat, events });
  }

  function add(action: MacroEvent) {
    if (!current) return;
    disconnectPicker();
    replaceActions([...current.events, action]);
  }

  function chooseAction(action: KeyAction) {
    choosing = undefined;
    pendingKey = pendingKey === action ? undefined : action;
  }

  function addKey(usage: number, action: KeyAction) {
    if (!current) return;
    const first: MacroEvent = { kind: 'key', usage, pressed: action !== 'up', delay: DEFAULT_DELAY };
    replaceActions([...current.events, first, ...(action === 'tap' ? [{ ...first, pressed: false }] : [])]);
    pendingKey = undefined;
  }

  function update(index: number, event: MacroEvent) {
    if (!current) return;
    const events = current.events.slice();
    events[index] = event;
    replaceActions(events);
  }

  function move(from: number, to: number) {
    if (!current) return;
    const events = current.events.slice();
    [events[from], events[to]] = [events[to], events[from]];
    disconnectPicker();
    replaceActions(events);
  }

  function remove(index: number) {
    if (!current) return;
    const events = current.events.slice();
    events.splice(index, 1);
    disconnectPicker();
    replaceActions(events);
  }

  function numberValue(event: Event & { currentTarget: HTMLInputElement }, min: number, max: number, previous: number) {
    const value = clampInteger(event.currentTarget.valueAsNumber, min, max, previous);
    event.currentTarget.value = String(value);
    return value;
  }

  function startRecording() {
    if (!current || !editing) return;
    disconnectPicker();
    recorder = new KeyRecording(useFixedDelay ? fixedDelay : undefined);
    recorded = [];
  }

  function capture(event: KeyboardEvent) {
    if (!recorder || !active()) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    if (recorder.record(event.code, event.type === 'keydown', event.repeat, event.timeStamp)) recorded = recorder.events.slice();
  }

  function stopRecording() {
    if (!recorder || !current) return;
    const events = recorder.finish(performance.now());
    recorder = undefined;
    recorded = [];
    replaceActions([...current.events, ...events]);
  }

  function visibilityChanged() {
    if (document.hidden) stopRecording();
  }

  onMount(() => {
    mounted = true;
    void load();
    window.addEventListener('keydown', capture, true);
    window.addEventListener('keyup', capture, true);
    window.addEventListener('blur', stopRecording);
    document.addEventListener('visibilitychange', visibilityChanged);
    return () => {
      mounted = false;
      window.removeEventListener('keydown', capture, true);
      window.removeEventListener('keyup', capture, true);
      window.removeEventListener('blur', stopRecording);
      document.removeEventListener('visibilitychange', visibilityChanged);
    };
  });
</script>

<section class="panel">
  <header>
    <div>
      <h1>Macros</h1>
      <p class="muted subtitle">Build an action sequence, then bind its macro number in Keymap → Special.</p>
    </div>
    <button
      type="button"
      class="btn compact"
      disabled={loading || saving || !!recorder || (readCount === MACRO_SLOTS && anyDirty)}
      onclick={() => load(readCount === MACRO_SLOTS)}
    >
      {readCount === MACRO_SLOTS ? 'Reload' : 'Read remaining slots'}
    </button>
  </header>

  <div class="macro-grid">
    <div class="card slots">
      <div class="row slots-head">
        <h2>Macro slots</h2>
        <span class="chip">{MACRO_SLOTS}</span>
      </div>
      {#if readCount < MACRO_SLOTS}
        <div class="capacity" aria-busy={loading}>
          <div class="row meter-caption">
            <span class="muted">{loading ? 'Reading macros…' : 'Slots read'}</span><code>{readCount} / {MACRO_SLOTS}</code>
          </div>
          <progress max={MACRO_SLOTS} value={readCount} aria-label="Macro slots read"></progress>
        </div>
      {/if}
      <div class="slot-list" aria-label="Macro slots">
        {#each slots as saved, index (index)}
          {@const macro = drafts[index] ?? saved}
          <button type="button" class="slot" aria-pressed={slot === index} disabled={!editing} onclick={() => selectSlot(index)}>
            <span class="mono">M{index + 1}</span>
            <span class="muted">
              {macro
                ? macro.events.length
                  ? `${macro.events.length} ${macro.events.length === 1 ? 'event' : 'events'}`
                  : 'Empty'
                : loading
                  ? 'Pending'
                  : 'Unread'}
            </span>
            {#if drafts[index]}<span class="changed">Edited</span>{:else if macro}<code>{macroSize(macro)} B</code>{/if}
          </button>
        {/each}
      </div>
    </div>

    <div class="card macro-editor">
      <div class="row editor-head">
        <div>
          <h2>Macro M{slot + 1}</h2>
          <p class="muted hint">Macros are shared by all profiles.</p>
        </div>
        {#if current}
          <div class="row toolbar">
            <span class="save-state" class:saved={!dirty && !recorder} class:muted={dirty || !!recorder} class:over>
              {saving ? 'Writing…' : recorder ? 'Recording…' : dirty ? 'Unsaved changes' : 'Saved to keyboard'}
            </span>
            <button
              type="button"
              class="btn compact"
              disabled={!dirty || !editing}
              onclick={() => {
                delete drafts[slot];
                disconnectPicker();
              }}
            >
              Discard
            </button>
            <button type="button" class="btn compact" disabled={!dirty || !editing || loading || over} onclick={save}>Save</button>
          </div>
        {/if}
      </div>
      {#if !current}
        <p class="muted">{loading ? 'Waiting to read this slot…' : 'This slot has not been read.'}</p>
      {:else}
        <div class="capacity">
          <div class="row meter-caption"><span class="muted">Slot storage</span><code class:over>{used} / {MACRO_CAPACITY} B</code></div>
          <progress max={MACRO_CAPACITY} value={Math.min(used, MACRO_CAPACITY)} aria-label="Macro slot used" class:over></progress>
          {#if over}<small class="over" role="status">Remove {used - MACRO_CAPACITY} bytes before saving.</small>{:else}<small
              class="muted"
            >
              {MACRO_CAPACITY - used} bytes remaining
            </small>{/if}
        </div>
        <div class="row settings">
          <label class="number-field">
            Repeat
            <input
              type="number"
              min="1"
              max="65535"
              step="1"
              value={current.repeat}
              disabled={!editing}
              onchange={(e) => current && edit({ ...current, repeat: numberValue(e, 1, 65535, current.repeat) })}
            />
          </label>
          <label class="fixed"><input type="checkbox" bind:checked={useFixedDelay} disabled={!editing} /> Fixed recording delay</label>
          {#if useFixedDelay}
            <label class="number-field">
              <input
                aria-label="Fixed recording delay"
                type="number"
                min="0"
                max={MAX_DELAY}
                step="1"
                value={fixedDelay}
                disabled={!editing}
                onchange={(e) => (fixedDelay = numberValue(e, 0, MAX_DELAY, fixedDelay))}
              /> <span class="muted">ms</span>
            </label>
          {/if}
          {#if recorder}
            <button type="button" class="btn compact danger" onclick={stopRecording}>Stop recording</button>
          {:else}
            <button type="button" class="btn compact" disabled={!editing} onclick={startRecording}>Record</button>
          {/if}
          <button
            type="button"
            class="btn compact danger"
            disabled={!editing || !actions.length}
            onclick={() => {
              disconnectPicker();
              replaceActions([]);
            }}
          >
            Clear events
          </button>
        </div>
        {#if recorder}<p class="hint recording" role="status">
            Recording keyboard presses and releases · {recorded.length} events. Click Stop recording to finish.
          </p>{/if}
        {#if actions.length}
          <div class="actions">
            {#each actions as action, index}
              <div class="action">
                <div class="action-row">
                  <span class="action-index mono">{String(index + 1).padStart(2, '0')}</span>
                  <span class="action-type">
                    {action.kind === 'move'
                      ? 'Mouse move'
                      : `${action.kind === 'key' ? 'Key' : 'Button'} ${action.pressed ? 'down' : 'up'}`}
                  </span>
                  <div class="action-value">
                    {#if action.kind === 'key'}
                      <button
                        type="button"
                        class="btn compact action-key"
                        aria-expanded={choosing === index}
                        disabled={!editing}
                        onclick={() => {
                          pendingKey = undefined;
                          choosing = choosing === index ? undefined : index;
                        }}
                      >
                        {labelUsage(action.usage)} <code>0x{hex(action.usage, 2)}</code>
                      </button>
                    {:else if action.kind === 'button'}
                      <select
                        aria-label="Mouse button {index + 1}"
                        value={action.button}
                        disabled={!editing}
                        onchange={(e) => update(index, { ...action, button: Number(e.currentTarget.value) })}
                      >
                        {#each MOUSE_BUTTONS as name, button}<option value={button}>{name}</option>{/each}
                      </select>
                    {:else}
                      <label class="number-field">
                        X <input
                          type="number"
                          aria-label="Mouse X delta {index + 1}"
                          min="-128"
                          max="127"
                          step="1"
                          disabled={!editing}
                          value={action.dx}
                          onchange={(e) => update(index, { ...action, dx: numberValue(e, -128, 127, action.dx) })}
                        />
                      </label>
                      <label class="number-field">
                        Y <input
                          type="number"
                          aria-label="Mouse Y delta {index + 1}"
                          min="-128"
                          max="127"
                          step="1"
                          disabled={!editing}
                          value={action.dy}
                          onchange={(e) => update(index, { ...action, dy: numberValue(e, -128, 127, action.dy) })}
                        />
                      </label>
                    {/if}
                  </div>
                  <label class="number-field delay">
                    <input
                      type="number"
                      aria-label="Delay after event {index + 1}"
                      min="0"
                      max={delayMax(action)}
                      step="1"
                      value={action.delay}
                      disabled={!editing}
                      onchange={(e) => update(index, { ...action, delay: numberValue(e, 0, delayMax(action), action.delay) })}
                    /><span class="muted">ms</span>
                  </label>
                  <div class="edit-actions">
                    <button
                      type="button"
                      class="btn icon"
                      title="Move up"
                      aria-label="Move event {index + 1} up"
                      disabled={index === 0 || !editing}
                      onclick={() => move(index, index - 1)}
                    >
                      ↑
                    </button>
                    <button
                      type="button"
                      class="btn icon"
                      title="Move down"
                      aria-label="Move event {index + 1} down"
                      disabled={index === actions.length - 1 || !editing}
                      onclick={() => move(index, index + 1)}
                    >
                      ↓
                    </button>
                    <button
                      type="button"
                      class="btn icon danger"
                      title="Remove event"
                      aria-label="Remove event {index + 1}"
                      disabled={!editing}
                      onclick={() => remove(index)}
                    >
                      ×
                    </button>
                  </div>
                </div>
                {#if choosing === index && action.kind === 'key'}
                  <div class="action-picker">
                    <KeycodePicker
                      value={action.usage}
                      filter={isKeyboardUsage}
                      composites={false}
                      disabled={!editing}
                      onchange={(usage) => {
                        update(index, { ...action, usage });
                        choosing = undefined;
                      }}
                    />
                  </div>
                {/if}
              </div>
            {/each}
          </div>
        {:else}
          <div class="empty"><strong>No events yet</strong><span class="muted">Record keys or add an event to get started.</span></div>
        {/if}
        <div class="row add-actions" aria-label="Add an event">
          {#each Object.entries(keyActions) as [action, label]}
            <button
              type="button"
              class="btn compact"
              aria-expanded={pendingKey === action}
              disabled={!editing}
              onclick={() => chooseAction(action as KeyAction)}
            >
              + {label}
            </button>
          {/each}
          <button
            type="button"
            class="btn compact"
            disabled={!editing}
            onclick={() => add({ kind: 'button', button: 0, pressed: true, delay: DEFAULT_DELAY })}
          >
            + Mouse button down
          </button>
          <button
            type="button"
            class="btn compact"
            disabled={!editing}
            onclick={() => add({ kind: 'button', button: 0, pressed: false, delay: DEFAULT_DELAY })}
          >
            + Mouse button up
          </button>
          <button
            type="button"
            class="btn compact"
            disabled={!editing}
            onclick={() => add({ kind: 'move', dx: 0, dy: 0, delay: DEFAULT_DELAY })}
          >
            + Mouse move
          </button>
        </div>
        {#if pendingKey}
          {@const action = pendingKey}
          <div class="action action-picker pending-picker">
            <div class="row">
              <strong>Choose key · {keyActions[action]}</strong><button
                type="button"
                class="btn compact"
                onclick={() => (pendingKey = undefined)}
              >
                Cancel
              </button>
            </div>
            <KeycodePicker
              value={0}
              filter={isKeyboardUsage}
              composites={false}
              disabled={!editing}
              onchange={(usage) => addKey(usage, action)}
            />
          </div>
        {/if}
        <p class="muted hint">
          Each delay is the wait after that event. A tap inserts a key down followed by a key up. Save each edited slot before leaving this
          page.
        </p>
        <p class="muted hint">
          In Keymap → Special, use <strong>M{slot + 1}</strong> to play it the repeat number of times, <strong>M{slot + 1} tgl</strong> to
          loop until pressed again, or <strong>M{slot + 1} hold</strong> to loop while held.
        </p>
      {/if}
    </div>
  </div>
</section>

<style>
  header {
    align-items: flex-start;
    flex-wrap: wrap;
  }
  .subtitle {
    margin: 3px 0 0;
    font-size: 13px;
  }
  .toolbar {
    gap: 6px;
    flex-wrap: wrap;
  }
  .compact {
    padding: 5px 9px;
    font-size: 12px;
  }
  .macro-grid {
    display: grid;
    grid-template-columns: minmax(200px, 245px) minmax(0, 1fr);
    gap: 14px;
    align-items: start;
  }
  .slots-head,
  .meter-caption,
  .editor-head {
    justify-content: space-between;
  }
  .editor-head {
    flex-wrap: wrap;
  }
  .capacity {
    display: grid;
    gap: 4px;
    padding-bottom: 8px;
    border-bottom: 1px solid var(--border);
  }
  .meter-caption {
    font-size: 12px;
  }
  progress {
    appearance: none;
    width: 100%;
    height: 5px;
    overflow: hidden;
    border: 0;
    border-radius: 4px;
    background: var(--bg-raised);
    accent-color: var(--accent);
  }
  progress::-webkit-progress-bar {
    background: var(--bg-raised);
  }
  progress::-webkit-progress-value {
    background: var(--accent);
  }
  progress.over::-webkit-progress-value {
    background: var(--danger);
  }
  .over,
  .recording {
    color: var(--danger);
  }
  .slot-list {
    display: grid;
    grid-template-columns: 1fr;
    gap: 3px;
    max-height: 65vh;
    overflow-y: auto;
  }
  .slot {
    display: grid;
    grid-template-columns: 2.7rem 1fr auto;
    align-items: center;
    gap: 5px;
    padding: 4px 7px;
    border: 1px solid transparent;
    border-radius: var(--radius-sm);
    background: transparent;
    text-align: left;
    font: inherit;
    font-size: 12px;
    color: var(--fg);
    cursor: pointer;
  }
  .slot:hover {
    background: var(--surface-hover);
  }
  .slot[aria-pressed='true'] {
    border-color: var(--accent);
    background: var(--bg-raised);
  }
  .slot:disabled {
    opacity: 0.6;
    cursor: default;
  }
  .slot code,
  .action-key code {
    color: var(--fg-muted);
  }
  .changed {
    color: var(--accent);
  }
  .macro-editor {
    min-width: 0;
  }
  .hint,
  .save-state {
    margin: 0;
    font-size: 12px;
  }
  .saved {
    color: var(--success);
  }
  .settings,
  .add-actions {
    gap: 8px;
    flex-wrap: wrap;
  }
  .number-field,
  .fixed {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    font-size: 12px;
  }
  .number-field input {
    width: 76px;
    min-width: 0;
  }
  .actions {
    display: grid;
    gap: 5px;
  }
  .action {
    display: grid;
    gap: 6px;
    border: 1px solid var(--border);
    background: var(--bg-raised);
    border-radius: var(--radius-sm);
    padding: 6px;
  }
  .action-row {
    display: grid;
    grid-template-columns: 22px minmax(76px, 90px) minmax(0, 1fr) auto auto;
    align-items: center;
    gap: 6px;
  }
  .action-index {
    color: var(--fg-muted);
    text-align: center;
  }
  .action-type,
  .action select {
    font-size: 12px;
  }
  .action-value {
    min-width: 0;
    display: flex;
    flex-wrap: wrap;
    gap: 5px;
  }
  .action-value input {
    width: 66px;
  }
  .edit-actions {
    display: flex;
    gap: 3px;
  }
  .icon {
    padding: 3px 6px;
    font-size: 13px;
  }
  .action-picker {
    padding: 5px 2px 2px;
  }
  .pending-picker {
    gap: 10px;
    padding: 8px;
  }
  .pending-picker > .row {
    justify-content: space-between;
    font-size: 12px;
  }
  .empty {
    display: grid;
    gap: 2px;
    justify-items: center;
    padding: 24px 12px;
    border: 1px dashed var(--border);
    border-radius: var(--radius-sm);
    font-size: 12px;
  }
  @media (max-width: 980px) {
    .action-row {
      grid-template-columns: 22px minmax(76px, 90px) minmax(0, 1fr) auto;
    }
    .edit-actions {
      grid-column: 3 / -1;
      justify-self: end;
    }
  }
  @media (max-width: 850px) {
    .macro-grid {
      grid-template-columns: minmax(0, 1fr);
    }
    .slot-list {
      grid-template-columns: repeat(auto-fit, minmax(150px, 1fr));
      max-height: 230px;
    }
  }
  @media (max-width: 500px) {
    .action-row {
      grid-template-columns: 22px minmax(76px, 90px) minmax(0, 1fr);
    }
    .delay {
      grid-column: 2;
    }
    .edit-actions {
      grid-column: 3;
    }
  }
</style>
