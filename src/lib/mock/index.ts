import type { KeyboardDefinition } from '../device/layout';
import { installAnalog } from './analog';
import { installIdentity } from './identity';
import { MockKeyboard } from './keyboard';
import { installMisc } from './misc';
import { installRgb } from './rgb';
import { installVia } from './via';

export { MockKeyboard };

export function createMockKeyboard(definition: KeyboardDefinition, kind: 'keychron' | 'via' = 'keychron'): MockKeyboard {
  const kb = new MockKeyboard(definition);
  installVia(kb, kind === 'via');
  installRgb(kb, kind === 'keychron');
  if (kind === 'keychron') {
    installIdentity(kb);
    installMisc(kb);
    installAnalog(kb);
  }
  return kb;
}
