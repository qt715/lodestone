<script lang="ts">
  import { onMount } from 'svelte';
  import KeycodePicker from '../KeycodePicker.svelte';
  import HsvPicker from '../lighting/HsvPicker.svelte';
  import { hex, type Transport } from '../../hid/transport';
  import { keycodeLabel } from '../../keycodes';
  import { viaMenu } from '../../protocol/rgb';
  import { ViaApi } from '../../protocol/via';
  import { keyboard } from '../../state/keyboard.svelte';
  import { run } from '../../state/toast.svelte';
  import { decodeMenuValue, encodeMenuValue, type Control, type MenuNode, type MenuValue } from './menus';

  interface Props {
    transport: Transport;
    nodes: MenuNode[];
    externalValues?: Record<string, number | undefined>;
    reading?: boolean;
  }
  let { transport, nodes, externalValues = {}, reading = $bindable(false) }: Props = $props();
  const api = $derived(viaMenu(transport));
  let values = $state<Record<string, MenuValue | undefined>>(Object.create(null));
  let firmwareVersion = $state<number>();
  let layerCount = $state(1);
  let choosing = $state<string>();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const revisions = new Map<string, number>();
  const flags = $derived({
    ...Object.fromEntries(Object.entries(values).flatMap(([key, value]) => (typeof value === 'number' ? [[key, value]] : []))),
    ...externalValues,
    id_firmware_version: firmwareVersion,
  });

  function controls(items: MenuNode[], canRead: (node: MenuNode) => boolean): Control[] {
    return items.flatMap((node) => (!canRead(node) ? [] : node.kind === 'menu' ? controls(node.children, canRead) : [node]));
  }

  function usesFirmware(items: MenuNode[]): boolean {
    return items.some((node) => node.when?.ids.has('id_firmware_version') || (node.kind === 'menu' && usesFirmware(node.children)));
  }

  async function read(control: Control): Promise<MenuValue | undefined> {
    try {
      const result = await api.get(control.channel, control.valueId, ...control.address);
      return decodeMenuValue(control, result);
    } catch {
      // One absent firmware command must not stop unrelated menu controls loading.
      return undefined;
    }
  }

  export async function reload() {
    if (reading) return;
    reading = true;
    clearTimeout(timer);
    const { rows, cols } = keyboard.definition!;
    const via = new ViaApi(transport, rows, cols);
    await run('Save VIA settings', () => api.save());
    if (usesFirmware(nodes)) firmwareVersion = await via.getFirmwareVersion().catch(() => undefined);
    const available = controls(
      nodes,
      ({ when }) => !when?.ids.has('id_firmware_version') || when.ids.size !== 1 || when.test({ id_firmware_version: firmwareVersion }),
    );
    if (available.some(({ kind }) => kind === 'keycode')) layerCount = await via.getLayerCount().catch(() => 1);
    const entries = await Promise.all(available.map(async (control) => [control.id, await read(control)] as const));
    values = Object.fromEntries(entries);
    reading = false;
  }

  async function change(control: Control, value: MenuValue) {
    const { id, channel, valueId, address } = control;
    const current = (revisions.get(id) ?? 0) + 1;
    revisions.set(id, current);
    values[id] = value;
    clearTimeout(timer);
    const writing = run(`Set ${control.label}`, () => api.set(channel, valueId, ...address, ...encodeMenuValue(control, value)));
    timer = setTimeout(() => {
      void run('Save VIA settings', () => api.save());
    }, 280);
    if (!(await writing) && revisions.get(id) === current) {
      const actual = await read(control);
      if (revisions.get(id) === current) values[id] = actual;
    }
  }

  onMount(() => {
    void reload();
    return () => {
      clearTimeout(timer);
      if (keyboard.transport === transport) void run('Save VIA settings', () => api.save());
    };
  });
</script>

{#snippet output(control: Control)}
  {@const value = Object.hasOwn(values, control.id) ? values[control.id] : undefined}
  {#if value === undefined}
    <div class="row unsupported"><span>{control.label}</span><span class="muted">Unavailable</span></div>
  {:else if control.kind === 'range' && typeof value === 'number'}
    <label class="field">
      {control.label}
      <span class="range">
        <input type="range" min={control.min} max={control.max} {value} oninput={(e) => change(control, e.currentTarget.valueAsNumber)} />
        <output>{control.min === 0 && control.max === 255 ? `${Math.round((value / 255) * 100)}%` : value}</output>
      </span>
    </label>
  {:else if control.kind === 'dropdown'}
    <label class="field">
      {control.label}
      <select {value} onchange={(e) => change(control, Number(e.currentTarget.value))}>
        {#if !control.options.some((option) => option.value === value)}<option {value}>Value {value}</option>{/if}
        {#each control.options as option}<option value={option.value}>{option.label}</option>{/each}
      </select>
    </label>
  {:else if control.kind === 'toggle'}
    <label class="row toggle">
      <input
        type="checkbox"
        checked={value === control.on}
        onchange={(e) => change(control, e.currentTarget.checked ? control.on : control.off)}
      />
      {control.label}
    </label>
  {:else if control.kind === 'color' && typeof value !== 'number'}
    <HsvPicker label={control.label} color={value} includeValue={false} oninput={(color) => change(control, color)} />
  {:else if control.kind === 'keycode' && typeof value === 'number'}
    <div class="field">
      <div class="row binding">
        <span>{control.label}</span>
        <button
          type="button"
          class="btn"
          aria-expanded={choosing === control.id}
          onclick={() => (choosing = choosing === control.id ? undefined : control.id)}
        >
          {keycodeLabel(value, keyboard.definition?.customKeycodes)} <code>0x{hex(value, 4)}</code>
        </button>
      </div>
      {#if choosing === control.id}
        <KeycodePicker
          {value}
          {layerCount}
          disabled={reading}
          onchange={(code) => {
            void change(control, code);
            choosing = undefined;
          }}
        />
      {/if}
    </div>
  {/if}
{/snippet}

{#snippet render(items: MenuNode[], level: number)}
  {#each items as node}
    {#if node.when?.test(flags) ?? true}
      {#if node.kind !== 'menu'}
        {@render output(node)}
      {:else if (level === 0 && node.label === 'Lighting') || !node.label}
        {@render render(node.children, level)}
      {:else}
        <section class:card={level < 2} class="group">
          {#if level === 0}<h2>{node.label}</h2>{:else}<h3>{node.label}</h3>{/if}
          {@render render(node.children, level + 1)}
        </section>
      {/if}
    {/if}
  {/each}
{/snippet}

{#if reading && !Object.keys(values).length}
  <p class="muted" role="status">Reading VIA settings…</p>
{:else}
  <fieldset class="menus" disabled={reading}>
    {@render render(nodes, 0)}
  </fieldset>
{/if}

<style>
  .menus {
    border: 0;
    margin: 0;
    padding: 0;
    min-width: 0;
    display: grid;
    gap: 16px;
  }
  .group {
    display: grid;
    gap: 12px;
  }
  .group h3 {
    color: var(--fg);
    font-size: 14px;
    margin: 0;
  }
  .range {
    display: grid;
    grid-template-columns: minmax(0, 1fr) minmax(45px, auto);
    align-items: center;
    gap: 10px;
  }
  output {
    text-align: right;
    font-variant-numeric: tabular-nums;
  }
  input[type='range'] {
    margin: 0;
    min-width: 0;
  }
  input[type='checkbox'] {
    accent-color: var(--accent);
  }
  .binding,
  .unsupported {
    justify-content: space-between;
  }
  .toggle,
  .unsupported {
    font-size: 13px;
  }
</style>
