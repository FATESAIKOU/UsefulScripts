import test from 'node:test';
import assert from 'node:assert/strict';
import {
  checkLanguageAvailability,
  startRecognition,
} from '../js/recognition.js';
import { acquireCapture } from '../js/capture.js';
import {
  STATES,
  createInitialState,
  transition,
} from '../js/state.js';

test('recognition sets processLocally = true for availability and startRecognition', async () => {
  const seenAvailabilityArgs = [];
  let startedWith = null;

  class FakeSpeechRecognition {
    static async available(opts) {
      seenAvailabilityArgs.push(opts);
      return 'available';
    }
    start(track) {
      startedWith = {
        track,
        processLocally: this.processLocally,
        lang: this.lang,
        continuous: this.continuous,
        interimResults: this.interimResults,
      };
    }
  }

  const origWindow = globalThis.window;
  globalThis.window = { SpeechRecognition: FakeSpeechRecognition };
  try {
    const avail = await checkLanguageAvailability('ja-JP');
    assert.equal(avail, 'available');
    assert.deepEqual(seenAvailabilityArgs, [{ langs: ['ja-JP'], processLocally: true }]);

    const fakeTrack = { id: 'audio-1' };
    startRecognition({
      lang: 'ja-JP',
      track: fakeTrack,
      generation: 1,
      onResult: () => {},
      onError: () => {},
      onEnd: () => {},
    });

    assert.equal(startedWith.processLocally, true);
    assert.equal(startedWith.track, fakeTrack);
    assert.equal(startedWith.lang, 'ja-JP');
  } finally {
    if (origWindow === undefined) {
      delete globalThis.window;
    } else {
      globalThis.window = origWindow;
    }
  }
});

test('unavailable language pack returns unavailable and state machine rejects duplicate REQUEST_START', async () => {
  class UnavailableSpeechRecognition {
    static async available() {
      return 'unavailable';
    }
  }

  const origWindow = globalThis.window;
  globalThis.window = { SpeechRecognition: UnavailableSpeechRecognition };
  try {
    const avail = await checkLanguageAvailability('zh-TW');
    assert.equal(avail, 'unavailable');
  } finally {
    if (origWindow === undefined) {
      delete globalThis.window;
    } else {
      globalThis.window = origWindow;
    }
  }

  let s = createInitialState();
  s = transition(s, { type: 'REQUEST_START' });
  assert.equal(s.status, STATES.REQUESTING);
  const dup = transition(s, { type: 'REQUEST_START' });
  assert.equal(dup, s, 'REQUEST_START must be rejected while REQUESTING');

  s = transition(s, { type: 'STREAM_READY' });
  assert.equal(s.status, STATES.RUNNING);
  const dupRunning = transition(s, { type: 'REQUEST_START' });
  assert.equal(dupRunning, s, 'REQUEST_START must be rejected while RUNNING');
});

test('mix mode routes both sources at 0.5 gain to MediaStreamDestination, never to audioCtx.destination, and stops video track', async () => {
  const micAudioTrack = { readyState: 'live', stop() {}, addEventListener() {} };
  const sysAudioTrack = { readyState: 'live', stop() {}, addEventListener() {} };
  let videoStopped = false;
  const sysVideoTrack = {
    readyState: 'live',
    stop() {
      videoStopped = true;
    },
    addEventListener() {},
  };
  const outputTrack = { readyState: 'live', stop() {} };

  const connections = [];
  const gains = [];
  const speakerDestination = { isSpeakerDestination: true };

  class FakeAudioContext {
    constructor() {
      this.destination = speakerDestination;
      this.state = 'running';
    }
    createMediaStreamDestination() {
      return { stream: { getAudioTracks: () => [outputTrack] }, isStreamDest: true };
    }
    createMediaStreamSource(stream) {
      return {
        stream,
        connect(target) {
          connections.push({ from: 'source', to: target });
          return target;
        },
      };
    }
    createGain() {
      const node = {
        gain: { value: 1 },
        connect(target) {
          connections.push({ from: 'gain', to: target });
          return target;
        },
      };
      gains.push(node);
      return node;
    }
    async close() {
      this.state = 'closed';
    }
  }

  const fakeMediaDevices = {
    async getUserMedia() {
      return {
        getAudioTracks: () => [micAudioTrack],
        getTracks: () => [micAudioTrack],
      };
    },
    async getDisplayMedia() {
      return {
        getAudioTracks: () => [sysAudioTrack],
        getVideoTracks: () => [sysVideoTrack],
        getTracks: () => [sysAudioTrack, sysVideoTrack],
      };
    },
  };

  const capture = await acquireCapture({
    mode: 'mix',
    isCancelled: () => false,
    onTrackEnded: () => {},
    mediaDevices: fakeMediaDevices,
    AudioContextCtor: FakeAudioContext,
  });

  assert.ok(capture);
  assert.equal(videoStopped, false, 'video track should remain live until cleanup');
  assert.equal(gains.length, 2);
  assert.equal(gains[0].gain.value, 0.5);
  assert.equal(gains[1].gain.value, 0.5);
  assert.ok(
    connections.every((c) => c.to !== speakerDestination),
    'must never connect to audioCtx.destination'
  );

  capture.cleanup();
  assert.equal(videoStopped, true, 'video track should be stopped on cleanup');
});
