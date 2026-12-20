import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  buildAiViewModel,
  renderAiPane,
  aiLockOf,
  aiStatusOf,
  aiStatusKeyOf,
  toggleSwitch,
  openSettingsPage,
  LOCK_REASON,
} from '../js/ai-view.js';
import {
  createMeetingState,
  addTopic,
  switchTopic,
  mergeTopics,
  setProposal,
  setOffTopicAlert,
} from '../js/ai-state.js';
import { PERMISSION_STATES } from '../js/ai-permissions.js';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const readRoot = (name) => readFileSync(join(root, name), 'utf8');

// Fictional reading group. No real names anywhere in this file.
function fictionalMeeting() {
  let s = createMeetingState({
    meetingId: 'fictional-reading-group-01',
    lang: 'ja-JP',
    preMeetingContext: { purpose: '虛構讀書會的目的', background: ['前回の続き'] },
  });
  s = addTopic(s, {
    id: 't1',
    title: '第 3 章の回顧',
    purpose: '概念をそろえる',
    background: ['b1', 'b2', 'b3', 'b4', 'b5', 'b6'],
    conditions: ['c1', 'c2', 'c3', 'c4', 'c5', 'c6'],
  }, 1000);
  s = addTopic(s, { id: 't2', title: '分担', purpose: '担当を決める', background: ['x'], conditions: [] }, 2000);
  s = setProposal(s, { recommendedAction: '担当の候補を二つ出す', mode: 'deep' }, 3000);
  s = setOffTopicAlert(s, { isOffTopic: true, reason: '話題が外れた', suggestedLine: 'あとで決めましょう' }, 5, 3000);
  return s;
}

const GRANTED_FLAGS = { gate: true, permission: PERMISSION_STATES.GRANTED, hasSettings: true };

// Minimal element double: records textContent, hidden, disabled, attributes and children.
function fakeEl(tag = 'div') {
  return {
    tag,
    textContent: '',
    hidden: false,
    disabled: false,
    dataset: {},
    attrs: {},
    children: [],
    setAttribute(k, v) { this.attrs[k] = String(v); },
    getAttribute(k) { return this.attrs[k] ?? null; },
    replaceChildren(...nodes) { this.children = nodes; },
  };
}
const fakeDoc = { createElement: (tag) => fakeEl(tag) };

function fakeEls() {
  return {
    toggle: fakeEl('button'),
    status: fakeEl('span'),
    settingsBtn: fakeEl('button'),
    lockNote: fakeEl('p'),
    topicNo: fakeEl('span'),
    topicTitle: fakeEl('h2'),
    modeButtons: { deep: fakeEl('button'), expand: fakeEl('button'), converge: fakeEl('button') },
    proposal: fakeEl('p'),
    topicList: fakeEl('ol'),
    purpose: fakeEl('p'),
    background: fakeEl('ul'),
    conditions: fakeEl('ul'),
    driftSlot: fakeEl('div'),
    driftStrip: fakeEl('div'),
    driftReason: fakeEl('div'),
    driftSay: fakeEl('p'),
    noDriftStrip: fakeEl('div'),
  };
}

// ---- view model -----------------------------------------------------------

test('view model: empty meeting shows empty-state copy and a locked switch', () => {
  const vm = buildAiViewModel(createMeetingState({ meetingId: '', lang: 'ja-JP' }), {});
  assert.equal(vm.topicNo, '');
  assert.equal(vm.topicTitle, '論点はまだありません');
  assert.deepEqual(vm.topicItems, []);
  assert.deepEqual(vm.background, []);
  assert.deepEqual(vm.conditions, []);
  assert.equal(vm.purpose, '');
  assert.equal(vm.proposalText, 'AI 提案はまだありません');
  assert.deepEqual(vm.toggle, { checked: false, disabled: true });
  assert.equal(vm.status, 'AI 停止中');
  assert.equal(vm.showDriftSlot, false);
});

