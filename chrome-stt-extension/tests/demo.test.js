import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  parseDemoQuery,
  buildDemoState,
  demoFlagsOf,
  applyDemoTheme,
  renderDemoPage,
  DEMO_NAMES,
  DEMO_THEMES,
  DEMO_FROZEN_IDS,
} from '../js/demo.js';
import { aiLockOf, LOCK_REASON } from '../js/ai-view.js';
import { CAPS } from '../js/ai-state.js';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const readRoot = (name) => readFileSync(join(root, name), 'utf8');

// Element double: records the text, visibility, disabled state and children the pane writes.
function fakeEl() {
  return {
    textContent: '',
    hidden: false,
    disabled: false,
    dataset: {},
    attrs: {},
    children: [],
    setAttribute(k, v) {
      this.attrs[k] = v;
    },
    replaceChildren(...children) {
      this.children = children;
    },
  };
}

function fixture() {
  const frozen = Object.fromEntries(DEMO_FROZEN_IDS.map((id) => [id, fakeEl()]));
  const doc = {
    documentElement: { dataset: {} },
    getElementById: (id) => frozen[id] ?? null,
    createElement: () => fakeEl(),
    frozen,
  };
  const els = {
    toggle: fakeEl(),
    status: fakeEl(),
    lockNote: fakeEl(),
    topicNo: fakeEl(),
    topicTitle: fakeEl(),
    topicList: fakeEl(),
    purpose: fakeEl(),
    background: fakeEl(),
    conditions: fakeEl(),
    proposal: fakeEl(),
    modeButtons: { deep: fakeEl(), expand: fakeEl(), converge: fakeEl() },
    driftSlot: fakeEl(),
    driftStrip: fakeEl(),
    driftReason: fakeEl(),
    driftSay: fakeEl(),
    noDriftStrip: fakeEl(),
  };
  return { doc, els };
}

test('parseDemoQuery maps every combination of demo and theme; unknown or missing values become null', () => {
  const demoValues = [...DEMO_NAMES, 'bogus', '', 'OFFTOPIC', null];
  const themeValues = [...DEMO_THEMES, 'auto', '', 'LIGHT', null];
  for (const d of demoValues) {
    for (const t of themeValues) {
      const params = new URLSearchParams();
      if (d !== null) params.set('demo', d);
      if (t !== null) params.set('theme', t);
      const expected = {
        demo: DEMO_NAMES.includes(d) ? d : null,
        theme: DEMO_THEMES.includes(t) ? t : null,
      };
      assert.deepEqual(parseDemoQuery(`?${params}`), expected, `demo=${d} theme=${t}`);
    }
  }
});

test('parseDemoQuery accepts a search string with or without the leading ?, and empty input gives nulls', () => {
  assert.deepEqual(parseDemoQuery('demo=locked&theme=dark'), { demo: 'locked', theme: 'dark' });
  assert.deepEqual(parseDemoQuery('?theme=light'), { demo: null, theme: 'light' });
  assert.deepEqual(parseDemoQuery(''), { demo: null, theme: null });
  assert.deepEqual(parseDemoQuery(), { demo: null, theme: null });
  assert.deepEqual(parseDemoQuery(undefined), { demo: null, theme: null });
  assert.deepEqual(parseDemoQuery(null), { demo: null, theme: null });
});

test('buildDemoState returns a fictional MeetingState for each demo, within the 5-item caps', () => {
  for (const name of DEMO_NAMES) {
    const s = buildDemoState(name);
    assert.equal(s.lang, 'ja-JP');
    assert.match(s.meetingId, /fictional/);
    assert.ok(s.topics.length >= 1, name);
    for (const t of s.topics) {
      assert.ok(t.background.length <= CAPS.background, `${name} background`);
      assert.ok(t.conditions.length <= CAPS.conditions, `${name} conditions`);
    }
    assert.ok(s.preMeetingContext.background.length <= CAPS.background, `${name} pre background`);
    assert.ok(s.proposal.recommendedAction.length > 0, name);
  }
});

test('buildDemoState: only offtopic raises the drift alert, and it carries a Japanese spoken line', () => {
  assert.equal(buildDemoState('offtopic').offTopicAlert.isOffTopic, true);
  assert.match(buildDemoState('offtopic').offTopicAlert.suggestedLine, /[぀-ヿ]/);
  assert.equal(buildDemoState('idle').offTopicAlert.isOffTopic, false);
  assert.equal(buildDemoState('locked').offTopicAlert.isOffTopic, false);
});

test('buildDemoState and demoFlagsOf reject unknown names instead of rendering something', () => {
  assert.throws(() => buildDemoState('bogus'), RangeError);
  assert.throws(() => demoFlagsOf(undefined), RangeError);
});

test('demoFlagsOf: locked is closed by the gate and shows the gate reason; the others are unlocked', () => {
  assert.equal(aiLockOf(demoFlagsOf('locked')).reason, LOCK_REASON.GATE);
  assert.equal(aiLockOf(demoFlagsOf('idle')).locked, false);
  assert.equal(aiLockOf(demoFlagsOf('offtopic')).locked, false);
});

