<script lang="ts">
  import Icon from './appearance/Icon.svelte';
  import { toasts } from '../state/toast.svelte';
</script>

<ol class="toasts" aria-live="polite" aria-label="Notifications">
  {#each toasts.items as toast (toast.id)}
    <li class="toast {toast.kind}" role={toast.kind === 'error' ? 'alert' : undefined}>
      <Icon name={toast.kind} />
      <span class="message">{toast.message}</span>
      <button class="close" onclick={() => toasts.dismiss(toast.id)} aria-label="Dismiss notification">
        <Icon name="close" size={14} />
      </button>
    </li>
  {/each}
</ol>

<style>
  .toasts {
    position: fixed;
    right: 20px;
    bottom: 20px;
    z-index: 100;
    display: flex;
    flex-direction: column;
    align-items: flex-end;
    gap: 8px;
    width: min(400px, calc(100vw - 40px));
    margin: 0;
    padding: 0;
    list-style: none;
    pointer-events: none;
  }
  .toast {
    display: flex;
    align-items: flex-start;
    gap: 10px;
    width: 100%;
    padding: 12px 12px 12px 14px;
    border-radius: var(--radius);
    background: var(--surface);
    box-shadow: var(--shadow-popover);
    color: var(--fg);
    font-size: 13px;
    line-height: 20px;
    pointer-events: auto;
    animation: enter calc(var(--duration) * 2) var(--ease);
  }
  .toast > :global(svg) {
    margin-top: 2px;
    color: var(--fg-muted);
  }
  .toast.success > :global(svg) {
    color: var(--success);
  }
  .toast.error {
    box-shadow:
      inset 0 0 0 1px color-mix(in srgb, var(--danger) 45%, transparent),
      var(--shadow-popover);
  }
  .toast.error > :global(svg) {
    color: var(--danger);
  }
  .message {
    flex: 1;
    min-width: 0;
    overflow-wrap: anywhere;
  }
  .close {
    flex: none;
    display: grid;
    place-items: center;
    width: 20px;
    height: 20px;
    padding: 0;
    border: 0;
    border-radius: var(--radius-sm);
    background: transparent;
    color: var(--fg-muted);
    cursor: pointer;
  }
  .close:hover {
    background: var(--surface-hover);
    color: var(--fg);
  }
  @keyframes enter {
    from {
      opacity: 0;
      transform: translateY(8px) scale(0.98);
    }
  }
</style>
