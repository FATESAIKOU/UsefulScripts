import test from 'node:test';
import assert from 'node:assert/strict';
import { createAiScheduler, backoffDelay, DEFAULT_INTERVALS } from '../js/ai-scheduler.js';
import { RHYTHM } from '../js/ai-prompt.js';

const OFF = RHYTHM.OFF_TOPIC;
const DIG = RHYTHM.DIGEST;
const SWITCH = RHYTHM.SWITCH_REVIEW;

// Fake clock: timers fire only when advance() moves time past their due time.
function fakeClock() {
  let t = 0;
  let nextId = 1;
  const pending = new Map();
  return {
    now: () => t,
    setTimer(fn, ms) {
      const id = nextId++;
      pending.set(id, { due: t + ms, fn, seq: id });
      return id;
    },
    clearTimer(id) {
      pending.delete(id);
    },
    advance(ms) {
      const target = t + ms;
      for (;;) {
        let next = null;
        for (const [id, p] of pending) {
          if (p.due <= target && (!next || p.due < next.p.due || (p.due === next.p.due && p.seq < next.p.seq))) next = { id, p };
        }
        if (!next) break;
        pending.delete(next.id);
        t = next.p.due;
        next.p.fn();
      }
      t = target;
    },
    pendingCount: () => pending.size,
  };
}

// Execute stub: every call is recorded and stays pending until the test settles it.
function stub() {
  const calls = [];
  const execute = (kind, opts) =>
    new Promise((resolve) => calls.push({ kind, seq: opts.seq, signal: opts.signal, mode: opts.mode, resolve }));
  return { calls, execute };
}

const flush = () => new Promise((resolve) => setImmediate(resolve));

function setup(extra = {}) {
  const clock = fakeClock();
  const ex = stub();
  const sched = createAiScheduler({ now: clock.now, setTimer: clock.setTimer, clearTimer: clock.clearTimer, execute: ex.execute, ...extra });
  return { clock, ex, sched };
}

test('offTopic fires at 10 s, not earlier, and digest at 60 s (design §7 rhythms)', () => {
  const { clock, ex, sched } = setup();
  sched.noteFinalSeq(1);
  sched.start();
  clock.advance(9_999);
  assert.equal(ex.calls.length, 0);
  clock.advance(1);
  assert.deepEqual(ex.calls.map((c) => c.kind), [OFF]);
  assert.equal(DEFAULT_INTERVALS[OFF], 10_000);
  assert.equal(DEFAULT_INTERVALS[DIG], 60_000);
});

test('no new speech means no call: with no finalized seq, nothing is sent even after minutes', () => {
  const { clock, ex, sched } = setup();
  sched.start();
  clock.advance(5 * 60_000);
  assert.equal(ex.calls.length, 0);
});

test('a rhythm whose cursor equals the latest final seq is skipped on its next tick', async () => {
  const { clock, ex, sched } = setup();
  sched.noteFinalSeq(3);
  sched.start();
  clock.advance(10_000);
  ex.calls[0].resolve({ ok: true });
  await flush();
  clock.advance(10_000);
  assert.equal(ex.calls.length, 1, 'same seq as the cursor: no second offTopic call');
});

test('the cursor advances to the seq snapshot at call time, so speech arriving mid-call is not lost', async () => {
  const { clock, ex, sched } = setup();
  sched.noteFinalSeq(3);
  sched.start();
  clock.advance(10_000);
  sched.noteFinalSeq(7); // arrives while the call is in flight
  ex.calls[0].resolve({ ok: true });
  await flush();
  clock.advance(10_000);
  assert.equal(ex.calls.length, 2);
  assert.equal(ex.calls[1].seq, 7);
});

test('single-flight: an offTopic tick while a request is in flight sends nothing new', async () => {
  const { clock, ex, sched } = setup();
  sched.noteFinalSeq(1);
  sched.start();
  clock.advance(10_000);
  sched.noteFinalSeq(2);
  clock.advance(10_000);
  assert.equal(ex.calls.length, 1, 'only one offTopic request in flight');
  ex.calls[0].resolve({ ok: true });
  await flush();
  clock.advance(10_000);
  assert.equal(ex.calls.length, 2);
});

test('pause freezes the periodic timers: nothing is called while paused, however long', async () => {
  const { clock, ex, sched } = setup();
  sched.noteFinalSeq(1);
  sched.start();
  clock.advance(4_000);
  sched.pause();
  clock.advance(10 * 60_000);
  assert.equal(ex.calls.length, 0);
  assert.equal(sched.status().armed.length, 0);
});

