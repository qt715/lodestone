import { BUILTIN_PRESETS, PRESET_NAME_MAX, parsePresets, presetFrom, type EffectiveTravel, type TravelPreset } from './presets';

const STORAGE_KEY = 'lodestone.travelPresets';

/** Built-in presets followed by the user's own, which persist in localStorage (web build and desktop webview alike). */
class Presets {
  custom = $state.raw<TravelPreset[]>([]);
  readonly all = $derived([...BUILTIN_PRESETS, ...this.custom]);

  constructor() {
    if (typeof localStorage !== 'undefined') this.custom = parsePresets(localStorage.getItem(STORAGE_KEY));
  }

  /** Saves the current setting under `name`; replaces a user preset of the same name. Undefined while a field is mixed. */
  save(name: string, cur: EffectiveTravel): TravelPreset | undefined {
    const trimmed = name.trim().slice(0, PRESET_NAME_MAX);
    const preset = presetFrom(crypto.randomUUID(), trimmed, cur);
    if (!preset) return undefined;
    const lower = trimmed.toLowerCase();
    this.custom = [...this.custom.filter((p) => p.name.toLowerCase() !== lower), preset];
    this.persist();
    return preset;
  }

  remove(id: string): void {
    this.custom = this.custom.filter((p) => p.id !== id);
    this.persist();
  }

  private persist(): void {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(this.custom));
  }
}

export const presets = new Presets();
