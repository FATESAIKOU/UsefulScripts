import test from 'node:test';
import assert from 'node:assert/strict';
import {
  LIMITS,
  estimateTokens,
  unsummarized,
  recentWindow,
  formatSegments,
  shouldUpdateSummary,
  planSummaryFold,
  applySummaryFold,
  capSummary,
} from '../js/rolling-summary.js';

const MIN = 60_000;
// Ten one-minute-apart segments, seq 1..10, text is short ASCII (1 token each word group).
const segs = Array.from({ length: 10 }, (_, i) => ({ seq: i + 1, text: `line ${i + 1}`, atMs: (i + 1) * 30_000 }));
const cjk = (n) => '日'.repeat(n);

test('estimateTokens weighs CJK characters 1 and other characters 0.25, ignoring spaces', () => {
  assert.equal(estimateTokens(cjk(10)), 10);
  assert.equal(estimateTokens('abcdefgh'), 2);
  assert.equal(estimateTokens('a b c d'), 1);
  assert.equal(estimateTokens(''), 0);
  assert.equal(estimateTokens(undefined), 0);
});

test('unsummarized returns only segments after the cursor', () => {
  assert.deepEqual(unsummarized(segs, 8).map((s) => s.seq), [9, 10]);
  assert.equal(unsummarized(segs, 10).length, 0);
});

test('recentWindow keeps only the time window, oldest first', () => {
  const picked = recentWindow(segs, { nowMs: 300_000, windowMs: 60_000, maxTokens: 1000 });
  assert.deepEqual(picked.map((s) => s.seq), [8, 9, 10], 'atMs 240k..300k are within 60 s');
});

test('recentWindow stops at the token cap, keeping the most recent contiguous part', () => {
  const big = [
    { seq: 1, text: cjk(100), atMs: 0 },
    { seq: 2, text: cjk(100), atMs: 1000 },
    { seq: 3, text: cjk(100), atMs: 2000 },
  ];
  const picked = recentWindow(big, { nowMs: 2000, windowMs: 10 * MIN, maxTokens: 250 });
  assert.deepEqual(picked.map((s) => s.seq), [2, 3]);
});

test('10 s off-topic window uses the 60 s / 300 token limits from the design', () => {
  assert.equal(LIMITS.offTopicWindowMs, 60_000);
  assert.equal(LIMITS.offTopicTokens, 300);
  const long = [{ seq: 1, text: cjk(200), atMs: 100_000 }, { seq: 2, text: cjk(200), atMs: 101_000 }];
  const picked = recentWindow(long, { nowMs: 101_000, windowMs: LIMITS.offTopicWindowMs, maxTokens: LIMITS.offTopicTokens });
  assert.deepEqual(picked.map((s) => s.seq), [2], 'second segment alone fits under 300 tokens');
});

test('formatSegments joins text lines in order', () => {
  assert.equal(formatSegments(segs.slice(0, 2)), 'line 1\nline 2');
});

test('shouldUpdateSummary is false with no unsummarized text, even after 4 minutes', () => {
  const summary = { summarizedUpToSeq: 10, text: '', updatedAtMs: 0 };
  assert.equal(shouldUpdateSummary(summary, segs, 10 * MIN), false);
});

test('shouldUpdateSummary fires only when unsummarized tokens exceed 600', () => {
  const summary = { summarizedUpToSeq: 0, text: '', updatedAtMs: 0 };
  const under = [{ seq: 1, text: cjk(600), atMs: 0 }];
  const over = [{ seq: 1, text: cjk(601), atMs: 0 }];
  assert.equal(shouldUpdateSummary(summary, under, 1000), false, '600 is not above the threshold');
  assert.equal(shouldUpdateSummary(summary, over, 1000), true);
});

test('shouldUpdateSummary fires after more than 4 minutes since the last update, with pending text', () => {
  const summary = { summarizedUpToSeq: 0, text: 'x', updatedAtMs: 0 };
  const few = [{ seq: 1, text: 'hi', atMs: 0 }];
  assert.equal(shouldUpdateSummary(summary, few, 4 * MIN), false, 'exactly 4 minutes is not over');
  assert.equal(shouldUpdateSummary(summary, few, 4 * MIN + 1), true);
});

test('planSummaryFold folds the older half of the segments outside the 2-minute buffer', () => {
  const summary = { summarizedUpToSeq: 0, text: '', updatedAtMs: 0 };
  // nowMs 360 s -> cutoff 240 s. Segments with atMs < 240 s are seq 1..7 (7 items), so fold the first ceil(7/2) = 4.
  const { foldSegments } = planSummaryFold(summary, segs, 6 * MIN);
  assert.deepEqual(foldSegments.map((s) => s.seq), [1, 2, 3, 4]);
});

test('planSummaryFold never folds segments inside the 2-minute buffer', () => {
  const summary = { summarizedUpToSeq: 0, text: '', updatedAtMs: 0 };
  const { foldSegments } = planSummaryFold(summary, segs, 6 * MIN);
  const cutoff = 6 * MIN - LIMITS.digestWindowMs;
  assert.ok(foldSegments.every((s) => s.atMs < cutoff));
});

test('planSummaryFold with includeBuffer folds everything pending (topic switch)', () => {
  const summary = { summarizedUpToSeq: 4, text: '', updatedAtMs: 0 };
  const { foldSegments } = planSummaryFold(summary, segs, 6 * MIN, { includeBuffer: true });
  assert.deepEqual(foldSegments.map((s) => s.seq), [5, 6, 7, 8, 9, 10]);
});

test('applySummaryFold advances the cursor to the last folded seq and stores the new text', () => {
  const summary = { summarizedUpToSeq: 0, text: 'old', updatedAtMs: 0 };
  const next = applySummaryFold(summary, segs.slice(0, 4), '新的摘要', 5000);
  assert.equal(next.summarizedUpToSeq, 4);
  assert.equal(next.text, '新的摘要');
  assert.equal(next.updatedAtMs, 5000);
});

test('applySummaryFold never moves the cursor backwards', () => {
  const summary = { summarizedUpToSeq: 8, text: 'old', updatedAtMs: 0 };
  const next = applySummaryFold(summary, segs.slice(0, 3), '摘要', 5000);
  assert.equal(next.summarizedUpToSeq, 8);
});

test('applySummaryFold refuses an empty model text: cursor and text stay put so folded speech is not dropped', () => {
  const summary = { summarizedUpToSeq: 0, text: 'old', updatedAtMs: 0 };
  assert.equal(applySummaryFold(summary, segs.slice(0, 4), '   ', 5000), summary);
});

test('applySummaryFold with nothing folded returns the same summary', () => {
  const summary = { summarizedUpToSeq: 0, text: 'old', updatedAtMs: 0 };
  assert.equal(applySummaryFold(summary, [], '摘要', 5000), summary);
});

test('capSummary keeps the newest part when the summary exceeds 800 tokens', () => {
  const text = `最早的內容${cjk(900)}最新的結論`;
  const capped = capSummary(text);
  assert.ok(estimateTokens(capped) <= LIMITS.summaryTokens);
  assert.ok(capped.endsWith('最新的結論'));
  assert.equal(capSummary('短摘要'), '短摘要');
});
