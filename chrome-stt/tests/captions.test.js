import test from 'node:test';
import assert from 'node:assert/strict';
import { createCaptionState, applyRecognitionResults } from '../js/captions.js';

test('interim text overwrites without accumulating and finals deduplicate by resultIndex', () => {
  let state = createCaptionState();

  // Event 1: interim at index 0
  state = applyRecognitionResults(
    state,
    [{ isFinal: false, 0: { transcript: 'こん' } }],
    0
  );
  assert.deepEqual(state.finals, []);
  assert.equal(state.interim, 'こん');

  // Event 2: updated interim at index 0 (should overwrite, not append)
  state = applyRecognitionResults(
    state,
    [{ isFinal: false, 0: { transcript: 'こんにちは' } }],
    0
  );
  assert.deepEqual(state.finals, []);
  assert.equal(state.interim, 'こんにちは');

  // Event 3: index 0 becomes final, index 1 is interim
  const results3 = [
    { isFinal: true, 0: { transcript: 'こんにちは' } },
    { isFinal: false, 0: { transcript: '世界' } },
  ];
  state = applyRecognitionResults(state, results3, 0);
  assert.deepEqual(state.finals, ['こんにちは']);
  assert.equal(state.interim, '世界');

  // Event 4: duplicate delivery starting at resultIndex 0 again must not duplicate final[0]
  const results4 = [
    { isFinal: true, 0: { transcript: 'こんにちは' } },
    { isFinal: true, 0: { transcript: '世界' } },
  ];
  state = applyRecognitionResults(state, results4, 0);
  assert.deepEqual(state.finals, ['こんにちは', '世界']);
  assert.equal(state.interim, '');
});