test('view model: active topic shows 第 N / M, its purpose, background and conditions capped at 5', () => {
  const s = fictionalMeeting();
  const vm = buildAiViewModel(s, GRANTED_FLAGS);
  assert.equal(vm.topicNo, '第 2 / 2');
  assert.equal(vm.topicTitle, '分担');
  assert.equal(vm.purpose, '担当を決める');
  assert.deepEqual(vm.background, ['x']);
  assert.deepEqual(vm.conditions, []);
  assert.equal(vm.proposalText, '担当の候補を二つ出す');
  assert.deepEqual(vm.topicItems, [
    { text: '第 3 章の回顧', current: false },
    { text: '分担', current: true },
  ]);
});

test('view model: switching topic moves 第 N / M and caps background and conditions at 5', () => {
  const s = switchTopic(fictionalMeeting(), 't1', 4000);
  const vm = buildAiViewModel(s, GRANTED_FLAGS);
  assert.equal(vm.topicNo, '第 1 / 2');
  assert.equal(vm.topicTitle, '第 3 章の回顧');
  assert.deepEqual(vm.background, ['b1', 'b2', 'b3', 'b4', 'b5']);
  assert.deepEqual(vm.conditions, ['c1', 'c2', 'c3', 'c4', 'c5']);
});

test('view model: caps hold even when the state itself is over the limit', () => {
  const s = fictionalMeeting();
  const over = { ...s, topics: s.topics.map((t) => ({ ...t, background: ['1', '2', '3', '4', '5', '6', '7'], conditions: ['1', '2', '3', '4', '5', '6', '7'] })) };
  const vm = buildAiViewModel(over, GRANTED_FLAGS);
  assert.equal(vm.background.length, 5);
  assert.equal(vm.conditions.length, 5);
});

test('view model: merged topics are neither counted nor listed', () => {
  const s = mergeTopics(fictionalMeeting(), 't1', 't2', 5000);
  const vm = buildAiViewModel(s, GRANTED_FLAGS);
  assert.equal(vm.topicNo, '第 1 / 1');
  assert.deepEqual(vm.topicItems, [{ text: '分担', current: true }]);
});

test('view model: purpose is one line; with no active topic the pre-meeting context is used', () => {
  let s = addTopic(createMeetingState({ meetingId: 'm', lang: 'en-US' }), {
    id: 't1',
    title: 'T',
    purpose: '第一行\n第二行',
  }, 1);
  assert.equal(buildAiViewModel(s, {}).purpose, '第一行');

  s = createMeetingState({
    meetingId: 'm',
    lang: 'ja-JP',
    preMeetingContext: { purpose: '全体の目的', background: ['前提'] },
  });
  const vm = buildAiViewModel(s, {});
  assert.equal(vm.purpose, '全体の目的');
  assert.deepEqual(vm.background, ['前提']);
});

test('view model: off-topic reminder follows isOffTopic and carries the suggested line', () => {
  const on = buildAiViewModel(fictionalMeeting(), GRANTED_FLAGS);
  assert.deepEqual(on.drift, { show: true, reason: '話題が外れた', suggestedLine: 'あとで決めましょう' });

  const off = buildAiViewModel(setOffTopicAlert(fictionalMeeting(), { isOffTopic: false, suggestedLine: 'x' }, 9, 9), GRANTED_FLAGS);
  assert.equal(off.drift.show, false);
  assert.equal(off.drift.suggestedLine, 'x');
});

test('view model: the mode buttons reflect proposal.mode only', () => {
  const s = setProposal(fictionalMeeting(), { mode: 'converge' }, 6000);
  const vm = buildAiViewModel(s, GRANTED_FLAGS);
  assert.deepEqual(
    vm.modes.map((m) => [m.mode, m.label, m.pressed]),
    [['deep', '深掘り', false], ['expand', '広げる', false], ['converge', 'まとめる', true]],
  );
  assert.equal(vm.proposalText, '担当の候補を二つ出す', 'an empty new recommendation keeps the previous text');
});

// ---- lock, status and switch ------------------------------------------------

test('aiLockOf: gate is checked first, then settings, then permission', () => {
  assert.deepEqual(aiLockOf({}), { locked: true, reason: LOCK_REASON.GATE });
  assert.deepEqual(aiLockOf({ gate: true, permission: PERMISSION_STATES.GRANTED }), { locked: true, reason: LOCK_REASON.NO_SETTINGS });
  assert.deepEqual(aiLockOf({ gate: true, hasSettings: true, permission: PERMISSION_STATES.DENIED }), { locked: true, reason: LOCK_REASON.NO_PERMISSION });
  assert.deepEqual(aiLockOf(GRANTED_FLAGS), { locked: false, reason: null });
  assert.match(LOCK_REASON.GATE, /実機確認前は無効/);
});

