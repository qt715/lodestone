import { GC_MASK_XINPUT, type CurvePoint } from '../../protocol/analog';
import { keyboard } from '../../state/keyboard.svelte';
import { attempt, run } from '../../state/toast.svelte';

/**
 * Keyboard-wide game controller settings (not per profile): output mode bits and the analog curve.
 * The firmware writes both to EEPROM itself, so there is no profile save step.
 */
class ControllerState {
  mode = $state<number | null>(null);
  curve = $state.raw<CurvePoint[] | null>(null);
  private loadedGeneration = -1;

  get xinput(): boolean {
    return ((this.mode ?? 0) & GC_MASK_XINPUT) !== 0;
  }

  async ensureLoaded(): Promise<void> {
    const analog = keyboard.analog;
    if (!analog || this.loadedGeneration === keyboard.generation) return;
    this.loadedGeneration = keyboard.generation;
    this.mode = (await attempt('Reading game controller mode', () => analog.getGameControllerMode())) ?? null;
    this.curve = (await attempt('Reading analog curve', () => analog.getCurve())) ?? null;
  }

  async setMode(mode: number): Promise<void> {
    const analog = keyboard.analog;
    if (!analog) return;
    // SET_GAME_CONTROLLER_MODE has no status byte (the firmware leaves the echo), so read the mode back.
    await run('Changing game controller mode', () => analog.setGameControllerMode(mode));
    this.mode = (await attempt('Reading game controller mode', () => analog.getGameControllerMode())) ?? this.mode;
  }

  async setCurve(points: CurvePoint[]): Promise<boolean> {
    const analog = keyboard.analog;
    if (!analog) return false;
    const ok = await run('Saving analog curve', () => analog.setCurve(points));
    this.curve = (await attempt('Reading analog curve', () => analog.getCurve())) ?? this.curve;
    return ok;
  }
}

export const controller = new ControllerState();
