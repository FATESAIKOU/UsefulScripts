import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  PRE_MEETING_LIMITS,
  normalizePreMeeting,
  truncationNote,
  applyPreMeetingContext,
} from '../js/pre-meeting.js';
import { createMeetingState, CAPS } from '../js/ai-state.js';
import { buildOffTopicPrompt } from '../js/ai-prompt.js';
import { createAiController } from '../js/ai-controller.js';
import { degradeMessageOf } from '../js/degrade.js';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const readRoot = (name) => readFileSync(join(root, name), 'utf8');

// Fictional reading group. No real names in this file.
const blankState = () => createMeetingState({ meetingId: 'fictional-pre-01', lang: 'ja-JP' });

test('limits are 100 characters for the purpose and 400 for the background', () => {
  assert.equal(PRE_MEETING_LIMITS.purpose, 100);
  assert.equal(PRE_MEETING_LIMITS.background, 400);
});

test('purpose is trimmed to one line: line breaks become spaces', () => {
  const n = normalizePreMeeting({ purpose: '  架空の目的\r\n  二行目  ' });
  assert.equal(n.purpose, '架空の目的 二行目');
  assert.deepEqual(n.truncated, { purpose: false, background: false });
});

test('purpose longer than 100 characters is cut to 100 and reported; Japanese counts one per character', () => {
  const exactly = 'あ'.repeat(100);
  assert.deepEqual(normalizePreMeeting({ purpose: exactly }).truncated, { purpose: false, background: false });
  const over = normalizePreMeeting({ purpose: 'あ'.repeat(101) });
  assert.equal(over.purpose, 'あ'.repeat(100));
  assert.equal(over.truncated.purpose, true);
  assert.equal(over.truncated.background, false);
});

test('a surrogate-pair character counts as one character, not two', () => {
  const emoji = '🙂'.repeat(100);
  assert.equal(normalizePreMeeting({ purpose: emoji }).purpose, emoji);
  assert.equal(normalizePreMeeting({ purpose: emoji + '🙂' }).purpose, emoji);
});

test('background longer than 400 characters is cut to 400 and reported', () => {
  const n = normalizePreMeeting({ background: 'い'.repeat(401) });
  assert.equal(n.background, 'い'.repeat(400));
  assert.equal(n.truncated.background, true);
  assert.equal(normalizePreMeeting({ background: 'い'.repeat(400) }).truncated.background, false);
});

test('background is split into non-empty trimmed lines for the state', () => {
  const n = normalizePreMeeting({ background: ' 前回の続き \n\n  前提 A\n' });
  assert.deepEqual(n.backgroundItems, ['前回の続き', '前提 A']);
});

test('missing or non-string input normalizes to empty values, not an error', () => {
  assert.deepEqual(normalizePreMeeting(), {
    purpose: '',
    background: '',
    backgroundItems: [],
    truncated: { purpose: false, background: false },
  });
  assert.equal(normalizePreMeeting({ purpose: null, background: undefined }).purpose, '');
  assert.equal(normalizePreMeeting({ purpose: 12345 }).purpose, '12345');
});

test('truncationNote names exactly the fields that were cut, and is empty when nothing was', () => {
  assert.equal(truncationNote({ purpose: false, background: false }), '');
  assert.equal(truncationNote({ purpose: true, background: false }), '目的は 100 字までです。超えた分は切り捨てました。');
  assert.match(truncationNote({ purpose: true, background: true }), /目的は 100 字まで、背景は 400 字まで/);
});

test('a blank form is valid: the state keeps an empty pre-meeting context', () => {
  const s = applyPreMeetingContext(blankState(), { purpose: '   ', background: '' });
  assert.deepEqual(s.preMeetingContext, { purpose: '', background: [] });
});

test('the form writes purpose and background into preMeetingContext', () => {
  const s = applyPreMeetingContext(blankState(), { purpose: '架空の目的', background: '背景A\n背景B' });
  assert.equal(s.preMeetingContext.purpose, '架空の目的');
  assert.deepEqual(s.preMeetingContext.background, ['背景A', '背景B']);
});

test('the state keeps at most CAPS.background background items', () => {
  const lines = Array.from({ length: CAPS.background + 3 }, (_, i) => `項${i}`).join('\n');
  const s = applyPreMeetingContext(blankState(), { background: lines });
  assert.equal(s.preMeetingContext.background.length, CAPS.background);
});

test('applyPreMeetingContext returns a new state and leaves the input untouched', () => {
  const before = blankState();
  const snapshot = JSON.stringify(before);
  const after = applyPreMeetingContext(before, { purpose: '架空の目的' });
  assert.notEqual(after, before);
  assert.equal(JSON.stringify(before), snapshot);
});

test('the purpose written before recording reaches the off-topic prompt (the baseline from the 10th second)', () => {
  const s = applyPreMeetingContext(blankState(), { purpose: '架空の目的をそろえる' });
  const messages = buildOffTopicPrompt({ lang: 'ja-JP', state: s, recentText: '架空の発言' });
  assert.match(JSON.stringify(messages), /架空の目的をそろえる/);
});

test('a blank form leaves the off-topic prompt with the unfilled marker, not an error', () => {
  const s = applyPreMeetingContext(blankState(), {});
  const messages = buildOffTopicPrompt({ lang: 'ja-JP', state: s, recentText: '架空の発言' });
  assert.match(JSON.stringify(messages), /（未填）/);
});

