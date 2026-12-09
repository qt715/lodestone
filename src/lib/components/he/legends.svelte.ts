import { keyId, type LayoutKey } from '../../device/layout';
import { keycodeLabel } from '../../keycodes';
import { FEATURE, getActiveLayers } from '../../protocol/keychron';
import { RoyuanKeymap } from '../../protocol/royuan-keymap';
import { ViaApi } from '../../protocol/via';
import { keyboard } from '../../state/keyboard.svelte';
import { attempt } from '../../state/toast.svelte';

// HID usages of the basic letter keycodes (KC_A = 0x04 ... KC_Z = 0x1D).
const KC_A = 0x04;
const KC_Z = 0x1d;
const WASD = [0x1a, 0x04, 0x16, 0x07];

/**
 * Keycap legends and keycode-based quick selections for the HE panels, read from the base layer the
 * keyboard currently types on (the DIP switch picks Mac or Windows base), so a remapped board selects
 * what its caps say rather than fixed matrix positions.
 */
class Legends {
  /** Keycode per `"row,col"` on the active base layer; empty until loaded or when reading failed. */
  codes = $state.raw<Map<string, number>>(new Map());
  layer = $state(0);
  private loadedGeneration = -1;
  private loading = false;

  async ensureLoaded(): Promise<void> {
    const { transport, definition, royuan } = keyboard;
    if ((!transport && !royuan) || !definition || this.loading || this.loadedGeneration === keyboard.generation) return;
    this.loading = true;
    try {
      let layer = 0;
      let flat: Uint16Array | undefined;
      if (royuan) {
        // Layer 0 of the flat map is the base layer of the active profile.
        const keymap = new RoyuanKeymap(royuan.api, royuan.model, royuan.keycodes, keyboard.royuanProfile);
        flat = await attempt('Reading keymap', () => keymap.getKeymap());
      } else if (transport) {
        if (keyboard.hasFeature(FEATURE.DEFAULT_LAYER))
          layer = (await attempt('Reading active layer', () => getActiveLayers(transport)))?.defaultLayer ?? 0;
        flat = await attempt('Reading keymap', () => new ViaApi(transport, definition.rows, definition.cols).getLayer(layer));
      }
      if (!flat) return;
      const codes = new Map<string, number>();
      for (const key of definition.keys) codes.set(keyId(key), flat[key.row * definition.cols + key.col]);
      this.codes = codes;
      this.layer = layer;
      this.loadedGeneration = keyboard.generation;
    } finally {
      this.loading = false;
    }
  }

  label(key: LayoutKey): string {
    const kc = this.codes.get(keyId(key));
    return kc === undefined ? '' : keycodeLabel(kc, keyboard.definition?.customKeycodes);
  }

  /** Ids of the keys whose keycode passes `test`. */
  select(test: (kc: number) => boolean): Set<string> {
    const out = new Set<string>();
    for (const [id, kc] of this.codes) if (test(kc)) out.add(id);
    return out;
  }

  letters(): Set<string> {
    return this.select((kc) => kc >= KC_A && kc <= KC_Z);
  }

  wasd(): Set<string> {
    return this.select((kc) => WASD.includes(kc));
  }
}

export const legends = new Legends();
