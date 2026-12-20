/**
 * Rolling summary and recent-verbatim window (DESIGN-meeting §4).
 *
 * Segments are finalized transcript pieces: { seq, text, atMs }, in seq order.
 * Token counts are a deterministic estimate: CJK characters weigh 1, other
 * non-space characters 0.25. Nothing here touches the network or the clock.
 */

export const LIMITS = Object.freeze({
  offTopicWindowMs: 60_000,
  offTopicTokens: 300,
  digestWindowMs: 120_000,
  digestTokens: 600,
  summaryTokens: 800,
  updateTokens: 600,
  updateIntervalMs: 240_000,
});

const CJK = /[぀-ヿ㐀-鿿가-힯＀-￯]/;

function charCost(ch) {
  if (/\s/.test(ch)) return 0;
  return CJK.test(ch) ? 1 : 0.25;
}

export function estimateTokens(text) {
  let sum = 0;
  for (const ch of String(text ?? '')) sum += charCost(ch);
  return Math.ceil(sum);
}

export function unsummarized(segments, cursor) {
  return segments.filter((s) => s.seq > cursor);
}

/** Most recent segments that fit both the time window and the token cap, oldest first. */
export function recentWindow(segments, { nowMs, windowMs, maxTokens }) {
  const picked = [];
  let tokens = 0;
  for (let i = segments.length - 1; i >= 0; i -= 1) {
    const seg = segments[i];
    if (nowMs - seg.atMs > windowMs) break;
    const cost = estimateTokens(seg.text);
    if (tokens + cost > maxTokens) break;
    tokens += cost;
    picked.unshift(seg);
  }
  return picked;
}

export function formatSegments(segments) {
  return segments.map((s) => s.text).join('\n');
}

/** True when there is unsummarized text and either the token or the time threshold is crossed. */
export function shouldUpdateSummary(summary, segments, nowMs) {
  const pending = unsummarized(segments, summary.summarizedUpToSeq);
  if (pending.length === 0) return false;
  const tokens = pending.reduce((n, s) => n + estimateTokens(s.text), 0);
  return tokens > LIMITS.updateTokens || nowMs - summary.updatedAtMs > LIMITS.updateIntervalMs;
}

/**
 * Chooses the segments to fold into the summary. By default the oldest half of
 * the pending text is folded, and the most recent 2 minutes stay verbatim as a
 * buffer. With `includeBuffer` (topic switch) everything pending is folded.
 */
export function planSummaryFold(summary, segments, nowMs, { includeBuffer = false } = {}) {
  const pending = unsummarized(segments, summary.summarizedUpToSeq);
  let foldSegments;
  if (includeBuffer) {
    foldSegments = pending;
  } else {
    const cutoff = nowMs - LIMITS.digestWindowMs;
    const older = pending.filter((s) => s.atMs < cutoff);
    foldSegments = older.slice(0, Math.ceil(older.length / 2));
  }
  return { foldSegments };
}

/**
 * Stores the model-written summary and advances the cursor to the last folded
 * segment. An empty summary text is refused (cursor unchanged) so that folded
 * text is never dropped silently. The cursor never moves backwards.
 */
export function applySummaryFold(summary, foldSegments, text, nowMs) {
  const cleaned = capSummary(text);
  if (foldSegments.length === 0 || cleaned === '') return summary;
  const last = foldSegments[foldSegments.length - 1].seq;
  return {
    text: cleaned,
    summarizedUpToSeq: Math.max(summary.summarizedUpToSeq, last),
    updatedAtMs: nowMs,
  };
}

/** Keeps the newest part of the summary when it exceeds the cap. */
export function capSummary(text, maxTokens = LIMITS.summaryTokens) {
  const s = String(text ?? '').trim();
  if (estimateTokens(s) <= maxTokens) return s;
  let budget = 0;
  let start = s.length;
  for (let i = s.length - 1; i >= 0; i -= 1) {
    budget += charCost(s[i]);
    if (budget > maxTokens) break;
    start = i;
  }
  return s.slice(start).trimStart();
}
