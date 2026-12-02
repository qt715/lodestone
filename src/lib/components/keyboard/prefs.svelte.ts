const STORAGE_KEY = 'lodestone.keyboard.pressToSelect';
const storage = typeof localStorage === 'undefined' ? undefined : localStorage;

/**
 * Whether pressing keys on a physical keyboard selects them on boards that support it. Shared by
 * every board and persisted in localStorage (the web build and the desktop webview both have it).
 */
class PressToSelect {
  enabled = $state(storage?.getItem(STORAGE_KEY) !== 'off');

  set(on: boolean): void {
    this.enabled = on;
    storage?.setItem(STORAGE_KEY, on ? 'on' : 'off');
  }
}

export const pressToSelect = new PressToSelect();