test('aiStatusOf: the four labels for the named cases', () => {
  assert.equal(aiStatusOf({ ...GRANTED_FLAGS, switchOn: true }), 'AI 待機');
  assert.equal(aiStatusOf({ ...GRANTED_FLAGS, switchOn: true, sending: true }), 'AI 送信中');
  assert.equal(aiStatusOf({ ...GRANTED_FLAGS, switchOn: false }), 'AI 停止中');
  assert.equal(aiStatusOf({ ...GRANTED_FLAGS, switchOn: true, error: 'send_failed' }), 'AI エラー');
  assert.equal(aiStatusOf({ ...GRANTED_FLAGS, switchOn: true, sending: true, error: 'x' }), 'AI エラー');
  assert.equal(aiStatusOf({ switchOn: true, sending: true, error: 'x' }), 'AI 停止中', 'locked AI is stopped, not in error');
  assert.equal(aiStatusKeyOf({ ...GRANTED_FLAGS, switchOn: true, sending: true }), 'sending');
});

test('aiStatusOf: every combination of the six inputs follows the rule', () => {
  const permissions = Object.values(PERMISSION_STATES);
  const bools = [false, true];
  let checked = 0;
  for (const gate of bools) for (const hasSettings of bools) for (const permission of permissions)
    for (const switchOn of bools) for (const sending of bools) for (const error of [null, 'send_failed']) {
      const flags = { gate, hasSettings, permission, switchOn, sending, error };
      const runnable = gate && hasSettings && permission === 'granted';
      const expected = !switchOn || !runnable ? 'AI 停止中' : error ? 'AI エラー' : sending ? 'AI 送信中' : 'AI 待機';
      assert.equal(aiStatusOf(flags), expected, JSON.stringify(flags));
      checked += 1;
    }
  assert.equal(checked, 2 * 2 * 4 * 2 * 2 * 2);
});

test('toggleSwitch: a locked gate (false) cannot turn the switch on', () => {
  const locked = { gate: false, hasSettings: true, permission: PERMISSION_STATES.GRANTED };
  assert.equal(toggleSwitch(locked).switchOn, false);
  assert.equal(toggleSwitch({ ...locked, switchOn: true }).switchOn, false);
  assert.equal(toggleSwitch(GRANTED_FLAGS).switchOn, true);
  assert.equal(toggleSwitch({ ...GRANTED_FLAGS, switchOn: true }).switchOn, false);
});

// ---- rendering (fake DOM) ---------------------------------------------------

test('renderAiPane: locked switch is disabled, off, and shows the reason', () => {
  const els = fakeEls();
  renderAiPane(fictionalMeeting(), { els, flags: { gate: false, switchOn: true }, doc: fakeDoc });
  assert.equal(els.toggle.disabled, true);
  assert.equal(els.toggle.getAttribute('aria-checked'), 'false');
  assert.equal(els.status.textContent, 'AI 停止中');
  assert.equal(els.lockNote.hidden, false);
  assert.match(els.lockNote.textContent, /実機確認前は無効/);
  assert.equal(els.driftSlot.hidden, true);
});

test('renderAiPane: unlocked switch can be on, the lock note hides, and the status follows', () => {
  const els = fakeEls();
  renderAiPane(fictionalMeeting(), { els, flags: { ...GRANTED_FLAGS, switchOn: true, sending: true }, doc: fakeDoc });
  assert.equal(els.toggle.disabled, false);
  assert.equal(els.toggle.getAttribute('aria-checked'), 'true');
  assert.equal(els.toggle.dataset.state, 'sending');
  assert.equal(els.status.textContent, 'AI 送信中');
  assert.equal(els.lockNote.hidden, true);
  assert.equal(els.driftSlot.hidden, false);
});

