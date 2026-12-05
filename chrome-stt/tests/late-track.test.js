import test from 'node:test';
import assert from 'node:assert/strict';
import { acquireCapture } from '../js/capture.js';
import { createInitialState, transition, shouldDisposeLateStream } from '../js/state.js';

test('tracks arriving after user clicked Stop are immediately stopped', async () => {
  let state = createInitialState();
  state = transition(state, { type: 'REQUEST_START' });

  let resolveGetUserMedia;
  const pendingStreamPromise = new Promise((resolve) => {
    resolveGetUserMedia = resolve;
  });

  let stoppedCount = 0;
  const fakeTrack = {
    readyState: 'live',
    stop() {
      this.readyState = 'ended';
      stoppedCount += 1;
    },
    addEventListener() {},
  };
  const fakeStream = {
    getTracks: () => [fakeTrack],
    getAudioTracks: () => [fakeTrack],
  };

  const capturePromise = acquireCapture({
    mode: 'mic',
    isCancelled: () => shouldDisposeLateStream(state),
    onTrackEnded: () => {},
    mediaDevices: {
      getUserMedia: () => pendingStreamPromise,
      getDisplayMedia: async () => {
        throw new Error('not called');
      },
    },
    AudioContextCtor: class {},
  });

  // User clicks Stop before permission prompt resolves
  state = transition(state, { type: 'REQUEST_STOP' });
  assert.equal(shouldDisposeLateStream(state), true);

  // Now permission prompt resolves with a live track
  resolveGetUserMedia(fakeStream);
  const result = await capturePromise;

  assert.equal(result, null);
  assert.equal(stoppedCount, 1);
  assert.equal(fakeTrack.readyState, 'ended');
});