test('controller.setPreMeetingContext writes the form into the snapshot state in memory only', async () => {
  const writes = [];
  const storage = {
    getItem: async () => undefined,
    setItem: async (k, v) => writes.push([k, v]),
    removeItem: async (k) => writes.push([k, null]),
  };
  const ai = createAiController({
    client: { chat: async () => ({ ok: false, code: 'gate_closed' }) },
    storage,
    permissions: { hasOllamaPermission: async () => 'denied' },
  });
  ai.setPreMeetingContext({ purpose: '架空の目的', background: '背景A' });
  const { state } = ai.snapshot();
  assert.equal(state.preMeetingContext.purpose, '架空の目的');
  assert.deepEqual(state.preMeetingContext.background, ['背景A']);
  // The form values never reach storage; the controller only reads it.
  await new Promise((r) => setImmediate(r));
  assert.deepEqual(writes, []);
});

test('app.html: the pre-meeting form is open by default and sits outside the closed <details> block', () => {
  const html = readRoot('app.html');
  const formStart = html.indexOf('id="pre-meeting"');
  const formEnd = html.indexOf('</section>', formStart);
  assert.ok(formStart > 0 && formEnd > formStart, 'form section present');
  const form = html.slice(formStart, formEnd);
  assert.doesNotMatch(form, /<details/, 'form is not nested in details');
  assert.doesNotMatch(html.match(/<section id="pre-meeting"[^>]*>/)[0], /\shidden/, 'form section is visible by default');
  assert.match(form, /id="pre-purpose" type="text"/);
  assert.match(form, /<textarea id="pre-background"/);

  const moreTag = html.match(/<details id="ai-more"[^>]*>/);
  assert.ok(moreTag, 'the details block is present');
  assert.doesNotMatch(moreTag[0], /\sopen/, 'the details block is closed by default');
  assert.ok(html.indexOf('<details id="ai-more"') > formEnd, 'the form comes before the details block');
});

test('app.html and the new modules write text with textContent or value only, never innerHTML', () => {
  for (const f of ['app.html', 'js/app.js', 'js/pre-meeting.js', 'js/degrade.js']) {
    assert.doesNotMatch(readRoot(f), /innerHTML|insertAdjacentHTML|outerHTML/, f);
  }
});

test('the pre-meeting module is storage-free and touches no browser API', () => {
  const src = readRoot('js/pre-meeting.js');
  assert.doesNotMatch(src, /chrome\.|localStorage|sessionStorage|indexedDB|\.(get|set|remove)Item\(/);
});

// --- controller seams: repaint on the form, and Retry-After reaching the hint -------------

// Only what these tests need: a clock whose timers run when advance() moves time forward.
function fakeTimers() {
  let t = 0;
  let nextId = 1;
  const pending = new Map();
  return {
    now: () => t,
    setTimer(fn, ms) {
      const id = nextId++;
      pending.set(id, { due: t + ms, fn, seq: id });
      return id;
    },
    clearTimer: (id) => pending.delete(id),
    advance(ms) {
      const target = t + ms;
      for (;;) {
        let next = null;
        for (const [id, p] of pending) {
          if (p.due <= target && (!next || p.due < next.p.due || (p.due === next.p.due && p.seq < next.p.seq))) next = { id, p };
        }
        if (!next) break;
        pending.delete(next.id);
        t = next.p.due;
        next.p.fn();
      }
      t = target;
    },
  };
}

const flushPromises = async () => {
  for (let i = 0; i < 25; i += 1) await new Promise((resolve) => setImmediate(resolve));
};

const FAKE_SETTINGS = {
  provider: 'ollama-cloud',
  apiKey: 'test-key-not-real',
  model: { fast: 'deepseek-v4.1-flash', main: 'deepseek-v4-pro' },
};

test('setPreMeetingContext repaints once with the new purpose (the pane shows it without waiting)', () => {
  const snaps = [];
  const ai = createAiController({
    client: { chat: async () => ({ ok: false, code: 'gate_closed' }) },
    storage: { getItem: async () => undefined },
    permissions: { hasOllamaPermission: async () => 'denied' },
    onUpdate: (snap) => snaps.push(snap),
  });
  const before = snaps.length;
  ai.setPreMeetingContext({ purpose: '架空の目的' });
  assert.equal(snaps.length, before + 1);
  assert.equal(snaps.at(-1).state.preMeetingContext.purpose, '架空の目的');
});

test('a 429 with Retry-After reaches the snapshot, so the hint can say how long to wait', async () => {
  const clock = fakeTimers();
  const ai = createAiController({
    client: { chat: async () => ({ ok: false, code: 'rate_limited', retryAfterMs: 30_000 }) },
    storage: {
      getItem: async (key) => ({ aiEnabledGate: true, aiSettings: FAKE_SETTINGS })[key],
    },
    permissions: { hasOllamaPermission: async () => 'granted' },
    now: clock.now,
    setTimer: clock.setTimer,
    clearTimer: clock.clearTimer,
  });
  await ai.start();
  await flushPromises();
  ai.onFinalSegment({ seq: 1, text: '架空の発言', t: 0 });
  clock.advance(10_000);
  await flushPromises();
  const snap = ai.snapshot();
  assert.equal(snap.flags.error, 'rate_limited');
  assert.equal(snap.retryAfterMs, 30_000);
  assert.equal(degradeMessageOf(snap.flags.error, { ...snap.flags, retryAfterMs: snap.retryAfterMs }).text.includes('約 30 秒'), true);
});
