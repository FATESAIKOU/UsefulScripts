/**
 * Pure caption state & deduplication for Web Speech API `onresult` events.
 *
 * - Interim text is overwritten on every event (never accumulated).
 * - Finalized results are appended at most once per `resultIndex`.
 */

export function createCaptionState() {
  return {
    finals: [],
    interim: '',
    finalizedIndices: new Set(),
  };
}

/**
 * Process a SpeechRecognition `results` list starting at `resultIndex`.
 * @param {ReturnType<typeof createCaptionState>} state
 * @param {ArrayLike<{ isFinal: boolean, 0?: { transcript: string } }>} results
 * @param {number} resultIndex
 * @param {string | number} [sessionKey=0]
 */
export function applyRecognitionResults(state, results, resultIndex = 0, sessionKey = 0) {
  const start = Math.max(0, resultIndex);
  const finals = [...state.finals];
  const finalizedIndices = new Set(state.finalizedIndices);
  let interimParts = [];

  for (let i = start; i < results.length; i += 1) {
    const result = results[i];
    if (!result || !result[0]) {
      continue;
    }
    const transcript = (result[0].transcript ?? '').trim();
    if (!transcript) {
      continue;
    }

    if (result.isFinal) {
      const key = `${sessionKey}:${i}`;
      if (!finalizedIndices.has(key)) {
        finalizedIndices.add(key);
        finals.push(transcript);
      }
    } else {
      interimParts.push(transcript);
    }
  }

  return {
    finals,
    interim: interimParts.join(' '),
    finalizedIndices,
  };
}
