export const MAX_MINUTES = 65535 / 60;

export function timerMinutes(seconds: number): number {
  // Two decimal places are enough to round-trip whole seconds without loss.
  return Math.round((seconds / 60) * 100) / 100;
}

export function timerSeconds(minutes: number): number | undefined {
  if (!Number.isFinite(minutes) || minutes < 0 || minutes > MAX_MINUTES) return undefined;
  return Math.round(minutes * 60);
}
