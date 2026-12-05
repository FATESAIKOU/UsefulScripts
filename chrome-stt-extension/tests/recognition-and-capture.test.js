import test from 'node:test';
import assert from 'node:assert/strict';
import {
  checkLanguageAvailability,
  installLanguagePack,
  startRecognition,
  SUPPORTED_LANGS,
} from '../js/recognition.js';
import { acquireCapture, modeUses } from '../js/capture.js';

async function withSpeechRecognition(Ctor, fn) {
  const had = Object.hasOwn(globalThis, 'SpeechRecognition');
  const prev = globalThis.SpeechRecognition;
  globalThis.SpeechRecognition = Ctor;
  try {
    return await fn();
  } finally {
    if (had) globalThis.SpeechRecognition = prev;
    else delete globalThis.SpeechRecognition;
  }
}

test('supported languages are only ja-JP and en-US', () => {
  assert.deepEqual([...SUPPORTED_LANGS], ['ja-JP', 'en-US']);
});

test('recognition is always processLocally and receives the track', async () => {
  const seen = [];
  let started = null;
  class Fake {
    static async available(o) { seen.push(['available', o]); return 'available'; }
    static async install(o) { seen.push(['install', o]); return true; }
    start(track) {
      started = { track, local: this.processLocally, lang: this.lang, continuous: this.continuous, interim: this.interimResults };
    }
  }
  await withSpeechRecognition(Fake, async () => {
    assert.equal(await checkLanguageAvailability('ja-JP'), 'available');
    assert.equal(await installLanguagePack('en-US'), true);
    const track = { id: 't' };
    startRecognition({ lang: 'ja-JP', track, generation: 1, onResult() {}, onError() {}, onEnd() {} });
    assert.deepEqual(started, { track, local: true, lang: 'ja-JP', continuous: true, interim: true });
  });
  assert.deepEqual(seen, [
    ['available', { langs: ['ja-JP'], processLocally: true }],
    ['install', { langs: ['en-US'], processLocally: true }],
  ]);
});

test('unsupported language is rejected and never started', async () => {
  class Fake {
    static async available() { throw new Error('must not be called'); }
    start() { throw new Error('must not start'); }
  }
  await withSpeechRecognition(Fake, async () => {
    assert.equal(await checkLanguageAvailability('zh-TW'), 'unavailable');
    assert.throws(
      () => startRecognition({ lang: 'zh-TW', track: {}, generation: 1 }),
      { code: 'language-not-supported' }
    );
  });
});

test('missing API reports unsupported', async () => {
  await withSpeechRecognition(undefined, async () => {
    assert.equal(await checkLanguageAvailability('ja-JP'), 'unsupported');
  });
});

test('modeUses maps modes to sources', () => {
  assert.deepEqual(modeUses('mic'), { mic: true, tab: false, system: false });
  assert.deepEqual(modeUses('mic+tab'), { mic: true, tab: true, system: false });
  assert.deepEqual(modeUses('mic+system'), { mic: true, tab: false, system: true });
  assert.deepEqual(modeUses('system'), { mic: false, tab: false, system: true });
});

function makeTrack(onStop = () => {}) {
  return { readyState: 'live', enabled: true, stop() { this.readyState = 'ended'; onStop(); }, addEventListener() {} };
}
const makeStream = (audio, video = []) => ({
  getAudioTracks: () => audio,
  getVideoTracks: () => video,
  getTracks: () => [...audio, ...video],
});

function makeAudioContext(log) {
  const speaker = { isSpeaker: true };
  return class {
    constructor() { this.destination = speaker; this.state = 'running'; log.speaker = speaker; }
    createMediaStreamDestination() { return { stream: makeStream([log.output]) }; }
    createMediaStreamSource(stream) {
      const node = {
        stream,
        connect(to) { log.connections.push({ stream, to }); return to; },
      };
      return node;
    }
    createGain() {
      const g = { gain: { value: 1 }, connect(to) { log.connections.push({ gain: g, to }); return to; } };
      log.gains.push(g);
      return g;
    }
    async close() { this.state = 'closed'; }
  };
}

