import { decodeProfile, type Profile, type ProfilesInfo } from '../protocol/analog';
import { keyboard } from './keyboard.svelte';
import { attempt, run, toasts } from './toast.svelte';

/**
 * HE profiles shared by the Performance, Advanced keys and Live travel panels.
 * Panels change settings through `keyboard.analog`, then call `refresh(index)` so everyone sees the
 * firmware's view, and `save(index)` to persist (the firmware keeps edits in RAM until saved).
 */
class ProfilesState {
  info = $state.raw<ProfilesInfo | null>(null);
  list = $state.raw<Profile[]>([]);
  loading = $state(false);
  /** Profile being edited in the UI (not necessarily the active one on the keyboard). */
  editing = $state(0);
  private loadedGeneration = -1;

  get active(): number {
    return this.info?.current ?? 0;
  }

  get current(): Profile | undefined {
    return this.list[this.editing];
  }

  /** Load all profiles once per connection; safe to call from every panel's mount. */
  async ensureLoaded(): Promise<void> {
    if (!keyboard.analog || this.loadedGeneration === keyboard.generation || this.loading) return;
    await this.reloadAll();
  }

  async reloadAll(): Promise<void> {
    const analog = keyboard.analog;
    if (!analog) return;
    this.loading = true;
    try {
      const info = await attempt('Reading profiles', () => analog.getProfilesInfo());
      if (!info) return;
      const list: Profile[] = [];
      for (let i = 0; i < info.count; i++) {
        const raw = await attempt(`Reading profile ${i + 1}`, () => analog.getProfileRaw(i, info.size));
        if (!raw) return;
        list.push(decodeProfile(raw, analog.rows, analog.cols, info.dksCount, info.socdCount));
      }
      this.info = info;
      this.list = list;
      this.editing = info.current;
      this.loadedGeneration = keyboard.generation;
    } finally {
      this.loading = false;
    }
  }

  /** Re-read one profile after changing it. */
  async refresh(index = this.editing): Promise<void> {
    const analog = keyboard.analog;
    const info = this.info;
    if (!analog || !info) return;
    const raw = await attempt('Reading profile', () => analog.getProfileRaw(index, info.size));
    if (!raw) return;
    const list = this.list.slice();
    list[index] = decodeProfile(raw, analog.rows, analog.cols, info.dksCount, info.socdCount);
    this.list = list;
  }

  /** Make a profile the keyboard's active one (also what the editor shows). */
  async activate(index: number): Promise<void> {
    const analog = keyboard.analog;
    if (!analog || !this.info) return;
    if (!(await run('Switching profile', () => analog.selectProfile(index)))) return;
    this.info = { ...this.info, current: index };
    this.editing = index;
  }

  /**
   * Apply a change to profile `index`, persist it and re-read it. `op` talks to `keyboard.analog`.
   * Returns false when any step failed (already reported as a toast).
   */
  async change(index: number, what: string, op: () => Promise<unknown>): Promise<boolean> {
    const analog = keyboard.analog;
    if (!analog) return false;
    // Multi-step ops can fail halfway; the steps that landed sit in the keyboard's RAM, so re-read
    // even on failure to keep the UI truthful (they get saved with the next successful change).
    const ok = (await run(what, op)) && (await run('Saving profile', () => analog.saveProfile(index)));
    await this.refresh(index);
    return ok;
  }

  async rename(index: number, name: string): Promise<void> {
    const analog = keyboard.analog;
    if (!analog) return;
    if (await this.change(index, 'Renaming profile', () => analog.setProfileName(index, name))) toasts.push('Profile renamed', 'success');
  }

  async reset(index: number): Promise<void> {
    const analog = keyboard.analog;
    if (!analog) return;
    if (!(await run('Resetting profile', () => analog.resetProfile(index)))) return;
    await this.refresh(index);
    toasts.push(`Profile ${index + 1} reset to defaults`, 'success');
  }
}

export const profiles = new ProfilesState();
