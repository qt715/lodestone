import { SUB_LAYERS } from '../../../protocol/royuan';
import { keyboard, type RoyuanSession } from '../../../state/keyboard.svelte';
import { attempt, run } from '../../../state/toast.svelte';
import { ADVANCED_COLUMNS, changedColumns, type AdvancedTable, type WritePlan } from './model';

class AdvancedStore {
  table = $state.raw<AdvancedTable | undefined>();
  pending = $state(0);
  profile = $state(-1);

  constructor(private readonly session: RoyuanSession) {}

  private serial<T>(op: () => Promise<T>): Promise<T | undefined> {
    this.pending++;
    return this.session
      .operation(async () => {
        if (keyboard.royuan === this.session) return op();
      })
      .finally(() => this.pending--);
  }

  reload(index?: number) {
    return this.serial(async () => {
      const { api, keycodes } = this.session;
      if (index !== undefined && keyboard.royuanProfile !== index) {
        if (!(await run('Switching profile', () => api.setProfile(index)))) return;
        if (keyboard.royuan !== this.session) return;
        keyboard.royuanProfile = index;
      }
      const profile = keyboard.royuanProfile;
      this.profile = profile;
      this.table = undefined;
      const table = await attempt('Reading advanced keys', async () => {
        const columns = {} as AdvancedTable['columns'];
        for (const column of ADVANCED_COLUMNS) columns[column] = await api.readColumn(column);
        const actions = await api.readDksActions();
        const layers = [];
        for (let i = 0; i < SUB_LAYERS; i++) {
          const layer = await api.readLayer(profile, 'base', i);
          keycodes.learn(layer);
          layers.push(layer);
        }
        return { columns, layers, actions };
      });
      if (keyboard.royuan === this.session) this.table = table;
    });
  }

  write(profile: number, plan: WritePlan) {
    return this.serial(async () => {
      const table = this.table;
      if (!table || this.profile !== profile || keyboard.royuanProfile !== profile) return false;
      const { api, keycodes } = this.session;
      const saved = await run('Saving advanced key settings', async () => {
        for (const { slot, sublayer, entry } of plan.keys) await api.writeKey(profile, 'base', slot, entry, sublayer);
        await api.writeKeySettings(plan.columns, plan.dks);
      });
      if (keyboard.royuan !== this.session) return false;
      // Even a failed save can leave earlier keymap entries committed; always read back attempted changes.
      const refreshed = await attempt('Reading advanced key settings', async () => {
        const columns = { ...table.columns };
        const layers = [...table.layers];
        for (const column of changedColumns(plan)) columns[column] = await api.readColumn(column);
        for (const i of new Set(plan.keys.map((key) => key.sublayer))) {
          layers[i] = await api.readLayer(profile, 'base', i);
          keycodes.learn(layers[i]);
        }
        const actions = plan.dks.length ? await api.readDksActions() : table.actions;
        return { columns, layers, actions };
      });
      if (keyboard.royuan === this.session) this.table = refreshed;
      return saved && !!refreshed;
    });
  }
}

const stores = new WeakMap<RoyuanSession, AdvancedStore>();
export function advancedFor(session: RoyuanSession): AdvancedStore {
  let store = stores.get(session);
  if (!store) stores.set(session, (store = new AdvancedStore(session)));
  return store;
}
