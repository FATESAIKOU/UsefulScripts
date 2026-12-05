/**
 * Pure caption state for Web Speech API `onresult` events.
 *
 * Each utterance (keyed by `sessionKey:resultIndex`) gets a start time taken
 * from the effective recording clock at its FIRST interim result. Later
 * interim and final results only update the text, never the start time.
 */

export function createCaptionState() {
  return { entries: [] };
}

/**
 * @param {ReturnType<typeof createCaptionState>} state
 * @param {ArrayLike<{ isFinal: boolean, 0?: { transcript: string } }>} results
 * @param {number} resultIndex
 * @param {string | number} sessionKey
 * @param {number} nowActiveMs effective clock value when this event arrived
 */
export function applyRecognitionResults(state, results, resultIndex, sessionKey, nowActiveMs) {
  const start = Math.max(0, resultIndex ?? 0);
  const entries = state.entries.map((e) => ({ ...e }));

  for (let i = start; i < results.length; i += 1) {
    const result = results[i];
    if (!result || !result[0]) continue;
    const text = (result[0].transcript ?? '').trim();
    if (!text) continue;

    const key = `${sessionKey}:${i}`;
    const existing = entries.find((e) => e.key === key);
    if (existing) {
      if (existing.isFinal) continue; // finalize at most once
      existing.text = text;
      existing.isFinal = Boolean(result.isFinal);
    } else {
      entries.push({ key, startMs: nowActiveMs, text, isFinal: Boolean(result.isFinal) });
    }
  }

  return { entries };
}

/** Mark all pending interim entries final (recognizer ended without a final). */
export function finalizePending(state) {
  if (state.entries.every((e) => e.isFinal)) return state;
  return { entries: state.entries.map((e) => (e.isFinal ? e : { ...e, isFinal: true })) };
}