test('mic+tab mixes at 0.5; only the tab source reaches the speakers; constraints use stream id', async () => {
  const log = { connections: [], gains: [], output: makeTrack() };
  const calls = [];
  const micStream = makeStream([makeTrack()]);
  const tabStream = makeStream([makeTrack()]);
  const capture = await acquireCapture({
    mode: 'mic+tab',
    tabMethod: 'tabCapture',
    isCancelled: () => false,
    onTrackEnded() {},
    getTabStreamId: async () => 'TAB-ID',
    mediaDevices: {
      async getUserMedia(c) {
        calls.push(c);
        return c.audio === true ? micStream : tabStream;
      },
    },
    AudioContextCtor: makeAudioContext(log),
  });
  assert.ok(capture);
  assert.deepEqual(calls[0].audio, { mandatory: { chromeMediaSource: 'tab', chromeMediaSourceId: 'TAB-ID' } });
  assert.deepEqual(log.gains.map((g) => g.gain.value), [0.5, 0.5]);
  const toSpeaker = log.connections.filter((c) => c.to === log.speaker);
  assert.equal(toSpeaker.length, 1);
  assert.equal(toSpeaker[0].stream, tabStream, 'mic must never reach the speakers');
  capture.setEnabled(false);
  assert.equal(log.output.enabled, false);
  capture.cleanup();
});

test('mic only: gain 1.0 and nothing reaches the speakers', async () => {
  const log = { connections: [], gains: [], output: makeTrack() };
  await acquireCapture({
    mode: 'mic',
    isCancelled: () => false,
    onTrackEnded() {},
    mediaDevices: { getUserMedia: async () => makeStream([makeTrack()]) },
    AudioContextCtor: makeAudioContext(log),
  });
  assert.equal(log.gains[0].gain.value, 1);
  assert.equal(log.connections.filter((c) => c.to === log.speaker).length, 0);
});

test('system capture without an audio track throws no-audio-track and stops the tracks', async () => {
  let stopped = 0;
  const video = makeTrack(() => { stopped += 1; });
  await assert.rejects(
    acquireCapture({
      mode: 'system',
      isCancelled: () => false,
      onTrackEnded() {},
      getDesktopStreamId: async () => 'DESK-ID',
      mediaDevices: { getUserMedia: async () => makeStream([], [video]) },
      AudioContextCtor: class {},
    }),
    { code: 'no-audio-track' }
  );
  assert.ok(stopped >= 1);
  assert.equal(video.readyState, 'ended');
});

test('cancelled desktop picker throws user-cancelled', async () => {
  await assert.rejects(
    acquireCapture({
      mode: 'system',
      isCancelled: () => false,
      onTrackEnded() {},
      getDesktopStreamId: async () => null,
      mediaDevices: { getUserMedia: async () => { throw new Error('not called'); } },
      AudioContextCtor: class {},
    }),
    { code: 'user-cancelled' }
  );
});

test('a stream that arrives after the user stopped is disposed immediately', async () => {
  let stopped = 0;
  const track = makeTrack(() => { stopped += 1; });
  let release;
  const pending = new Promise((res) => { release = res; });
  let cancelled = false;
  const p = acquireCapture({
    mode: 'mic',
    isCancelled: () => cancelled,
    onTrackEnded() {},
    mediaDevices: { getUserMedia: () => pending },
    AudioContextCtor: class {},
  });
  cancelled = true;
  release(makeStream([track]));
  assert.equal(await p, null);
  assert.equal(stopped, 1);
});

test('system capture stops the video track at once and keeps only the audio', async () => {
  const log = { connections: [], gains: [], output: makeTrack() };
  const audio = makeTrack();
  const video = makeTrack();
  const capture = await acquireCapture({
    mode: 'system',
    isCancelled: () => false,
    onTrackEnded() {},
    getDesktopStreamId: async () => 'DESK-ID',
    mediaDevices: { getUserMedia: async () => makeStream([audio], [video]) },
    AudioContextCtor: makeAudioContext(log),
  });
  assert.equal(video.readyState, 'ended');
  assert.equal(audio.readyState, 'live');
  assert.equal(capture.isTrackLive(), true);
});

