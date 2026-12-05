import test from 'node:test';
import assert from 'node:assert/strict';
import {
  STATES,
  createInitialState,
  transition,
  shouldDisposeLateStream,
} from '../js/state.js';

test('normal lifecycle: idle -> requesting -> running -> stopping -> idle', () => {
  let state = createInitialState();
  assert.equal(state.status, STATES.IDLE);

  state = transition(state, { type: 'REQUEST_START' });
  assert.equal(state.status, STATES.REQUESTING);
  assert.equal(state.userWantsRecording, true);
  assert.equal(shouldDisposeLateStream(state), false);

  state = transition(state, { type: 'STREAM_READY' });
  assert.equal(state.status, STATES.RUNNING);

  state = transition(state, { type: 'REQUEST_STOP' });
  assert.equal(state.status, STATES.STOPPING);
  assert.equal(state.userWantsRecording, false);
  assert.equal(shouldDisposeLateStream(state), true);

  state = transition(state, { type: 'STOPPED' });
  assert.equal(state.status, STATES.IDLE);
});

test('restarting loop: running <-> restarting -> stopping -> idle', () => {
  let state = createInitialState();
  state = transition(state, { type: 'REQUEST_START' });
  state = transition(state, { type: 'STREAM_READY' });

  state = transition(state, { type: 'RECOGNITION_END_RETRY' });
  assert.equal(state.status, STATES.RESTARTING);

  state = transition(state, { type: 'RECOGNITION_RESTARTED' });
  assert.equal(state.status, STATES.RUNNING);

  state = transition(state, { type: 'RECOGNITION_END_RETRY' });
  state = transition(state, { type: 'REQUEST_STOP' });
  assert.equal(state.status, STATES.STOPPING);

  state = transition(state, { type: 'STOPPED' });
  assert.equal(state.status, STATES.IDLE);
});

test('error state and reset', () => {
  let state = createInitialState();
  state = transition(state, { type: 'REQUEST_START' });
  state = transition(state, {
    type: 'FAIL',
    errorCode: 'not-allowed',
    errorMessage: 'Permission denied',
  });
  assert.equal(state.status, STATES.ERROR);
  assert.equal(state.errorCode, 'not-allowed');
  assert.equal(state.userWantsRecording, false);

  // Can restart directly from error
  state = transition(state, { type: 'REQUEST_START' });
  assert.equal(state.status, STATES.REQUESTING);
  assert.equal(state.errorCode, null);
});