test('renderAiPane: drift strip and the no-drift strip follow isOffTopic', () => {
  const els = fakeEls();
  renderAiPane(fictionalMeeting(), { els, flags: { ...GRANTED_FLAGS, switchOn: true }, doc: fakeDoc });
  assert.equal(els.driftStrip.hidden, false);
  assert.equal(els.noDriftStrip.hidden, true);
  assert.equal(els.driftReason.textContent, '話題が外れた');
  assert.equal(els.driftSay.textContent, 'あとで決めましょう');

  const calm = setOffTopicAlert(fictionalMeeting(), { isOffTopic: false }, 9, 9);
  renderAiPane(calm, { els, flags: { ...GRANTED_FLAGS, switchOn: true }, doc: fakeDoc });
  assert.equal(els.driftStrip.hidden, true);
  assert.equal(els.noDriftStrip.hidden, false);
});

test('renderAiPane: mode buttons only change aria-pressed', () => {
  const els = fakeEls();
  renderAiPane(setProposal(fictionalMeeting(), { mode: 'expand' }, 7), { els, flags: GRANTED_FLAGS, doc: fakeDoc });
  assert.equal(els.modeButtons.deep.getAttribute('aria-pressed'), 'false');
  assert.equal(els.modeButtons.expand.getAttribute('aria-pressed'), 'true');
  assert.equal(els.modeButtons.converge.getAttribute('aria-pressed'), 'false');
});

test('renderAiPane: model output is written as text; markup-looking strings stay text', () => {
  const payload = '<img src=x onerror="alert(1)"><b>x</b>';
  const s = addTopic(createMeetingState({ meetingId: 'm', lang: 'ja-JP' }), {
    id: 't1',
    title: payload,
    purpose: payload,
    background: [payload],
    conditions: [payload],
  }, 1);
  const withProposal = setProposal(s, { recommendedAction: payload, mode: 'deep' }, 2);
  const els = fakeEls();
  renderAiPane(withProposal, { els, flags: GRANTED_FLAGS, doc: fakeDoc });

  assert.equal(els.topicTitle.textContent, payload);
  assert.equal(els.topicTitle.children.length, 0);
  assert.equal(els.purpose.textContent, payload);
  assert.equal(els.proposal.textContent, payload);
  assert.equal(els.background.children.length, 1);
  assert.equal(els.background.children[0].textContent, payload);
  assert.equal(els.background.children[0].children.length, 0);
  assert.equal(els.conditions.children[0].textContent, payload);
  assert.equal(els.topicList.children[0].textContent, payload);
});

