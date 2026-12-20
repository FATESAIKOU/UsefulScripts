/**
 * AI pane view for the meeting support UI (DESIGN-meeting §0.3, §4.3, §8; appendix A-2, d3a).
 *
 * `buildAiViewModel` and the status helpers are pure. `renderAiPane` only writes to the
 * elements it is given, and it writes text with `textContent` only: model output never
 * becomes markup. Nothing here sends anything; the AI switch is a state indicator until d3b.
 */

import { PERMISSION_STATES } from './ai-permissions.js';
import { PROPOSAL_MODES, TOPIC_STATUS, CAPS } from './ai-state.js';

export const AI_LABELS = Object.freeze({
  idle: 'AI 待機',
  sending: 'AI 送信中',
  stopped: 'AI 停止中',
  error: 'AI エラー',
});

export const LOCK_REASON = Object.freeze({
  GATE: '実機確認前は無効のため、AI 支援は使えません。',
  NO_SETTINGS: 'API キーが未設定です。設定ページで設定ファイルを読み込んでください。',
  NO_PERMISSION: '接続権限が未許可です。設定ページで許可してください。',
});

export const PROPOSAL_LABELS = Object.freeze({ deep: '深掘り', expand: '広げる', converge: 'まとめる' });

export const EMPTY_TEXT = Object.freeze({
  NO_TOPIC: '論点はまだありません',
  UNTITLED: '（無題）',
  PROPOSAL: 'AI 提案はまだありません',
});

/** Flags the pane reads. Anything not explicitly true (or granted) counts as off. */
export function normalizeFlags(flags = {}) {
  return {
    gate: flags.gate === true,
    permission: flags.permission ?? PERMISSION_STATES.DENIED,
    hasSettings: flags.hasSettings === true,
    switchOn: flags.switchOn === true,
    sending: flags.sending === true,
    error: flags.error || null,
  };
}

/** Locked unless the gate is open, the host permission is granted, and settings exist. */
export function aiLockOf(flags) {
  const f = normalizeFlags(flags);
  if (!f.gate) return { locked: true, reason: LOCK_REASON.GATE };
  if (!f.hasSettings) return { locked: true, reason: LOCK_REASON.NO_SETTINGS };
  if (f.permission !== PERMISSION_STATES.GRANTED) return { locked: true, reason: LOCK_REASON.NO_PERMISSION };
  return { locked: false, reason: null };
}

/** Key of the indicator state: `stopped` when the switch is off or locked, then `error`, `sending`, `idle`. */
export function aiStatusKeyOf(flags) {
  const f = normalizeFlags(flags);
  if (!f.switchOn || aiLockOf(f).locked) return 'stopped';
  if (f.error) return 'error';
  return f.sending ? 'sending' : 'idle';
}

/** The label shown next to the switch, one of the four AI_LABELS. */
export function aiStatusOf(flags) {
  return AI_LABELS[aiStatusKeyOf(flags)];
}

/** Switch press. A locked switch cannot turn on; it is forced off. */
export function toggleSwitch(flags) {
  const f = normalizeFlags(flags);
  if (aiLockOf(f).locked) return { ...f, switchOn: false };
  return { ...f, switchOn: !f.switchOn };
}

const firstLine = (text) => String(text ?? '').split(/\r?\n/)[0];

function visibleTopics(state) {
  return state.topics.filter((t) => t.status !== TOPIC_STATUS.MERGED);
}

/**
 * Plain data for the pane. Merged topics are not counted or listed; `第 N / M` counts the rest.
 * With no active topic, purpose and background fall back to the pre-meeting context.
 */
export function buildAiViewModel(state, flagsInput = {}) {
  const flags = normalizeFlags(flagsInput);
  const lock = aiLockOf(flags);
  const checked = flags.switchOn && !lock.locked;
  const visible = visibleTopics(state);
  const active = visible.find((t) => t.id === state.activeTopicId) ?? null;
  const pre = state.preMeetingContext;
  const alert = state.offTopicAlert;

  return {
    statusKey: aiStatusKeyOf(flags),
    status: aiStatusOf(flags),
    toggle: { checked, disabled: lock.locked },
    lock,
    showDriftSlot: checked,
    topicNo: active ? `第 ${visible.indexOf(active) + 1} / ${visible.length}` : '',
    topicTitle: active ? active.title || EMPTY_TEXT.UNTITLED : EMPTY_TEXT.NO_TOPIC,
    topicItems: visible.map((t) => ({ text: t.title || EMPTY_TEXT.UNTITLED, current: t.id === active?.id })),
    purpose: firstLine(active ? active.purpose : pre.purpose),
    background: (active ? active.background : pre.background).slice(0, CAPS.background),
    conditions: active ? active.conditions.slice(0, CAPS.conditions) : [],
    drift: { show: alert.isOffTopic === true, reason: alert.reason, suggestedLine: alert.suggestedLine },
    proposalText: state.proposal.recommendedAction || EMPTY_TEXT.PROPOSAL,
    modes: PROPOSAL_MODES.map((mode) => ({
      mode,
      label: PROPOSAL_LABELS[mode],
      pressed: state.proposal.mode === mode,
    })),
  };
}

function setText(el, text) {
  el.textContent = text ?? '';
}

function fillList(listEl, items, doc) {
  listEl.replaceChildren(
    ...items.map((item) => {
      const li = doc.createElement('li');
      li.textContent = item.text;
      if (item.current) li.setAttribute('aria-current', 'true');
      return li;
    }),
  );
}

/**
 * Writes the view model into `ui.els` and returns it. `ui.flags` are the switch and gate flags,
 * `ui.doc` defaults to the global document.
 */
export function renderAiPane(state, ui) {
  const { els } = ui;
  const doc = ui.doc ?? globalThis.document;
  const vm = buildAiViewModel(state, ui.flags);

  setText(els.topicNo, vm.topicNo);
  setText(els.topicTitle, vm.topicTitle);
  fillList(els.topicList, vm.topicItems, doc);
  setText(els.purpose, vm.purpose);
  fillList(els.background, vm.background.map((text) => ({ text })), doc);
  fillList(els.conditions, vm.conditions.map((text) => ({ text })), doc);

  setText(els.proposal, vm.proposalText);
  for (const m of vm.modes) {
    els.modeButtons[m.mode].setAttribute('aria-pressed', String(m.pressed));
  }

  els.toggle.setAttribute('aria-checked', String(vm.toggle.checked));
  els.toggle.disabled = vm.toggle.disabled;
  els.toggle.dataset.state = vm.statusKey;
  setText(els.status, vm.status);
  setText(els.lockNote, vm.lock.reason ?? '');
  els.lockNote.hidden = vm.lock.reason === null;

  els.driftSlot.hidden = !vm.showDriftSlot;
  els.driftStrip.hidden = !vm.drift.show;
  els.noDriftStrip.hidden = vm.drift.show;
  setText(els.driftReason, vm.drift.reason);
  setText(els.driftSay, vm.drift.suggestedLine);

  return vm;
}

/** Opens the options page. Returns false (never throws) outside an extension page. */
export function openSettingsPage(runtime = globalThis.chrome?.runtime) {
  try {
    if (typeof runtime?.openOptionsPage !== 'function') return false;
    const result = runtime.openOptionsPage();
    if (result && typeof result.catch === 'function') result.catch(() => {});
    return true;
  } catch {
    return false;
  }
}
