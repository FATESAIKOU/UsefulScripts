import test from 'node:test';
import assert from 'node:assert/strict';
import { formatClock, isNearBottom, rmsLevel, meterFill, smoothLevel } from '../js/ui.js';

test('formatClock gives hh:mm:ss, truncating', () => {
  assert.equal(formatClock(0), '00:00:00');
  assert.equal(formatClock(999), '00:00:00');
  assert.equal(formatClock(12_000 + 34 * 60_000), '00:34:12');
  assert.equal(formatClock(3600_000 + 83_000), '01:01:23');
  assert.equal(formatClock(-5), '00:00:00');
  assert.equal(formatClock(100 * 3600_000), '100:00:00');
});

test('isNearBottom follows only when scrolled to the bottom', () => {
  assert.equal(isNearBottom({ scrollHeight: 1000, scrollTop: 600, clientHeight: 400 }), true);
  assert.equal(isNearBottom({ scrollHeight: 1000, scrollTop: 570, clientHeight: 400 }), true);
  assert.equal(isNearBottom({ scrollHeight: 1000, scrollTop: 500, clientHeight: 400 }), false);
  assert.equal(isNearBottom({ scrollHeight: 300, scrollTop: 0, clientHeight: 400 }), true);
});

test('rmsLevel: silence is 0, full-scale square is 1, empty is 0', () => {
  assert.equal(rmsLevel(new Uint8Array(8).fill(128)), 0);
  assert.equal(rmsLevel(Uint8Array.from([0, 255, 0, 255])) > 0.99, true);
  assert.equal(rmsLevel(new Uint8Array(0)), 0);
  assert.equal(rmsLevel(null), 0);
});

test('meterFill clamps and smoothLevel falls slowly', () => {
  assert.equal(meterFill(0), 0);
  assert.equal(meterFill(0.1) > 0.29 && meterFill(0.1) < 0.31, true);
  assert.equal(meterFill(0.9), 1);
  assert.equal(smoothLevel(0.2, 0.6), 0.6);
  assert.equal(smoothLevel(1, 0) > 0.8, true);
});

import { formatErrorDetail } from '../js/ui.js';

test('formatErrorDetail renders name: message', () => {
  assert.equal(formatErrorDetail(new DOMException('Permission denied', 'NotAllowedError')), 'NotAllowedError: Permission denied');
  assert.equal(formatErrorDetail({ name: 'AbortError' }), 'AbortError');
  assert.equal(formatErrorDetail({ message: 'boom' }), 'Error: boom');
  assert.equal(formatErrorDetail('plain'), 'plain');
  assert.equal(formatErrorDetail(null), '');
});