test('ai-view.js never builds markup from strings', () => {
  const src = readRoot('js/ai-view.js');
  assert.doesNotMatch(src, /innerHTML|outerHTML|insertAdjacentHTML|document\.write/);
  assert.doesNotMatch(src, /https?:\/\//, 'no remote URLs');
  assert.doesNotMatch(src, /\bfetch\(/, 'the view never sends');
});

test('openSettingsPage: opens the options page when available and never throws', () => {
  let opened = 0;
  assert.equal(openSettingsPage({ openOptionsPage: () => { opened += 1; } }), true);
  assert.equal(opened, 1);
  assert.equal(openSettingsPage(undefined), false);
  assert.equal(openSettingsPage({}), false);
  assert.equal(openSettingsPage({ openOptionsPage: () => { throw new Error('no'); } }), false);
  assert.equal(openSettingsPage({ openOptionsPage: () => Promise.reject(new Error('no')) }), true);
});

// ---- app.html / app.css contracts (static) ---------------------------------

// Ids bound by app.js on main (getElementById list, unchanged by d3a).
const EXISTING_IDS = [
  'download-btn', 'error-box', 'error-close', 'error-detail', 'error-text', 'install-btn', 'jump-btn',
  'lang-select', 'lang-status-text', 'meter', 'mode-select', 'notice-box', 'notice-close', 'notice-text',
  'pause-btn', 'source-note', 'start-btn', 'status-badge', 'status-text', 'stop-btn', 'timer',
  'transcript', 'transcript-empty',
];

const VOID = new Set(['meta', 'link', 'input', 'img', 'br', 'hr', 'source', 'track', 'wbr']);
const HIDDEN_ATTR = /\shidden(\s|=|$)/;
const OPEN_ATTR = /\sopen(\s|=|$)/;

// Walks the markup and records each element with an id, its ancestors, and its position.
function elementsWithIds(src) {
  const html = src.replace(/<!--[\s\S]*?-->/g, '');
  const stack = [];
  const found = new Map();
  const re = /<(\/?)([a-zA-Z][\w-]*)((?:\s[^>]*?)?)(\/?)>/g;
  let m;
  while ((m = re.exec(html))) {
    const [, close, tagRaw, attrs, selfClose] = m;
    const tag = tagRaw.toLowerCase();
    if (close) {
      const idx = stack.map((s) => s.tag).lastIndexOf(tag);
      if (idx >= 0) stack.length = idx;
      continue;
    }
    const id = (attrs.match(/\sid="([^"]*)"/) ?? [])[1];
    const node = { tag, attrs, pos: m.index, ancestors: stack.slice() };
    if (id) found.set(id, node);
    if (!VOID.has(tag) && selfClose !== '/') stack.push({ tag, attrs });
  }
  return found;
}

// Rendered means: no hidden attribute on it or an ancestor, and no closed <details> above it.
function isRendered(node) {
  if (HIDDEN_ATTR.test(node.attrs)) return false;
  return node.ancestors.every((a) => !HIDDEN_ATTR.test(a.attrs) && (a.tag !== 'details' || OPEN_ATTR.test(a.attrs)));
}

test('app.html: the three AI items are present, rendered, and not inside a hidden or closed block', () => {
  const ids = elementsWithIds(readRoot('app.html'));
  for (const id of ['ai-topic-title', 'ai-mode-deep', 'ai-mode-expand', 'ai-mode-converge', 'ai-proposal']) {
    assert.ok(ids.has(id), `missing #${id}`);
    assert.equal(isRendered(ids.get(id)), true, `#${id} must be rendered on first view`);
  }
  assert.equal(isRendered(ids.get('ai-topic-title')), true);
});

test('app.html: the drift reminder comes before the subtitles in document order', () => {
  const ids = elementsWithIds(readRoot('app.html'));
  assert.ok(ids.get('drift-slot').pos < ids.get('transcript-wrap').pos);
  assert.ok(ids.get('drift-slot').pos < ids.get('transcript').pos);
});

test('app.html: the AI switch starts disabled and the extra details block starts closed', () => {
  const src = readRoot('app.html');
  const ids = elementsWithIds(src);
  assert.match(src.match(/<button[^>]*id="ai-switch"[^>]*>/)[0], /\sdisabled(\s|>|$)/);
  assert.doesNotMatch(src.match(/<details[^>]*>/)[0], /\sopen(\s|>|$)/);
  assert.ok(ids.has('ai-settings-btn'));
});

test('app.html: keeps every id that app.js bound before d3a', () => {
  const ids = elementsWithIds(readRoot('app.html'));
  for (const id of EXISTING_IDS) assert.ok(ids.has(id), `missing #${id}`);
});

test('app.html: every id app.js looks up exists in the markup', () => {
  const ids = elementsWithIds(readRoot('app.html'));
  const used = [...readRoot('js/app.js').matchAll(/\$\('([^']+)'\)/g)].map((x) => x[1]);
  assert.ok(used.length >= EXISTING_IDS.length);
  for (const id of used) assert.ok(ids.has(id), `app.js binds missing #${id}`);
});

test('app.html: only local scripts, no inline script, no inline handlers, no URLs', () => {
  const src = readRoot('app.html');
  const scripts = [...src.matchAll(/<script\b[^>]*>/g)].map((x) => x[0]);
  assert.deepEqual(scripts, ['<script type="module" src="js/app.js">']);
  assert.doesNotMatch(src, /https?:\/\//);
  assert.doesNotMatch(src.replace(/<!--[\s\S]*?-->/g, ''), /\son[a-z]+\s*=/i);
});

test('app.css: no URLs and the subtitle font size is at least 13px', () => {
  const css = readRoot('app.css');
  assert.doesNotMatch(css, /https?:\/\//);
  const rule = css.match(/\.transcript li \{[^}]*font-size:\s*([\d.]+)(rem|px)/);
  assert.ok(rule, 'subtitle rule with font-size not found');
  const px = rule[2] === 'rem' ? Number(rule[1]) * 16 : Number(rule[1]);
  assert.ok(px >= 13, `subtitle font-size is ${px}px`);
});
