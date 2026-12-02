<script lang="ts">
  import KeycodePicker from '../components/KeycodePicker.svelte';
  import { hex } from '../hid/transport';
  import { keycodeLabel } from '../keycodes';
  import { decodeMacros, encodeMacros, macroBytes, MAX_MACRO_DELAY, ViaApi, type MacroAction } from '../protocol/via';
  import { keyboard } from '../state/keyboard.svelte';
  import { attempt, run, toasts } from '../state/toast.svelte';

  const definition = $derived(keyboard.definition);
  const transport = $derived(keyboard.transport);
  const controller = $derived(transport && definition ? new ViaApi(transport, definition.rows, definition.cols) : null);
  const types = { text: 'Text', tap: 'Tap key', down: 'Key down', up: 'Key up', delay: 'Delay' } as const;
  const actionTypes = Object.entries(types) as [MacroAction['kind'], string][];
  const singleByte = (code: number) => code > 1 && code <= 0xff;
  type KeyAction = Extract<MacroAction, { key: number }>;

  let count = $state(0);
  let capacity = $state(0);
  let macros = $state<MacroAction[][] | null>(null);
  let slot = $state(0);
  let choosing = $state<number>();
  let pendingKey = $state<{ index: number; kind: KeyAction['kind'] }>();
  let loading = $state(false);
  let pendingWrites = $state(0);
  const saving = $derived(pendingWrites > 0);
  let failed = $state(false);
  let confirmClear = $state(false);
  let latest: Uint8Array | undefined;

  const usage = $derived.by(() => {
    if (!macros) return null;
    try {
      const slots = macros.map(macroBytes);
      const used = slots.reduce((total, size) => total + size, 0);
      return { slots, used, error: used > capacity ? `Macros need ${used - capacity} more bytes to fit.` : '' };
    } catch (error) {
      return { slots: null, used: null, error: error instanceof Error ? error.message : String(error) };
    }
  });

  async function load(api: ViaApi) {
    loading = true;
    const data = await attempt('Read macros', async () => {
      count = await api.getMacroCount();
      capacity = await api.getMacroBufferSize();
      if (count === 0 || capacity === 0) return { buffer: undefined, actions: [] };
      const buffer = await api.getMacroBuffer(capacity);
      return { buffer, actions: decodeMacros(buffer, count) };
    });
    if (slot >= count) slot = 0;
    macros = data?.actions ?? null;
    latest = data?.buffer;
    choosing = undefined;
    pendingKey = undefined;
    failed = false;
    loading = false;
  }

  $effect(() => {
    const api = controller;
    if (api) void load(api);
  });

  async function persist(api: ViaApi, data: Uint8Array) {
    latest = data;
    pendingWrites++;
    const written = await run('Save macros', () => api.setMacroBuffer(data, capacity));
    if (latest === data) {
      failed = !written;
      if (!written) latest = undefined;
    }
    pendingWrites--;
  }

  function save() {
    const api = controller;
    if (!api || !macros) return;
    try {
      const data = encodeMacros(macros, capacity);
      if (!latest || !data.every((byte, i) => byte === latest?.[i])) void persist(api, data);
    } catch (error) {
      toasts.push(error instanceof Error ? error.message : String(error), 'error');
    }
  }

  function add(kind: MacroAction['kind'], replacing?: number) {
    if (!macros) return;
    const i = replacing ?? macros[slot].length;
    const existing = macros[slot][i];
    choosing = undefined;
    pendingKey = undefined;
    if (kind === 'text') macros[slot][i] = { kind, text: '' };
    else if (kind === 'delay') macros[slot][i] = { kind, ms: 100 };
    else if (existing && 'key' in existing) macros[slot][i] = { kind, key: existing.key };
    else {
      pendingKey = { index: i, kind };
      return;
    }
    save();
  }

  function update(i: number, action: MacroAction) {
    if (!macros) return;
    macros[slot][i] = action;
    save();
  }

  function move(from: number, to: number) {
    if (!macros) return;
    const actions = macros[slot];
    [actions[from], actions[to]] = [actions[to], actions[from]];
    choosing = undefined;
    pendingKey = undefined;
    save();
  }

  function remove(i: number) {
    if (!macros) return;
    macros[slot].splice(i, 1);
    choosing = undefined;
    pendingKey = undefined;
    save();
  }

  async function clear() {
    const api = controller;
    if (!api || saving || loading) return;
    confirmClear = false;
    loading = true;
    await run('Clear macros', () => api.resetMacros());
    await load(api);
  }
</script>

