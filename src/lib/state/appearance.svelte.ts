import {
  DEFAULTS,
  applyRootState,
  exportAppearance,
  formatTravel as formatTravelIn,
  importAppearance,
  loadAppearance,
  rootState,
  saveAppearance,
  toDisplayTravel as toDisplayTravelIn,
  travelUnitSuffix as travelUnitSuffixIn,
  type AppearanceSettings,
  type Scheme,
  type TravelUnit,
} from './appearance';

export * from './appearance';

const storage = typeof localStorage === 'undefined' ? undefined : localStorage;
const media = (query: string) => (typeof matchMedia === 'undefined' ? undefined : matchMedia(query));

/**
 * The user's appearance settings, persisted in localStorage (the web build and the desktop webview both have it)
 * and mirrored onto `<html>` as data attributes and accent custom properties on every change.
 */
class Appearance implements AppearanceSettings {
  theme = $state(DEFAULTS.theme);
  mode = $state(DEFAULTS.mode);
  accent = $state(DEFAULTS.accent);
  font = $state(DEFAULTS.font);
  density = $state(DEFAULTS.density);
  radius = $state(DEFAULTS.radius);
  keycap = $state(DEFAULTS.keycap);
  travelUnit = $state(DEFAULTS.travelUnit);
  motion = $state(DEFAULTS.motion);
  sidebar = $state(DEFAULTS.sidebar);

  #systemDark = $state(false);
  #systemReduce = $state(false);

  /** The colour scheme actually shown. */
  readonly scheme: Scheme = $derived(this.mode === 'system' ? (this.#systemDark ? 'dark' : 'light') : this.mode);
  /** Whether motion is reduced, by this setting or by the OS. */
  readonly reducedMotion: boolean = $derived(this.motion === 'reduce' || (this.motion === 'system' && this.#systemReduce));

  constructor() {
    this.#assign(loadAppearance(storage));
    const dark = media('(prefers-color-scheme: dark)');
    const reduce = media('(prefers-reduced-motion: reduce)');
    this.#systemDark = dark?.matches ?? true;
    this.#systemReduce = reduce?.matches ?? false;
    dark?.addEventListener('change', (e) => {
      this.#systemDark = e.matches;
      this.#apply();
    });
    reduce?.addEventListener('change', (e) => (this.#systemReduce = e.matches));
    this.#apply();
  }

  get settings(): AppearanceSettings {
    return {
      theme: this.theme,
      mode: this.mode,
      accent: this.accent,
      font: this.font,
      density: this.density,
      radius: this.radius,
      keycap: this.keycap,
      travelUnit: this.travelUnit,
      motion: this.motion,
      sidebar: this.sidebar,
    };
  }

  /** Change one or more settings, then persist and apply them. */
  set(patch: Partial<AppearanceSettings>): void {
    this.#assign({ ...this.settings, ...patch });
    saveAppearance(storage, this.settings);
    this.#apply();
  }

  reset(): void {
    this.set(DEFAULTS);
  }

  export(): string {
    return exportAppearance(this.settings);
  }

  /** Replace every setting from an exported file; throws with a reason when the file is not valid. */
  import(text: string): void {
    this.set(importAppearance(text));
  }

  #assign(s: AppearanceSettings): void {
    this.theme = s.theme;
    this.mode = s.mode;
    this.accent = s.accent;
    this.font = s.font;
    this.density = s.density;
    this.radius = s.radius;
    this.keycap = s.keycap;
    this.travelUnit = s.travelUnit;
    this.motion = s.motion;
    this.sidebar = s.sidebar;
  }

  #apply(): void {
    if (typeof document === 'undefined') return;
    applyRootState(document.documentElement, rootState(this.settings, this.#systemDark));
  }
}

export const appearance = new Appearance();

/** A travel distance (0.1 mm units) as the number shown to the user in their chosen unit. */
export function toDisplayTravel(tenths: number, unit: TravelUnit = appearance.travelUnit): number {
  return toDisplayTravelIn(tenths, unit);
}

export function travelUnitSuffix(unit: TravelUnit = appearance.travelUnit): string {
  return travelUnitSuffixIn(unit);
}

/** '1.2 mm' or '30%', in the user's chosen unit. */
export function formatTravel(tenths: number, unit: TravelUnit = appearance.travelUnit): string {
  return formatTravelIn(tenths, unit);
}
