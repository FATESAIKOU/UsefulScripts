/**
 * Scheduler for the AI rhythms (DESIGN-meeting §7). Time and timers are injected,
 * so tests run on a fake clock and never sleep.
 *
 * - offTopic every 10 s; digest every 60 s; switchReview runs right after a
 *   digest that reports topicSwitch.detected; button runs on user request.
 * - No new speech, no call: a rhythm whose cursor equals latestFinalSeq is skipped.
 * - Single-flight: at most one offTopic request in flight. Digest and switchReview
 *   share a write lock; a digest tick that finds the lock held is deferred.
 * - Failure backoff: the interval doubles per consecutive failure, capped at
 *   maxBackoffMs, and never shorter than a Retry-After hint.
 * - Pause freezes the remaining time of each periodic timer; resume restores it.
 * - Stop is terminal and aborts the in-flight signal; late replies are ignored.
 *
 * `execute(kind, { seq, signal, mode? })` must resolve to
 * `{ ok, switchDetected?, retryAfterMs? }`. It must settle on its own (the client
 * enforces its timeout); the scheduler has no timeout of its own.
 */
import { RHYTHM } from './ai-prompt.js';

export const DEFAULT_INTERVALS = Object.freeze({ [RHYTHM.OFF_TOPIC]: 10_000, [RHYTHM.DIGEST]: 60_000 });
export const DEFAULT_MAX_BACKOFF_MS = 300_000;

export function backoffDelay(baseMs, failures, { retryAfterMs = 0, maxMs = DEFAULT_MAX_BACKOFF_MS } = {}) {
  if (failures <= 0) return baseMs;
  const exponential = Math.min(maxMs, baseMs * 2 ** failures);
  return Math.max(exponential, retryAfterMs);
}

