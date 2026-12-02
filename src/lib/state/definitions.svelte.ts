import { loadDefinition, type KeyboardDefinition, type ViaDefinition } from '../device/layout';

const STORAGE_KEY = 'lodestone.definitions';

/**
 * VIA definitions the user imported for keyboards the app doesn't ship (any VIA-compatible board).
 * Persisted in localStorage, which both the web build and the desktop shell's webview provide.
 */
class DefinitionsState {
  imported = $state.raw<KeyboardDefinition[]>([]);

  constructor() {
    if (typeof localStorage === 'undefined') return;
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return;
    const parsed: ViaDefinition[] = JSON.parse(raw);
    this.imported = parsed.flatMap((d) => {
      try {
        return [loadDefinition(d, 'imported')];
      } catch {
        // A stored definition that no longer parses is dropped rather than blocking startup.
        return [];
      }
    });
  }

  /** Parse and store a VIA JSON; replaces an earlier import for the same VID/PID. */
  import(json: string): KeyboardDefinition {
    const definition = loadDefinition(JSON.parse(json) as ViaDefinition, 'imported');
    this.imported = [
      ...this.imported.filter((d) => d.vendorId !== definition.vendorId || d.productId !== definition.productId),
      definition,
    ];
    this.persist();
    return definition;
  }

  remove(definition: KeyboardDefinition): void {
    this.imported = this.imported.filter((d) => d !== definition);
    this.persist();
  }

  private persist(): void {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(this.imported.map((d) => d.via)));
  }
}

export const definitions = new DefinitionsState();
