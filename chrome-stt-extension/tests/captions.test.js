import test from 'node:test';
import assert from 'node:assert/strict';
import { createClock, startClock, pauseClock, resumeClock, activeMs } from '../js/clock.js';
import { createCaptionState, applyRecognitionResults, finalizePending } from '../js/captions.js';
import { formatTranscript } from '../js/transcript.js';

const r = (text, isFinal) => ({ isFinal, 0: { transcript: text } });

test('start time comes from the first interim and is never changed by later results', () => {
  let s = createCaptionState();
  s = applyRecognitionResults(s, [r('こん', false)], 0, 1, 12_000);
  s = applyRecognitionResults(s, [r('こんにち', false)], 0, 1, 12_800);
  s = applyRecognitionResults(s, [r('こんにちは', true)], 0, 1, 15_000);
  assert.deepEqual(s.entries, [{ key: '1:0', startMs: 12_000, text: 'こんにちは', isFinal: true }]);
});

test('interim text overwrites in place; finals are applied at most once', () => {
  let s = createCaptionState();
  s = applyRecognitionResults(s, [r('a', true), r('b', false)], 0, 1, 1_000);
  s = applyRecognitionResults(s, [r('a', true), r('bc', true)], 0, 1, 2_000);
  s = applyRecognitionResults(s, [r('a', true), r('bc', true)], 0, 1, 3_000);
  assert.deepEqual(s.entries.map((e) => e.text), ['a', 'bc']);
  assert.deepEqual(s.entries.map((e) => e.startMs), [1_000, 1_000]);
});

test('a finalized entry is not overwritten by a later event', () => {
  let s = createCaptionState();
  s = applyRecognitionResults(s, [r('確定', true)], 0, 1, 0);
  s = applyRecognitionResults(s, [r('別', false)], 0, 1, 500);
  assert.equal(s.entries[0].text, '確定');
});

test('same resultIndex in a new session is kept (not treated as duplicate)', () => {
  let s = createCaptionState();
  s = applyRecognitionResults(s, [r('一回目', true)], 0, 1, 0);
  s = applyRecognitionResults(s, [r('二回目', true)], 0, 2, 4_000);
  assert.equal(s.entries.length, 2);
});

test('resultIndex skips already-handled results and empty text is ignored', () => {
  let s = createCaptionState();
  s = applyRecognitionResults(s, [r('a', true), r('  ', false), r('c', false)], 1, 1, 0);
  assert.deepEqual(s.entries.map((e) => e.text), ['c']);
});

test('finalizePending turns leftover interims into finals', () => {
  let s = applyRecognitionResults(createCaptionState(), [r('途中', false)], 0, 1, 0);
  s = finalizePending(s);
  assert.equal(s.entries[0].isFinal, true);
  assert.equal(finalizePending(s), s);
});

test('pause scenario: 10 s recording, 60 s pause, next utterance is stamped ~10 s', () => {
  let clock = startClock(createClock(), 0);
  let s = createCaptionState();
  s = applyRecognitionResults(s, [r('前半', false)], 0, 1, activeMs(clock, 9_000));
  clock = pauseClock(clock, 10_000);
  // Final arrives during the pause: start time is already fixed.
  s = applyRecognitionResults(s, [r('前半です', true)], 0, 1, activeMs(clock, 40_000));
  clock = resumeClock(clock, 70_000);
  s = applyRecognitionResults(s, [r('後半', false)], 0, 2, activeMs(clock, 70_500));
  assert.equal(formatTranscript(s.entries), '[00:00:09] 前半です\n[00:00:10] 後半');
});