<section class="panel">
  <header>
    <div>
      <h1>Macros</h1>
      <p class="muted subtitle">Build an action sequence, then bind its macro number in Keymap → Special.</p>
    </div>
    {#if controller && count > 0 && capacity > 0}
      <div class="row toolbar">
        <button
          type="button"
          class="btn compact"
          disabled={loading || saving || confirmClear}
          onclick={() => controller && load(controller)}
        >
          Reload
        </button>
        <button type="button" class="btn compact danger" disabled={loading || saving || confirmClear} onclick={() => (confirmClear = true)}>
          Clear all
        </button>
      </div>
    {/if}
  </header>

  {#if !controller}
    <p class="muted">Connect a keyboard to view its macros.</p>
  {:else}
    {#if confirmClear}
      <div class="card clear-box row">
        <span>Clear all {count} macros on the keyboard? Keymap bindings will not change.</span>
        <button type="button" class="btn compact danger" onclick={clear}>Clear macros</button>
        <button type="button" class="btn compact" onclick={() => (confirmClear = false)}>Cancel</button>
      </div>
    {/if}
    {#if !macros}
      {#if loading}<p class="muted">Reading macros…</p>
      {:else}<button type="button" class="btn retry" onclick={() => controller && load(controller)}>Read macros</button>{/if}
    {:else if count === 0 || capacity === 0}
      <p class="muted">This keyboard has no VIA macro storage.</p>
    {:else}
      {@const actions = macros[slot]}
      <div class="macro-grid">
        <div class="card slots">
          <div class="row slots-head">
            <h2>Macro slots</h2>
            <span class="chip">{count}</span>
          </div>
          <div class="capacity">
            <div class="row meter-caption">
              <span class="muted">Shared EEPROM</span>
              <code>{usage?.used ?? '—'} / {capacity} B</code>
            </div>
            <progress
              max={capacity}
              value={Math.min(capacity, usage?.used ?? 0)}
              aria-label="Macro buffer used"
              class:over={(usage?.used ?? 0) > capacity}
            ></progress>
            <small class="muted" class:over={(usage?.used ?? 0) > capacity}>
              {usage?.used !== null && usage?.used !== undefined ? `${capacity - usage.used} bytes remaining` : 'Invalid draft'}
            </small>
          </div>
          <div class="slot-list" aria-label="Macro slots">
            {#each macros as entries, i}
              <button
                type="button"
                class="slot"
                aria-pressed={slot === i}
                onclick={() => {
                  slot = i;
                  choosing = undefined;
                  pendingKey = undefined;
                }}
              >
                <span class="slot-index mono">M{i}</span>
                <span class="muted">{entries.length ? `${entries.length} ${entries.length === 1 ? 'action' : 'actions'}` : 'Empty'}</span>
                <code>{usage?.slots?.[i] ?? '—'} B</code>
              </button>
            {/each}
          </div>
        </div>

        <div class="card macro-editor">
          <div class="row editor-head">
            <div>
              <h2>Macro M{slot}</h2>
              <p class="muted hint">Actions play in order when the binding is pressed.</p>
            </div>
            {#if usage?.error}
              <span class="save-state over">Not saved</span>
            {:else if loading}
              <span class="save-state muted">Reading…</span>
            {:else if saving}
              <span class="save-state muted">Writing…</span>
            {:else if failed}
              <button type="button" class="btn compact" onclick={save}>Retry save</button>
            {:else}
              <span class="save-state saved">Saved to keyboard</span>
            {/if}
          </div>
          {#if usage?.error}<p class="error" role="status">{usage.error} No invalid data was sent.</p>{/if}
          {#if actions.length}
            <div class="actions">
              {#each actions as action, index}
                <div class="action">
                  <div class="action-row">
                    <span class="action-index mono">{String(index + 1).padStart(2, '0')}</span>
                    <select
                      aria-label="Action type {index + 1}"
                      value={action.kind}
                      disabled={loading || confirmClear}
                      onchange={(event) => {
                        const next = event.currentTarget.value as MacroAction['kind'];
                        event.currentTarget.value = action.kind;
                        add(next, index);
                      }}
                    >
                      {#each actionTypes as [kind, label] (kind)}<option value={kind}>{label}</option>{/each}
                    </select>
                    <div class="action-value">
                      {#if action.kind === 'text'}
                        <textarea
                          rows="1"
                          aria-label="Macro text {index + 1}"
                          placeholder="Type ASCII text"
                          value={action.text}
                          disabled={loading || confirmClear}
                          onchange={(event) => update(index, { kind: 'text', text: event.currentTarget.value })}></textarea>
                      {:else if action.kind === 'delay'}
                        <label class="delay">
                          <input
                            type="number"
                            aria-label="Delay milliseconds {index + 1}"
                            aria-describedby="macro-delay-limit"
                            min="0"
                            max={MAX_MACRO_DELAY}
                            step="1"
                            value={action.ms}
                            disabled={loading || confirmClear}
                            onchange={(event) => update(index, { kind: 'delay', ms: event.currentTarget.valueAsNumber })}
                          /> <span class="muted">ms</span>
                        </label>
                      {:else}
                        <button
                          type="button"
                          class="btn compact action-key"
                          aria-expanded={choosing === index}
                          disabled={loading || confirmClear}
                          onclick={() => {
                            pendingKey = undefined;
                            choosing = choosing === index ? undefined : index;
                          }}
                        >
                          {keycodeLabel(action.key)} <code>0x{hex(action.key, 2)}</code>
                        </button>
                      {/if}
                    </div>
                    <div class="edit-actions">
                      <button
                        type="button"
                        class="btn icon"
                        title="Move up"
                        aria-label="Move action {index + 1} up"
                        disabled={index === 0 || loading || confirmClear}
                        onclick={() => move(index, index - 1)}
                      >
                        ↑
                      </button>
                      <button
                        type="button"
                        class="btn icon"
                        title="Move down"
                        aria-label="Move action {index + 1} down"
                        disabled={index === actions.length - 1 || loading || confirmClear}
                        onclick={() => move(index, index + 1)}
                      >
                        ↓
                      </button>
                      <button
                        type="button"
                        class="btn icon danger"
                        title="Remove action"
                        aria-label="Remove action {index + 1}"
                        disabled={loading || confirmClear}
                        onclick={() => remove(index)}
                      >
                        ×
                      </button>
                    </div>
                  </div>
                  {#if choosing === index && 'key' in action}
                    <div class="action-picker">
                      <KeycodePicker
                        value={action.key}
                        filter={singleByte}
                        composites={false}
                        disabled={loading || confirmClear}
                        onchange={(key) => {
                          update(index, { kind: action.kind, key });
                          choosing = undefined;
                        }}
                      />
                    </div>
                  {/if}
                </div>
              {/each}
            </div>
          {:else}
            <div class="empty"><strong>No actions yet</strong><span class="muted">Add text, a key action, or a delay to start.</span></div>
          {/if}
          <div class="row add-actions" aria-label="Add an action">
            {#each actionTypes as [kind, label] (kind)}
              <button type="button" class="btn compact" disabled={loading || confirmClear} onclick={() => add(kind)}>+ {label}</button>
            {/each}
          </div>
          {#if pendingKey}
            {@const target = pendingKey}
            <div class="action action-picker pending-picker">
              <div class="row">
                <strong>Choose key · {types[target.kind]}</strong>
                <button type="button" class="btn compact" onclick={() => (pendingKey = undefined)}>Cancel</button>
              </div>
              <KeycodePicker
                value={0}
                filter={singleByte}
                composites={false}
                disabled={loading || confirmClear}
                onchange={(key) => {
                  update(target.index, { kind: target.kind, key });
                  pendingKey = undefined;
                }}
              />
            </div>
          {/if}
          <p class="muted hint">Text uses US ASCII. To hold a modifier across actions, add Key down and a matching Key up.</p>
          <p class="muted hint" id="macro-delay-limit">
            Each delay is limited to 10,000 ms (10 seconds). While waiting, the keyboard cannot scan keys or reply to the configurator.
          </p>
        </div>
      </div>
    {/if}
  {/if}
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
  .error {
    color: var(--danger);
  }
  .slot-list {
    display: grid;
    grid-template-columns: 1fr;
    gap: 3px;
  }
  .slot {
    display: grid;
    grid-template-columns: 2.2rem 1fr auto;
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
  .slot code {
    color: var(--fg-muted);
  }
  .macro-editor {
    min-width: 0;
  }
  .hint {
    margin: 0;
    font-size: 12px;
  }
  .save-state {
    font-size: 12px;
  }
  .saved {
    color: var(--success);
  }
  .error {
    margin: 0;
    font-size: 12px;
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
    grid-template-columns: 22px minmax(83px, 100px) minmax(0, 1fr) auto;
    align-items: center;
    gap: 6px;
  }
  .action-index {
    color: var(--fg-muted);
    text-align: center;
  }
  .action select {
    font-size: 12px;
  }
  .action-value {
    min-width: 0;
    display: flex;
  }
  textarea {
    width: 100%;
    min-height: 29px;
    resize: vertical;
    font-size: 12px;
  }
  .delay {
    display: flex;
    align-items: center;
    gap: 6px;
    font-size: 12px;
  }
  .delay input {
    width: 90px;
  }
  .action-key code {
    color: var(--fg-muted);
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
  .add-actions {
    gap: 6px;
  }
  .clear-box {
    flex-direction: row;
    color: var(--danger);
  }
  .retry {
    align-self: start;
  }
  @media (max-width: 850px) {
    .macro-grid {
      grid-template-columns: minmax(0, 1fr);
    }
    .slot-list {
      grid-template-columns: repeat(auto-fit, minmax(150px, 1fr));
    }
  }
  @media (max-width: 500px) {
    .action-row {
      grid-template-columns: 20px minmax(65px, 78px) minmax(0, 1fr);
    }
    .edit-actions {
      grid-column: 3;
    }
  }
</style>
