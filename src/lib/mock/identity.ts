import { FEATURE, KC } from '../protocol/keychron';
import type { MockKeyboard } from './keyboard';

/** 0xA0-0xA3 as a K2 HE with the Lodestone firmware patches (firmware/keychron) answers them. */
export function installIdentity(kb: MockKeyboard): void {
  kb.on(KC.GET_PROTOCOL_VERSION, (d) => {
    d.set([0x02, 0, 2], 1);
    return d;
  });
  kb.on(KC.GET_FIRMWARE_VERSION, (d) => {
    d.fill(0, 1);
    d.set(new TextEncoder().encode('v1.2.1 2026-11-30-15:59:59'), 1);
    return d;
  });
  kb.on(KC.GET_SUPPORT_FEATURE, (d) => {
    const features =
      FEATURE.DEFAULT_LAYER |
      FEATURE.BLUETOOTH |
      FEATURE.P24G |
      FEATURE.ANALOG_MATRIX |
      FEATURE.STATE_NOTIFY |
      FEATURE.KEYCHRON_RGB |
      FEATURE.QUICK_START |
      FEATURE.NKRO;
    d.set([0, features & 0xff, features >> 8], 1);
    return d;
  });
  // The demo can't reboot; it acknowledges like the firmware does before dropping off USB.
  kb.on(KC.BOOTLOADER_JUMP, (d) => {
    if (new TextDecoder().decode(d.subarray(1, 5)) !== 'BOOT') d[0] = 0xff;
    return d;
  });
  kb.on(KC.GET_DEFAULT_LAYER, (d) => {
    d.set([2, 2], 1);
    return d;
  });
}
