export type ToastKind = 'info' | 'success' | 'error';

export interface Toast {
  id: number;
  kind: ToastKind;
  message: string;
}

let nextId = 1;

class Toasts {
  items = $state<Toast[]>([]);

  push(message: string, kind: ToastKind = 'info', timeoutMs = kind === 'error' ? 8000 : 3000): void {
    const id = nextId++;
    this.items.push({ id, kind, message });
    setTimeout(() => this.dismiss(id), timeoutMs);
  }

  dismiss(id: number): void {
    this.items = this.items.filter((t) => t.id !== id);
  }
}

export const toasts = new Toasts();

function report(what: string, error: unknown): void {
  toasts.push(`${what} failed: ${error instanceof Error ? error.message : String(error)}`, 'error');
}

/**
 * Run a device read and surface its failure as a toast instead of an unhandled rejection.
 * Resolves undefined when it failed. For operations without a result use {@link run}.
 */
export async function attempt<T>(what: string, op: () => Promise<T>): Promise<T | undefined> {
  try {
    return await op();
  } catch (error) {
    report(what, error);
    return undefined;
  }
}

/** Like {@link attempt} for operations without a result: resolves whether it succeeded. */
export async function run(what: string, op: () => Promise<unknown>): Promise<boolean> {
  try {
    await op();
    return true;
  } catch (error) {
    report(what, error);
    return false;
  }
}
