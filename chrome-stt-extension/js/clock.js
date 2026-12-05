/**
 * Effective recording clock (pure).
 *
 * Only advances while recording is running. Pausing freezes it; resuming
 * continues from the frozen value. Gaps while the recognizer restarts after
 * an error are NOT paused (the audio source is still recording), so the
 * clock keeps running and timestamps stay aligned with the real recording.
 */

export function createClock() {
  return { baseMs: 0, runningSince: null };
}

export function startClock(clock, now) {
  if (clock.runningSince !== null) return clock;
  return { ...clock, runningSince: now };
}

export function pauseClock(clock, now) {
  if (clock.runningSince === null) return clock;
  return { baseMs: activeMs(clock, now), runningSince: null };
}

export function resumeClock(clock, now) {
  return startClock(clock, now);
}

export function activeMs(clock, now) {
  if (clock.runningSince === null) return clock.baseMs;
  return clock.baseMs + Math.max(0, now - clock.runningSince);
}
