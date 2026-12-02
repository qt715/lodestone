import { ID_UNHANDLED } from '../hid/transport';
import { KC } from '../protocol/keychron';
import { MISC, MISC_FEATURE } from '../protocol/misc';
import type { MockKeyboard } from './keyboard';

export function installMisc(kb: MockKeyboard): void {
  const features = MISC_FEATURE.DFU_INFO | MISC_FEATURE.LANGUAGE | MISC_FEATURE.WIRELESS | (1 << 6) | MISC_FEATURE.NKRO;
  const chip = new TextEncoder().encode('"STM32F401"');
  let backlight = 600;
  let sleep = 7200;
  let language = 0;

  kb.on(KC.MISC_CMD_GROUP, (report) => {
    const view = new DataView(report.buffer, report.byteOffset, report.byteLength);
    const command = report[1];
    switch (command) {
      case MISC.VERSION:
        report.set([0, 2, 0, features], 2);
        break;
      case MISC.DFU_INFO:
        report.set([0, 1, chip.length, ...chip, 2, 1, 1], 2);
        break;
      case MISC.LANGUAGE_GET:
        report.set([0, language], 2);
        break;
      case MISC.LANGUAGE_SET:
        language = report[2];
        report[2] = 0;
        break;
      case MISC.WIRELESS_GET:
        report[2] = 0;
        view.setUint16(3, backlight, true);
        view.setUint16(5, sleep, true);
        break;
      case MISC.WIRELESS_SET: {
        const nextBacklight = view.getUint16(2, true);
        const nextSleep = view.getUint16(4, true);
        if (nextBacklight < 5 || nextSleep < 60) {
          report[2] = 1;
          break;
        }
        backlight = nextBacklight;
        sleep = nextSleep;
        report[2] = 0;
        break;
      }
      case MISC.NKRO_GET:
        report.set([0, 4], 2);
        break;
      case MISC.NKRO_SET:
        report[2] = 1;
        break;
      default:
        report[0] = ID_UNHANDLED;
        report[1] = 0;
    }
    return report;
  });
}
