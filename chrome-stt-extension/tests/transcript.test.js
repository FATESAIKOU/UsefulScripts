import test from 'node:test';
import assert from 'node:assert/strict';
import {
  formatTimestamp,
  formatLine,
  formatTranscript,
  formatDownloadText,
  downloadFileName,
} from '../js/transcript.js';

test('formatTimestamp truncates to seconds and pads', () => {
  assert.equal(formatTimestamp(0), '[00:00:00]');
  assert.equal(formatTimestamp(999), '[00:00:00]');
  assert.equal(formatTimestamp(83_000), '[00:01:23]');
  assert.equal(formatTimestamp(3_661_900), '[01:01:01]');
  assert.equal(formatTimestamp(-5), '[00:00:00]');
});

test('lines and transcript', () => {
  const entries = [
    { startMs: 83_000, text: 'こんにちは' },
    { startMs: 90_000, text: 'よろしくお願いします' },
  ];
  assert.equal(formatLine(entries[0]), '[00:01:23] こんにちは');
  assert.equal(formatTranscript(entries), '[00:01:23] こんにちは\n[00:01:30] よろしくお願いします');
  assert.equal(formatDownloadText(entries).endsWith('\n'), true);
  assert.equal(formatDownloadText([]), '');
});

test('download file name uses local date and time', () => {
  assert.equal(downloadFileName(new Date(2026, 11, 5, 9, 7)), '文字起こし_20261205_0907.txt');
});