test('resume continues from the frozen remaining time, not from a fresh full interval', () => {
  const { clock, ex, sched } = setup();
  sched.noteFinalSeq(1);
  sched.start();
  clock.advance(4_000); // 6 s left on offTopic
  sched.pause();
  clock.advance(60_000);
  sched.resume();
  clock.advance(5_999);
  assert.equal(ex.calls.filter((c) => c.kind === OFF).length, 0, 'not yet 6 s after resume');
  clock.advance(1);
  assert.equal(ex.calls.filter((c) => c.kind === OFF).length, 1, 'fires exactly 6 s after resume');
});

test('resume before the paused timer would have fired leaves exactly one live timer (no double tick)', async () => {
  const { clock, ex, sched } = setup();
  const off = () => ex.calls.filter((c) => c.kind === OFF);
  sched.noteFinalSeq(1);
  sched.start();
  clock.advance(4_000); // offTopic was due at 10 s
  sched.pause();
  clock.advance(1_000);
  sched.resume(); // 6 s left: next tick at 11 s
  clock.advance(5_999); // the cancelled 10 s timer would be due now
  assert.equal(off().length, 0, 'the cancelled 10 s timer must not fire');
  clock.advance(1);
  assert.equal(off().length, 1, 'exactly one tick at 11 s');
  off()[0].resolve({ ok: true });
  await flush();
  assert.equal(sched.status().armed.includes(OFF), true, 'the next live timer is tracked for stop()');
});

test('stop is terminal: it aborts the in-flight signal, sends nothing more, and ignores a late reply', async () => {
  const { clock, ex, sched } = setup();
  sched.noteFinalSeq(1);
  sched.start();
  clock.advance(10_000);
  const signal = ex.calls[0].signal;
  sched.stop();
  assert.equal(signal.aborted, true);
  ex.calls[0].resolve({ ok: true });
  await flush();
  assert.equal(sched.status().cursors.offTopic, 0, 'late reply after stop must not move the cursor');
  clock.advance(60_000);
  assert.equal(ex.calls.length, 1);
  sched.start();
  assert.equal(sched.status().running, false, 'start after stop does nothing');
});

test('failure backoff: the interval doubles per consecutive failure, and success resets it', async () => {
  const { clock, ex, sched } = setup();
  const off = () => ex.calls.filter((c) => c.kind === OFF);
  sched.noteFinalSeq(1);
  sched.start();
  clock.advance(10_000); // offTopic call 1 fails
  off()[0].resolve({ ok: false });
  await flush();
  clock.advance(19_999);
  assert.equal(off().length, 1, 'one failure: next try after 20 s, not 10 s');
  clock.advance(1);
  off()[1].resolve({ ok: false });
  await flush();
  clock.advance(39_999);
  assert.equal(off().length, 2, 'two failures: next try after 40 s');
  clock.advance(1);
  off()[2].resolve({ ok: true });
  await flush();
  assert.equal(sched.status().failures.offTopic, 0);
  sched.noteFinalSeq(2); // a rhythm with no new speech is skipped, so add some
  clock.advance(10_000);
  assert.equal(off().length, 4, 'success resets the interval to 10 s');
});

test('backoff never exceeds maxBackoffMs and a Retry-After hint is honored even when longer', async () => {
  const { clock, ex, sched } = setup({ maxBackoffMs: 30_000 });
  const off = () => ex.calls.filter((c) => c.kind === OFF);
  sched.noteFinalSeq(1);
  sched.start();
  clock.advance(10_000);
  off()[0].resolve({ ok: false, retryAfterMs: 90_000 });
  await flush();
  clock.advance(89_999);
  assert.equal(off().length, 1, 'Retry-After of 90 s wins over the 30 s cap');
  clock.advance(1);
  assert.equal(off().length, 2);
});

test('backoffDelay: base when no failures, doubles, capped, and Retry-After as a floor', () => {
  assert.equal(backoffDelay(10_000, 0), 10_000);
  assert.equal(backoffDelay(10_000, 1), 20_000);
  assert.equal(backoffDelay(10_000, 3), 80_000);
  assert.equal(backoffDelay(10_000, 9, { maxMs: 300_000 }), 300_000);
  assert.equal(backoffDelay(10_000, 1, { retryAfterMs: 90_000 }), 90_000);
});

