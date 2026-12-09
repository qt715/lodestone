import type { KeyboardDefinition, LayoutKey } from '../../device/layout';
import { keyId } from '../../device/layout';
import { keycodeLabel } from '../../keycodes';
import { entryAt, type SwitchTable } from '../../protocol/royuan';
import { keyboard, type RoyuanSession } from '../../state/keyboard.svelte';
import { attempt, run } from '../../state/toast.svelte';
import { patchTable, planWrites, switchSlot, type SwitchEdit } from './travel';

class Switches {
  table = $state.raw<SwitchTable | undefined>();
  codes = $state.raw<Map<string, number>>(new Map());
  profile = $state(-1);
  pending = $state(0);

  constructor(private readonly session: RoyuanSession) {}

  private serial(op: () => Promise<void>): Promise<void> {
    this.pending++;
    return this.session
      .operation(async () => {
        if (keyboard.royuan === this.session) await op();
      })
      .finally(() => this.pending--);
  }

  reload(definition: KeyboardDefinition, index?: number): Promise<void> {
    return this.serial(async () => {
      const { api, keycodes } = this.session;
      if (index !== undefined && index !== keyboard.royuanProfile) {
        if (!(await run('Switching profile', () => api.setProfile(index)))) return;
        if (keyboard.royuan !== this.session) return;
        keyboard.royuanProfile = index;
      }
      this.profile = keyboard.royuanProfile;
      this.table = undefined;
      this.codes = new Map();
      this.table = await attempt('Reading switch settings', () => api.readSwitches());
      const layer = await attempt('Reading keymap', () => api.readLayer(this.profile, 'base'));
      if (!layer) return;
      keycodes.learn(layer);
      this.codes = new Map(
        definition.keys.flatMap((key) => {
          const slot = switchSlot(key);
          return slot === undefined ? [] : [[keyId(key), keycodes.toKeycode(entryAt(layer, slot), 'base')]];
        }),
      );
    });
  }

  label(key: LayoutKey): string {
    const code = this.codes.get(keyId(key));
    return code === undefined ? keyId(key) : keycodeLabel(code, this.session.keycodes.customKeycodes);
  }

  edit(profile: number, slots: readonly number[], edit: SwitchEdit): Promise<void> {
    return this.serial(async () => {
      if (!this.table || this.profile !== profile || keyboard.royuanProfile !== profile) return;
      const table = this.table;
      const writes = planWrites(table, slots, edit);
      if (!writes.length) return;
      if (await run('Saving switch settings', () => this.session.api.writeSwitches(table, writes))) {
        this.table = patchTable(table, writes);
      } else {
        this.table = await attempt('Reading switch settings', () => this.session.api.readSwitches());
      }
    });
  }
}

// An editor may be unmounted while a commit is in flight. Share its queue with the next panel so its
// switch read cannot race the previous panel's writes or profile change.
const stores = new WeakMap<RoyuanSession, Switches>();
export function switchesFor(session: RoyuanSession): Switches {
  let store = stores.get(session);
  if (!store) stores.set(session, (store = new Switches(session)));
  return store;
}