test('system capture whose audio dies with the video is reported as no-audio-track', async () => {
  const audio = makeTrack();
  const video = makeTrack(() => { audio.readyState = 'ended'; });
  await assert.rejects(
    acquireCapture({
      mode: 'system',
      isCancelled: () => false,
      onTrackEnded() {},
      getDesktopStreamId: async () => 'DESK-ID',
      mediaDevices: { getUserMedia: async () => makeStream([audio], [video]) },
      AudioContextCtor: class {},
    }),
    { code: 'no-audio-track' }
  );
});

test('level analyser is fed by the mix and never reaches the speakers', async () => {
  const log = { connections: [], gains: [], output: makeTrack() };
  const Base = makeAudioContext(log);
  const analyser = { fftSize: 0 };
  class Ctx extends Base { createAnalyser() { return analyser; } }
  const capture = await acquireCapture({
    mode: 'mic',
    isCancelled: () => false,
    onTrackEnded() {},
    mediaDevices: { getUserMedia: async () => makeStream([makeTrack()]) },
    AudioContextCtor: Ctx,
  });
  assert.equal(capture.analyser, analyser);
  assert.equal(log.connections.filter((c) => c.to === log.speaker).length, 0);
});

const domErr = (name, msg = '') => Object.assign(new Error(msg), { name });

test('tab mode asks getDisplayMedia for the tab picker, stops video, keeps audio, no speaker echo', async () => {
  const log = { connections: [], gains: [], output: makeTrack() };
  const calls = [];
  const audio = makeTrack();
  const video = makeTrack();
  const capture = await acquireCapture({
    mode: 'tab',
    isCancelled: () => false,
    onTrackEnded() {},
    mediaDevices: { getDisplayMedia: async (c) => { calls.push(c); return makeStream([audio], [video]); } },
    AudioContextCtor: makeAudioContext(log),
  });
  assert.deepEqual(calls, [{
    video: { displaySurface: 'browser' },
    audio: true,
    preferCurrentTab: false,
    selfBrowserSurface: 'exclude',
    surfaceSwitching: 'exclude',
  }]);
  assert.equal(video.readyState, 'ended');
  assert.equal(audio.readyState, 'live');
  assert.equal(log.connections.filter((c) => c.to === log.speaker).length, 0);
  assert.equal(capture.isTrackLive(), true);
});

test('tab picker without an audio track throws no-tab-audio and stops the video', async () => {
  const video = makeTrack();
  await assert.rejects(
    acquireCapture({
      mode: 'tab',
      isCancelled: () => false,
      onTrackEnded() {},
      mediaDevices: { getDisplayMedia: async () => makeStream([], [video]) },
      AudioContextCtor: class {},
    }),
    { code: 'no-tab-audio' }
  );
  assert.equal(video.readyState, 'ended');
});

test('closing the tab picker (NotAllowedError) is user-cancelled; other errors pass through', async () => {
  const run = (err) => acquireCapture({
    mode: 'mic+tab',
    isCancelled: () => false,
    onTrackEnded() {},
    mediaDevices: { getDisplayMedia: async () => { throw err; } },
    AudioContextCtor: class {},
  });
  await assert.rejects(run(domErr('NotAllowedError', 'Permission denied')), { code: 'user-cancelled' });
  await assert.rejects(run(domErr('NotFoundError', 'x')), (e) => e.name === 'NotFoundError' && e.code === undefined);
});

test('legacy tabCapture method still works and routes tab audio back to the speakers', async () => {
  const log = { connections: [], gains: [], output: makeTrack() };
  const tabStream = makeStream([makeTrack()]);
  await acquireCapture({
    mode: 'tab',
    tabMethod: 'tabCapture',
    isCancelled: () => false,
    onTrackEnded() {},
    getTabStreamId: async () => 'TAB-ID',
    mediaDevices: { getUserMedia: async () => tabStream },
    AudioContextCtor: makeAudioContext(log),
  });
  assert.equal(log.connections.filter((c) => c.to === log.speaker).length, 1);
});
