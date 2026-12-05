/**
 * Pure restart policy for SpeechRecognition.
 *
 * Distinguishes short-window consecutive failures from occasional `no-speech`
 * events during long meetings, ignores stale recognition generations, and
 * refuses to restart on fatal errors.
 */

export const FATAL_ERRORS = new Set([
  'not-allowed',
  'service-not-allowed',
  'language-not-supported',
  'audio-capture',
  'track-ended',
]);

export const DEFAULT_POLICY = Object.freeze({
  maxFailures: 5,
  windowMs: 60_000,
  baseDelayMs: 300,
  maxDelayMs: 5_000,
});

export function createRestartTracker(policy = DEFAULT_POLICY) {
  return {
    generation: 0,
    failureTimestamps: [],
    lastError: null,
    sawNoSpeech: false,
    policy: { ...DEFAULT_POLICY, ...policy },
  };
}

export function nextGeneration(tracker) {
  return {
    ...tracker,
    generation: tracker.generation + 1,
  };
}

export function isCurrentGeneration(tracker, generation) {
  return tracker.generation === generation;
}

export function isFatalError(errorCode) {
  return FATAL_ERRORS.has(errorCode);
}

/**
 * Record a recognition error.
 * `no-speech` is non-fatal and does not count as a hard failure if followed
 * by normal recognition, though consecutive `onend`s without results still
 * respect the window.
 */
export function recordError(tracker, errorCode) {
  return {
    ...tracker,
    lastError: errorCode,
    sawNoSpeech: errorCode === 'no-speech' ? true : tracker.sawNoSpeech,
  };
}

/**
 * Call when valid speech recognition results arrive.
 * Resets consecutive failure history so long meetings with occasional
 * `no-speech` do not accumulate toward the restart cap.
 */
export function recordRecognitionSuccess(tracker) {
  if (tracker.failureTimestamps.length === 0 && !tracker.sawNoSpeech && tracker.lastError === null) {
    return tracker;
  }
  return {
    ...tracker,
    failureTimestamps: [],
    lastError: null,
    sawNoSpeech: false,
  };
}

/**
 * Decide whether to restart on `onend` for a given generation.
 * @returns {{ shouldRestart: boolean, delayMs: number, reason: string, tracker: ReturnType<typeof createRestartTracker> }}
 */
export function evaluateRestart(tracker, { generation, userWantsRecording, trackLive, now = Date.now() }) {
  if (!isCurrentGeneration(tracker, generation)) {
    return { shouldRestart: false, delayMs: 0, reason: 'stale-generation', tracker };
  }
  if (!userWantsRecording) {
    return { shouldRestart: false, delayMs: 0, reason: 'user-stopped', tracker };
  }
  if (!trackLive) {
    return { shouldRestart: false, delayMs: 0, reason: 'track-ended', tracker };
  }
  if (tracker.lastError && isFatalError(tracker.lastError)) {
    return { shouldRestart: false, delayMs: 0, reason: `fatal-error:${tracker.lastError}`, tracker };
  }

  const { maxFailures, windowMs, baseDelayMs, maxDelayMs } = tracker.policy;
  const recentFailures = tracker.failureTimestamps.filter((ts) => now - ts <= windowMs);
  recentFailures.push(now);

  const nextTracker = {
    ...tracker,
    failureTimestamps: recentFailures,
    lastError: null,
  };

  if (recentFailures.length > maxFailures) {
    return {
      shouldRestart: false,
      delayMs: 0,
      reason: 'max-failures-exceeded',
      tracker: nextTracker,
    };
  }

  const delayMs = Math.min(baseDelayMs * Math.pow(2, recentFailures.length - 1), maxDelayMs);
  return {
    shouldRestart: true,
    delayMs,
    reason: 'retry',
    tracker: nextTracker,
  };
}
