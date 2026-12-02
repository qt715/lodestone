<script lang="ts">
  import { toasts } from '../state/toast.svelte';
</script>

<div class="toasts" aria-live="polite">
  {#each toasts.items as toast (toast.id)}
    <button class="toast {toast.kind}" onclick={() => toasts.dismiss(toast.id)}>{toast.message}</button>
  {/each}
</div>

<style>
  .toasts {
    position: fixed;
    right: 20px;
    bottom: 20px;
    display: flex;
    flex-direction: column;
    gap: 8px;
    z-index: 100;
    max-width: 420px;
  }
  .toast {
    font: inherit;
    text-align: left;
    padding: 10px 14px;
    border-radius: var(--radius-sm);
    border: 1px solid var(--border);
    background: var(--surface-hover);
    color: var(--fg);
    box-shadow: 0 6px 24px rgb(0 0 0 / 0.4);
    cursor: pointer;
  }
  .toast.success {
    border-color: color-mix(in srgb, var(--success) 50%, var(--border));
  }
  .toast.error {
    border-color: var(--danger);
  }
</style>
