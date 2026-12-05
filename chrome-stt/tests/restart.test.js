import test from 'node:test';
import assert from 'node:assert/strict';
import {
  createRestartTracker,
  nextGeneration,
  recordError,
  recordRecognitionSuccess,
  evaluateRestart,
} from '../js/restart.js';

test('consecutive failures hit cap within window and stop restarting', () => {
  let tracker = nextGeneration(createRestartTracker({ maxFailures: 3, windowMs: 60_000, baseDelayMs: 100, maxDelayMs: 1000 }));
  const gen = tracker.generation;

  for (let i = 0; i < 3; i += 1) {
    const res = evaluateRestart(tracker, {
      generation: gen,
      userWantsRecording: true,
      trackLive: true,
      now: 1000 + i * 1000,
    });
    assert.equal(res.shouldRestart, true);
    tracker = res.tracker;
  }

  // 4th failure within window exceeds maxFailures (3)
  const capped = evaluateRestart(tracker, {
    generation: gen,
    userWantsRecording: true,
    trackLive: true,
    now: 5000,
  });
  assert.equal(capped.shouldRestart, false);
  assert.equal(capped.reason, 'max-failures-exceeded');
});

test('no-speech followed by normal recognition resets failure count for long meetings', () => {
  let tracker = nextGeneration(createRestartTracker({ maxFailures: 3, windowMs: 60_000, baseDelayMs: 100, maxDelayMs: 1000 }));
  const gen = tracker.generation;

  // Simulate 2 no-speech restarts
  for (let i = 0; i < 2; i += 1) {
    tracker = recordError(tracker, 'no-speech');
    const res = evaluateRestart(tracker, {
      generation: gen,
      userWantsRecording: true,
      trackLive: true,
      now: 1000 + i * 1000,
    });
    assert.equal(res.shouldRestart, true);
    tracker = res.tracker;
  }

  // Normal recognition arrives -> resets failure history
  tracker = recordRecognitionSuccess(tracker);
  assert.equal(tracker.failureTimestamps.length, 0);

  // Can survive another 3 restarts later in the meeting
  for (let i = 0; i < 3; i += 1) {
    tracker = recordError(tracker, 'no-speech');
    const res = evaluateRestart(tracker, {
      generation: gen,
      userWantsRecording: true,
      trackLive: true,
      now: 10_000 + i * 1000,
    });
    assert.equal(res.shouldRestart, true);
    tracker = res.tracker;
  }
});

test('fatal errors never restart', () => {
  for (const fatal of ['not-allowed', 'language-not-supported', 'track-ended']) {
    let tracker = nextGeneration(createRestartTracker());
    tracker = recordError(tracker, fatal);
    const res = evaluateRestart(tracker, {
      generation: tracker.generation,
      userWantsRecording: true,
      trackLive: true,
      now: 1000,
    });
    assert.equal(res.shouldRestart, false);
    assert.equal(res.reason, `fatal-error:${fatal}`);
  }
});

test('stale generation onend is ignored', () => {
  let tracker = nextGeneration(createRestartTracker());
  const oldGen = tracker.generation;
  tracker = nextGeneration(tracker);

  const res = evaluateRestart(tracker, {
    generation: oldGen,
    userWantsRecording: true,
    trackLive: true,
    now: 1000,
  });
  assert.equal(res.shouldRestart, false);
  assert.equal(res.reason, 'stale-generation');
});

test('monotonic generation across Start/Stop ignores stale onend from previous Start', () => {
  let tracker = createRestartTracker();
  tracker = nextGeneration(tracker);
  const firstStartGen = tracker.generation;
  assert.equal(firstStartGen, 1);

  // Simulate Stop -> Start preserving generation
  tracker = {
    ...createRestartTracker(),
    generation: tracker.generation,
  };
  tracker = nextGeneration(tracker);
  const secondStartGen = tracker.generation;
  assert.equal(secondStartGen, 2);

  const oldOnEnd = evaluateRestart(tracker, {
    generation: firstStartGen,
    userWantsRecording: true,
    trackLive: true,
    now: 1000,
  });
  assert.equal(oldOnEnd.shouldRestart, false);
  assert.equal(oldOnEnd.reason, 'stale-generation');

  const currentOnEnd = evaluateRestart(tracker, {
    generation: secondStartGen,
    userWantsRecording: true,
    trackLive: true,
    now: 1000,
  });
  assert.equal(currentOnEnd.shouldRestart, true);
});