export function createAiScheduler({
  now,
  setTimer,
  clearTimer,
  execute,
  intervals = DEFAULT_INTERVALS,
  maxBackoffMs = DEFAULT_MAX_BACKOFF_MS,
}) {
  const OFF = RHYTHM.OFF_TOPIC;
  const DIGEST = RHYTHM.DIGEST;
  const SWITCH = RHYTHM.SWITCH_REVIEW;

  let running = false;
  let paused = false;
  let stopped = false;
  let generation = 0;
  let controller = null;
  let latestFinalSeq = 0;
  let writeLockHeld = false;
  let buttonBusy = false;
  const cursors = { [OFF]: 0, [DIGEST]: 0 };
  const inFlight = { [OFF]: false, [SWITCH]: false };
  const failures = { [OFF]: 0, [DIGEST]: 0 };
  const retryAfter = { [OFF]: 0, [DIGEST]: 0 };
  const timers = {}; // kind -> { id, dueAt }
  const remaining = {}; // kind -> ms left while paused

  function arm(kind, delayMs) {
    if (!running) return;
    if (paused) {
      remaining[kind] = delayMs;
      return;
    }
    if (timers[kind]) clearTimer(timers[kind].id);
    timers[kind] = { id: setTimer(() => fire(kind), delayMs), dueAt: now() + delayMs };
  }

  function nextDelay(kind) {
    return backoffDelay(intervals[kind], failures[kind], { retryAfterMs: retryAfter[kind], maxMs: maxBackoffMs });
  }

  function fire(kind) {
    timers[kind] = null;
    if (!running || paused) return;
    if (kind === OFF) fireOffTopic();
    else fireDigest();
  }

  // Calls execute once. Returns undefined when the scheduler was stopped meanwhile.
  async function invoke(kind, extra = {}) {
    const gen = generation;
    const seq = latestFinalSeq;
    const signal = controller.signal;
    if (kind in inFlight) inFlight[kind] = true;
    let reply;
    try {
      reply = await execute(kind, { seq, signal, ...extra });
    } catch {
      reply = null;
    }
    if (gen !== generation) return undefined;
    if (kind in inFlight) inFlight[kind] = false;
    return {
      ok: reply?.ok === true,
      switchDetected: reply?.ok === true && reply?.switchDetected === true,
      retryAfterMs: Number(reply?.retryAfterMs) || 0,
      seq,
    };
  }

  async function runPeriodic(kind) {
    const result = await invoke(kind);
    if (!result) return undefined;
    if (result.ok) {
      cursors[kind] = result.seq;
      failures[kind] = 0;
      retryAfter[kind] = 0;
    } else {
      failures[kind] += 1;
      retryAfter[kind] = result.retryAfterMs;
    }
    return result;
  }

  // The next tick is armed only when the previous call settles, so a periodic
  // rhythm never has two requests in flight (single-flight by construction).
  function fireOffTopic() {
    if (latestFinalSeq <= cursors[OFF]) {
      arm(OFF, nextDelay(OFF));
      return;
    }
    const gen = generation;
    runPeriodic(OFF).then(() => {
      if (gen === generation) arm(OFF, nextDelay(OFF));
    });
  }

  function fireDigest() {
    if (latestFinalSeq <= cursors[DIGEST]) {
      arm(DIGEST, nextDelay(DIGEST));
      return;
    }
    writeLockHeld = true;
    runDigestChain(generation);
  }

  // The digest timer is not armed while the chain runs, so ticks cannot pile up
  // behind the write lock; the next digest is due one interval after the chain ends.
  async function runDigestChain(gen) {
    const digest = await runPeriodic(DIGEST);
    if (gen !== generation) return;
    if (digest?.ok && digest.switchDetected) {
      const review = await invoke(SWITCH);
      if (gen !== generation) return;
      // The review has seen everything up to its seq, so the digest cursor catches up.
      if (review?.ok) cursors[DIGEST] = Math.max(cursors[DIGEST], review.seq);
    }
    writeLockHeld = false;
    arm(DIGEST, nextDelay(DIGEST));
  }

  function start() {
    if (running || stopped) return;
    running = true;
    controller = new AbortController();
    arm(OFF, intervals[OFF]);
    arm(DIGEST, intervals[DIGEST]);
  }

  function pause() {
    if (!running || paused) return;
    paused = true;
    for (const kind of [OFF, DIGEST]) {
      if (!timers[kind]) continue;
      remaining[kind] = Math.max(0, timers[kind].dueAt - now());
      clearTimer(timers[kind].id);
      timers[kind] = null;
    }
  }

  function resume() {
    if (!running || !paused) return;
    paused = false;
    for (const kind of Object.keys(remaining)) {
      const ms = remaining[kind];
      delete remaining[kind];
      arm(kind, ms);
    }
  }

  function stop() {
    if (stopped) return;
    stopped = true;
    running = false;
    paused = false;
    generation += 1;
    controller?.abort();
    for (const kind of Object.keys(timers)) {
      if (timers[kind]) clearTimer(timers[kind].id);
      timers[kind] = null;
    }
    for (const kind of Object.keys(remaining)) delete remaining[kind];
    inFlight[OFF] = false;
    inFlight[SWITCH] = false;
    writeLockHeld = false;
    buttonBusy = false;
  }

  function noteFinalSeq(seq) {
    if (Number.isFinite(seq) && seq > latestFinalSeq) latestFinalSeq = seq;
  }

  /** User button (深入／拓展／收斂). Rejected while busy, paused or stopped. */
  async function pressButton(mode) {
    if (stopped || !running) return { ok: false, code: 'stopped' };
    if (paused) return { ok: false, code: 'paused' };
    if (buttonBusy) return { ok: false, code: 'busy' };
    buttonBusy = true;
    const gen = generation;
    const reply = await invoke(RHYTHM.BUTTON, { mode });
    if (gen !== generation) return { ok: false, code: 'stopped' };
    buttonBusy = false;
    return reply;
  }

  function status() {
    return {
      running,
      paused,
      stopped,
      latestFinalSeq,
      cursors: { ...cursors },
      failures: { ...failures },
      inFlight: { ...inFlight, button: buttonBusy },
      writeLockHeld,
      armed: Object.keys(timers).filter((k) => timers[k]),
    };
  }

  return { start, pause, resume, stop, noteFinalSeq, pressButton, status };
}