test('renderDemoPage: offtopic shows the drift strip, idle shows no drift, locked shows the gate reason', () => {
  const off = fixture();
  renderDemoPage('offtopic', off);
  assert.equal(off.els.driftStrip.hidden, false);
  assert.equal(off.els.noDriftStrip.hidden, true);
  assert.equal(off.els.driftSay.textContent, buildDemoState('offtopic').offTopicAlert.suggestedLine);

  const idle = fixture();
  renderDemoPage('idle', idle);
  assert.equal(idle.els.driftStrip.hidden, true);
  assert.equal(idle.els.noDriftStrip.hidden, false);

  const locked = fixture();
  renderDemoPage('locked', locked);
  assert.equal(locked.els.toggle.disabled, true);
  assert.equal(locked.els.toggle.attrs['aria-checked'], 'false');
  assert.equal(locked.els.lockNote.textContent, LOCK_REASON.GATE);
  assert.equal(locked.els.lockNote.hidden, false);
});

test('renderDemoPage disables the recording and language controls on every demo', () => {
  for (const name of DEMO_NAMES) {
    const f = fixture();
    renderDemoPage(name, f);
    for (const id of DEMO_FROZEN_IDS) assert.equal(f.doc.frozen[id].disabled, true, `${name} ${id}`);
  }
});

test('applyDemoTheme sets data-theme for light and dark only; anything else leaves the root alone', () => {
  const doc = { documentElement: { dataset: {} } };
  applyDemoTheme(doc, 'light');
  assert.equal(doc.documentElement.dataset.theme, 'light');
  applyDemoTheme(doc, 'dark');
  assert.equal(doc.documentElement.dataset.theme, 'dark');
  applyDemoTheme(doc, 'auto');
  applyDemoTheme(doc, null);
  assert.equal(doc.documentElement.dataset.theme, 'dark');
});

test('demo path sends nothing: no fetch, no chrome API, no controller, while every demo renders', () => {
  const realFetch = globalThis.fetch;
  const hadChrome = Object.prototype.hasOwnProperty.call(globalThis, 'chrome');
  const realChrome = globalThis.chrome;
  const calls = [];
  const trap = (label) => () => {
    calls.push(label);
    throw new Error(`demo must not call ${label}`);
  };
  globalThis.fetch = trap('fetch');
  globalThis.chrome = new Proxy({}, { get: (_t, prop) => { calls.push(`chrome.${String(prop)}`); throw new Error('no chrome'); } });
  try {
    for (const name of DEMO_NAMES) {
      const doc = fixture().doc;
      applyDemoTheme(doc, 'dark');
      renderDemoPage(name, { doc, els: fixture().els });
    }
  } finally {
    globalThis.fetch = realFetch;
    if (hadChrome) globalThis.chrome = realChrome;
    else delete globalThis.chrome;
  }
  assert.deepEqual(calls, []);
});

test('demo.js imports no client, controller, storage, permission, or network code and never writes HTML', () => {
  const src = readRoot('js/demo.js');
  for (const banned of ['fetch(', 'chrome', 'localStorage', 'createAiController', 'ai-controller', 'ai-client', 'ai-settings', 'innerHTML', 'XMLHttpRequest', 'WebSocket']) {
    assert.equal(src.includes(banned), false, `demo.js must not mention ${banned}`);
  }
  assert.equal(/from '\.\/(ai-controller|ai-client|ai-settings|ai-scheduler|ai-prompt|recognition|capture)\.js'/.test(src), false);
});

test('app.js: the demo branch calls only the demo renderer, and the controller is created only in initLive', () => {
  const src = readRoot('js/app.js');
  const start = src.indexOf('const demoQuery = ');
  const end = src.indexOf('initLive();', start);
  assert.ok(start > 0 && end > start, 'demo branch found');
  const branch = src.slice(start, end);
  const demoBranch = branch.slice(branch.indexOf('if (demoQuery.demo) {'), branch.indexOf('} else {'));
  assert.match(demoBranch, /renderDemoPage\(demoQuery\.demo, \{ doc: document, els: aiEls \}\);/);
  for (const banned of ['createAiController', 'ai.start', 'ai.refresh', 'chrome', 'fetch', 'addEventListener', 'startRecognition', 'acquireCapture']) {
    assert.equal(demoBranch.includes(banned), false, `demo branch must not use ${banned}`);
  }
  const liveStart = src.indexOf('async function initLive()');
  const liveEnd = src.indexOf('\n}\n', liveStart);
  const live = src.slice(liveStart, liveEnd);
  assert.match(live, /ai = createAiController\(/);
  assert.equal(src.slice(0, liveStart).includes('createAiController('), false, 'no controller outside initLive');
  assert.equal(src.slice(0, liveStart).includes('let ai = null;'), true);
});

test('app.js: no innerHTML is introduced by the demo or the layout work', () => {
  assert.equal(readRoot('js/app.js').includes('innerHTML'), false);
  assert.equal(readRoot('js/demo.js').includes('innerHTML'), false);
});
