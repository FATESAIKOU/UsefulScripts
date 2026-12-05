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

test('cross-session finals at same resultIndex are not dropped when sessionKey differs', () => {
  let state = createCaptionState();

  // Session 1: two finals at indices 0 and 1
  state = applyRecognitionResults(
    state,
    [
      { isFinal: true, 0: { transcript: '第一句' } },
      { isFinal: true, 0: { transcript: '第二句' } },
    ],
    0,
    1
  );
  assert.deepEqual(state.finals, ['第一句', '第二句']);

  // Session 2 (e.g. after restart or Stop/Start): resultIndex starts at 0 again
  state = applyRecognitionResults(
    state,
    [{ isFinal: true, 0: { transcript: '第三句' } }],
    0,
    2
  );
  assert.deepEqual(state.finals, ['第一句', '第二句', '第三句']);

  // Duplicate delivery within session 2 at index 0 must still be deduplicated
  state = applyRecognitionResults(
    state,
    [{ isFinal: true, 0: { transcript: '第三句' } }],
    0,
    2
  );
  assert.deepEqual(state.finals, ['第一句', '第二句', '第三句']);
});
