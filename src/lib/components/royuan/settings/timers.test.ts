import { expect, test } from 'bun:test';
import { MAX_MINUTES, timerMinutes, timerSeconds } from './timers';

test('Minute inputs preserve all timer seconds across the 16-bit wire range', () => {
  for (const seconds of [0, 1, 2, 59, 60, 61, 600, 17400, 65534, 65535]) {
    expect(timerSeconds(timerMinutes(seconds))).toBe(seconds);
  }
  expect(timerMinutes(17400)).toBe(290);
  expect(timerSeconds(0)).toBe(0);
  expect(timerSeconds(1.5)).toBe(90);
});

test('Invalid minutes cannot overflow the unsigned timer field', () => {
  for (const invalid of [NaN, Infinity, -1, MAX_MINUTES + 0.01]) expect(timerSeconds(invalid)).toBeUndefined();
  expect(timerSeconds(MAX_MINUTES)).toBe(65535);
});
