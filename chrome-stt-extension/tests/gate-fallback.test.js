import test from 'node:test';
import assert from 'node:assert/strict';
import { createAiController } from '../js/ai-controller.js';
import { createAiPermissions, PERMISSION_STATES } from '../js/ai-permissions.js';
import { renderAiPane, LOCK_REASON } from '../js/ai-view.js';
import { createMeetingState } from '../js/ai-state.js';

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

function paneEls() {
  return {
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
}

const doc = { createElement: () => fakeEl() };

// Storage with no chrome.storage: the read itself throws, as on file://.
const throwingStorage = {
  getItem: async () => {
    throw new ReferenceError('chrome is not defined');
  },
};
// The app's adapter on file://: no chrome, so every read is undefined.
const absentStorage = { getItem: async () => undefined };

function controllerWith(storage, permissions = createAiPermissions(null)) {
  const updates = [];
  let chatCalls = 0;
  const ai = createAiController({
    client: {
      chat: async () => {
        chatCalls += 1;
        return { ok: false, code: 'aborted' };
      },
    },
    storage,
    permissions,
    onUpdate: (snap) => updates.push(snap),
  });
  return { ai, updates, chatCalls: () => chatCalls };
}

// A throwing read resets the permission to `denied`. With absent storage the read does not
// throw, and with no chrome.permissions the permission check reports `unavailable`: never granted.
for (const [label, storage, permission] of [
  ['a throwing storage read', throwingStorage, PERMISSION_STATES.DENIED],
  ['an absent storage (undefined reads)', absentStorage, PERMISSION_STATES.UNAVAILABLE],
]) {
  test(`refresh with ${label} falls back to gate=false, hasSettings=false, not granted, and does not throw`, async () => {
    const { ai, updates } = controllerWith(storage);
    await assert.doesNotReject(ai.refresh());
    const last = updates.at(-1);
    assert.equal(last.flags.gate, false);
    assert.equal(last.flags.hasSettings, false);
    assert.equal(last.flags.permission, permission);
    assert.notEqual(last.flags.permission, PERMISSION_STATES.GRANTED);
    assert.equal(last.flags.switchOn, false);
  });

  test(`the pane shows the gate reason with ${label}, not only the status label`, async () => {
    const { ai, updates } = controllerWith(storage);
    await ai.refresh();
    const els = paneEls();
    renderAiPane(createMeetingState({ meetingId: 'x', lang: 'ja-JP' }), { els, flags: updates.at(-1).flags, doc });
    assert.equal(els.lockNote.textContent, LOCK_REASON.GATE);
    assert.equal(els.lockNote.hidden, false);
    assert.equal(els.toggle.disabled, true);
    assert.equal(els.status.textContent, 'AI 停止中');
  });

  test(`start() with ${label} locks the switch and sends nothing`, async () => {
    const { ai, updates, chatCalls } = controllerWith(storage);
    await ai.start();
    assert.equal(chatCalls(), 0);
    assert.equal(updates.at(-1).flags.switchOn, false);
    assert.equal(ai.snapshot().flags.switchOn, false);
  });
}

test('a permission that was granted is reset to denied when a later storage read fails', async () => {
  const granted = createAiPermissions({
    contains: async () => true,
    request: async () => true,
    onRemoved: { addListener() {} },
  });
  let broken = false;
  const flaky = {
    getItem: async () => {
      if (broken) throw new ReferenceError('chrome is not defined');
      return undefined;
    },
  };
  const { ai } = controllerWith(flaky, granted);
  await ai.refresh();
  assert.equal(ai.snapshot().flags.permission, PERMISSION_STATES.GRANTED);
  broken = true;
  await ai.refresh();
  assert.equal(ai.snapshot().flags.permission, PERMISSION_STATES.DENIED);
  assert.equal(ai.snapshot().flags.gate, false);
});

test('with a gate that reads open but no settings, the pane shows the settings reason, not the gate one', async () => {
  const storage = {
    getItem: async (key) => (key === 'aiEnabledGate' ? true : undefined),
  };
  const { ai, updates } = controllerWith(storage);
  await ai.refresh();
  const last = updates.at(-1);
  assert.equal(last.flags.gate, true);
  assert.equal(last.flags.hasSettings, false);
  const els = paneEls();
  renderAiPane(createMeetingState({ meetingId: 'x', lang: 'ja-JP' }), { els, flags: last.flags, doc });
  assert.notEqual(els.lockNote.textContent, LOCK_REASON.GATE);
  assert.equal(els.lockNote.textContent, LOCK_REASON.NO_SETTINGS);
});
