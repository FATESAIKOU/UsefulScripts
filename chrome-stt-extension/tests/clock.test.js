import test from 'node:test';
import assert from 'node:assert/strict';
import { createClock, startClock, pauseClock, resumeClock, activeMs } from '../js/clock.js';

test('clock is 0 before start and advances only while running', () => {
  let c = createClock();
  assert.equal(activeMs(c, 5_000), 0);
  c = startClock(c, 1_000);
  assert.equal(activeMs(c, 4_000), 3_000);
});

test('pause freezes the clock; resume continues from the frozen value', () => {
  let c = startClock(createClock(), 0);
  c = pauseClock(c, 10_000);
  assert.equal(activeMs(c, 10_000), 10_000);
  assert.equal(activeMs(c, 70_000), 10_000, '60 s of pause must not count');
  c = resumeClock(c, 70_000);
  assert.equal(activeMs(c, 72_000), 12_000);
});

test('pause/start are idempotent', () => {
  let c = startClock(createClock(), 0);
  assert.equal(startClock(c, 500), c);
  c = pauseClock(c, 1_000);
  assert.equal(pauseClock(c, 9_000), c);
});