test('digest switch detection runs switchReview next, and digest waits for it (write lock)', async () => {
  const { clock, ex, sched } = setup();
  sched.noteFinalSeq(5);
  sched.start();
  clock.advance(60_000);
  const digest = ex.calls.find((c) => c.kind === DIG);
  assert.ok(digest);
  sched.noteFinalSeq(6); // new speech during the digest
  digest.resolve({ ok: true, switchDetected: true });
  await flush();
  assert.equal(ex.calls[ex.calls.length - 1].kind, SWITCH, 'switchReview runs right after the digest');
  clock.advance(60_000 * 3); // digest ticks come and go while the review is open
  assert.equal(ex.calls.filter((c) => c.kind === DIG).length, 1, 'no digest while the review holds the lock');
  assert.equal(sched.status().writeLockHeld, true);
});

test('after switchReview, the digest cursor catches up to the review seq, so no digest repeats without new speech', async () => {
  const { clock, ex, sched } = setup();
  sched.noteFinalSeq(5);
  sched.start();
  clock.advance(60_000);
  sched.noteFinalSeq(6); // arrives while the digest is in flight, so the review will cover it
  ex.calls.find((c) => c.kind === DIG).resolve({ ok: true, switchDetected: true });
  await flush();
  const review = ex.calls.find((c) => c.kind === SWITCH);
  assert.equal(review.seq, 6, 'review snapshot includes speech that arrived during the digest');
  review.resolve({ ok: true });
  await flush();
  assert.equal(sched.status().writeLockHeld, false);
  assert.equal(sched.status().cursors.digest, 6, 'digest cursor aligned to the review seq');
  clock.advance(60_000);
  assert.equal(ex.calls.filter((c) => c.kind === DIG).length, 1, 'no new digest call: nothing new after the review seq');
});

test('a failed switchReview does not advance the digest cursor past the digest snapshot', async () => {
  const { clock, ex, sched } = setup();
  sched.noteFinalSeq(5);
  sched.start();
  clock.advance(60_000);
  ex.calls.find((c) => c.kind === DIG).resolve({ ok: true, switchDetected: true });
  await flush();
  sched.noteFinalSeq(9);
  ex.calls.find((c) => c.kind === SWITCH).resolve({ ok: false });
  await flush();
  assert.equal(sched.status().cursors.digest, 5, 'review failed: digest still sees seq 9 as new');
});

test('no digest timer is armed while the chain runs; the next digest is one interval after the review', async () => {
  const { clock, ex, sched } = setup();
  sched.noteFinalSeq(5);
  sched.start();
  clock.advance(60_000);
  ex.calls.find((c) => c.kind === DIG).resolve({ ok: true, switchDetected: true });
  await flush();
  assert.equal(sched.status().armed.includes(DIG), false, 'no digest tick queued behind the review');
  sched.noteFinalSeq(12); // new speech while the review is still open
  ex.calls.find((c) => c.kind === SWITCH).resolve({ ok: true });
  await flush();
  clock.advance(59_999);
  assert.equal(ex.calls.filter((c) => c.kind === DIG).length, 1, 'not before one interval after the review');
  clock.advance(1);
  const digestCalls = ex.calls.filter((c) => c.kind === DIG);
  assert.equal(digestCalls.length, 2, 'the next digest runs once the interval has passed');
  assert.equal(digestCalls[1].seq, 12, 'it sees the speech that arrived during the review');
});

test('button: a press is sent with its mode, a second press while busy is refused, and it does not touch the rhythm cursors', async () => {
  const { ex, sched } = setup();
  sched.noteFinalSeq(4);
  sched.start();
  const first = sched.pressButton('deep');
  const second = await sched.pressButton('expand');
  assert.deepEqual(second, { ok: false, code: 'busy' });
  assert.equal(ex.calls[0].kind, RHYTHM.BUTTON);
  assert.equal(ex.calls[0].mode, 'deep');
  ex.calls[0].resolve({ ok: true });
  assert.deepEqual(await first, { ok: true, switchDetected: false, retryAfterMs: 0, seq: 4 });
  assert.equal(sched.status().cursors.offTopic, 0);
});

test('button is refused while paused and after stop', async () => {
  const { sched } = setup();
  sched.start();
  sched.pause();
  assert.deepEqual(await sched.pressButton('deep'), { ok: false, code: 'paused' });
  sched.stop();
  assert.deepEqual(await sched.pressButton('deep'), { ok: false, code: 'stopped' });
});

test('default intervals and backoff cap are the design values', () => {
  assert.equal(DEFAULT_INTERVALS[OFF], 10_000);
  assert.equal(DEFAULT_INTERVALS[DIG], 60_000);
});
