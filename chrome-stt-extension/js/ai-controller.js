/**
 * Glue between the AI meeting pure modules and the UI (DESIGN-meeting §7, §8; d3b).
 *
 * Everything external is injected: the client (`chat`), the storage adapter
 * (`getItem` only), the permission adapter, the clock and timers, the scheduler
 * factory, the language getter and the view callback `onUpdate(snapshot)`.
 *
 * - Nothing is sent while the gate is closed: `start()` re-reads the gate, the
 *   settings and the permission, and locks the switch (no scheduler, no call) unless
 *   all three allow it. The client repeats the gate check.
 * - The API key is read from storage for each call, passed to the client and kept
 *   in no variable, state, flag, snapshot, or error.
 * - Failures never touch transcript or recording. `auth`, `model_not_allowed` and
 *   `gate_closed` stop the automatic calls; the others back off through the scheduler.
 * - A reply that arrives after `stop()` (or after a fatal stop) is dropped: every
 *   `execute` compares the epoch it started in with the current one before it writes.
 */

import { createAiScheduler } from './ai-scheduler.js';
import {
  RHYTHM,
  ERROR_CODES,
  buildOffTopicPrompt,
  buildDigestPrompt,
  buildSwitchReviewPrompt,
  buildButtonPrompt,
  parseModelOutput,
} from './ai-prompt.js';
import {
  LANGS,
  PROPOSAL_MODES,
  createMeetingState,
  findTopic,
  addTopic,
  updateTopic,
  mergeTopics,
  setProposal,
  setOffTopicAlert,
} from './ai-state.js';
import {
  LIMITS,
  recentWindow,
  unsummarized,
  formatSegments,
  planSummaryFold,
  applySummaryFold,
} from './rolling-summary.js';
import { applyPreMeetingContext } from './pre-meeting.js';
import { readAiEnabledGate, loadSettings } from './ai-settings.js';
import { aiLockOf, LOCK_REASON } from './ai-view.js';
import { CLIENT_ERRORS } from './ai-client.js';
import { PERMISSION_STATES } from './ai-permissions.js';

const FATAL = new Set([CLIENT_ERRORS.AUTH, CLIENT_ERRORS.MODEL_NOT_ALLOWED, CLIENT_ERRORS.GATE_CLOSED]);

/** Japanese hint shown under the switch for each error flag. */
export const ERROR_HINTS = Object.freeze({
  [CLIENT_ERRORS.GATE_CLOSED]: LOCK_REASON.GATE,
  [CLIENT_ERRORS.MODEL_NOT_ALLOWED]: 'モデルが許可リストにありません。設定ページで確認してください。',
  [CLIENT_ERRORS.BAD_REQUEST]: 'リクエストが拒否されました。',
  [CLIENT_ERRORS.AUTH]: '認証エラー（401/403）：設定ページでキーを確認してください。',
  [CLIENT_ERRORS.RATE_LIMITED]: 'レート制限のため待機中です。自動で再試行します。',
  [CLIENT_ERRORS.SERVER]: 'サーバーの一時エラーのため待機中です。自動で再試行します。',
  [CLIENT_ERRORS.OFFLINE_OR_CORS]: 'オフラインまたは接続エラー（CORS の可能性）。自動で再試行します。',
  [CLIENT_ERRORS.TIMEOUT]: '応答がタイムアウトしました。自動で再試行します。',
  [ERROR_CODES.BAD_JSON]: 'AI の応答を読み取れませんでした（この回の結果は破棄）。',
});

const defaultLang = () => 'ja-JP';

export function createAiController({
  client,
  storage,
  permissions,
  createScheduler = createAiScheduler,
  now = () => Date.now(),
  setTimer = (fn, ms) => setTimeout(fn, ms),
  clearTimer = (id) => clearTimeout(id),
  lang = defaultLang,
  meetingId = '',
  onUpdate = () => {},
  flags: flagsSeed = {},
}) {
  let state = createMeetingState({ meetingId, lang: 'ja-JP' });
  let segments = []; // { seq, text, atMs }, seq order; atMs is the recording clock
  let latestSeq = 0;
  let latestT = 0;
  let sched = null;
  let starting = false;
  let epoch = 0; // bumped by every halt; replies from an older epoch are dropped
  let inflight = 0;
  let retryAfterMs = null; // Retry-After of the last 429, for the degradation hint only
  const flags = {
    gate: flagsSeed.gate === true,
    permission: flagsSeed.permission ?? PERMISSION_STATES.DENIED,
    hasSettings: flagsSeed.hasSettings === true,
    switchOn: flagsSeed.switchOn === true,
    sending: false,
    error: null,
  };

  function snapshot() {
    return { state, flags: { ...flags }, hint: ERROR_HINTS[flags.error] ?? null, retryAfterMs };
  }

  function emit() {
    onUpdate(snapshot());
  }

  /** Reads gate, settings and permission. Returns the settings (or null); no key is stored. */
  async function readGuard() {
    try {
      const [gate, settings, permission] = await Promise.all([
        readAiEnabledGate(storage),
        loadSettings(storage),
        permissions.hasOllamaPermission(),
      ]);
      flags.gate = gate;
      flags.hasSettings = settings !== null;
      flags.permission = permission;
      return settings;
    } catch {
      // No storage (e.g. file://) or a failed read: the safe defaults, shown as the lock reason.
      flags.gate = false;
      flags.hasSettings = false;
      flags.permission = PERMISSION_STATES.DENIED;
      return null;
    }
  }

  function halt() {
    epoch += 1;
    const old = sched;
    sched = null;
    old?.stop();
    inflight = 0;
    flags.sending = false;
  }

  function lockOut() {
    halt();
    flags.switchOn = false;
    flags.error = null;
    emit();
  }

  function currentLang() {
    const l = lang();
    return LANGS.includes(l) ? l : 'ja-JP';
  }

  function recentFor(kind) {
    const unsum = unsummarized(segments, state.rollingSummary.summarizedUpToSeq);
    if (kind === RHYTHM.OFF_TOPIC) {
      return formatSegments(
        recentWindow(segments, { nowMs: latestT, windowMs: LIMITS.offTopicWindowMs, maxTokens: LIMITS.offTopicTokens }),
      );
    }
    return formatSegments(
      recentWindow(unsum, { nowMs: latestT, windowMs: LIMITS.digestWindowMs, maxTokens: LIMITS.digestTokens }),
    );
  }

  function buildPrompt(kind, mode) {
    const lng = currentLang();
    const recentText = recentFor(kind);
    const rollingSummary = state.rollingSummary.text;
    if (kind === RHYTHM.OFF_TOPIC) return buildOffTopicPrompt({ lang: lng, state, recentText });
    if (kind === RHYTHM.DIGEST) return buildDigestPrompt({ lang: lng, state, rollingSummary, recentText });
    if (kind === RHYTHM.SWITCH_REVIEW) return buildSwitchReviewPrompt({ lang: lng, state, rollingSummary, recentText });
    return buildButtonPrompt({ lang: lng, state, mode, rollingSummary, recentText });
  }

  // Topic updates: known ids are updated (merged topics are ignored by ai-state); an unknown id
  // becomes a new topic only when `addWhen()` holds, checked per topic against the live state.
  function applyTopics(topics, addWhen) {
    for (const t of topics) {
      if (findTopic(state, t.id)) {
        const patch = { title: t.title, purpose: t.purpose, background: t.background, conditions: t.conditions };
        if ('conclusion' in t) patch.conclusion = t.conclusion;
        state = updateTopic(state, t.id, patch, now());
      } else if (addWhen()) {
        state = addTopic(state, t, now());
      }
    }
  }

  function applyResult(kind, value, { seq, mode, plan }) {
    const at = now();
    if (kind === RHYTHM.OFF_TOPIC) {
      state = setOffTopicAlert(
        state,
        { isOffTopic: value.offTopic, reason: value.reason, suggestedLine: value.suggestedLine },
        seq,
        at,
      );
      return;
    }
    if (kind === RHYTHM.BUTTON) {
      state = setProposal(state, { recommendedAction: value.content, mode }, at);
      return;
    }
    const keepMode = state.proposal.mode;
    if (kind === RHYTHM.DIGEST) {
      applyTopics(value.topics, () => state.activeTopicId === null);
      state = setProposal(state, { recommendedAction: value.proposal.recommendedAction, mode: keepMode }, at);
      if (typeof value.rollingSummary === 'string' && plan) {
        state = {
          ...state,
          rollingSummary: applySummaryFold(state.rollingSummary, plan.foldSegments, value.rollingSummary, latestT),
        };
      }
      return;
    }
    // Switch review: update and add topics, then apply merges (from → into).
    applyTopics(value.topics, () => true);
    for (const m of value.merges) state = mergeTopics(state, m.from, m.into, at);
    state = setProposal(state, { recommendedAction: value.proposal.recommendedAction, mode: keepMode }, at);
  }

  async function execute(kind, { seq, signal, mode } = {}) {
    const token = epoch;
    const settings = await readGuard();
    if (token !== epoch) return { ok: false };
    if (aiLockOf(flags).locked || settings === null) {
      lockOut();
      return { ok: false };
    }

    const model = kind === RHYTHM.OFF_TOPIC ? settings.model.fast : settings.model.main;
    const plan = kind === RHYTHM.DIGEST ? planSummaryFold(state.rollingSummary, segments, latestT) : null;
    const messages = buildPrompt(kind, mode);

    inflight += 1;
    flags.sending = true;
    emit();
    let reply;
    try {
      reply = await client.chat({ apiKey: settings.apiKey, model, messages, rhythm: kind, signal });
    } finally {
      if (token === epoch) {
        inflight -= 1;
        flags.sending = inflight > 0;
      }
    }
    if (token !== epoch) return { ok: false };

    if (!reply.ok) {
      if (reply.code === CLIENT_ERRORS.ABORTED) return { ok: false };
      // Fatal codes stop automatic calls; the switch stays on so the error label shows.
      const fatal = FATAL.has(reply.code);
      if (fatal) halt();
      flags.error = reply.code;
      retryAfterMs = reply.retryAfterMs ?? null;
      emit();
      return fatal ? { ok: false } : { ok: false, retryAfterMs: reply.retryAfterMs };
    }

    const parsed = parseModelOutput(reply.content, kind);
    if (!parsed.ok) {
      flags.error = ERROR_CODES.BAD_JSON;
      emit();
      return { ok: false };
    }

    applyResult(kind, parsed.value, { seq, mode, plan });
    flags.error = null;
    retryAfterMs = null;
    emit();
    return {
      ok: true,
      switchDetected: kind === RHYTHM.DIGEST && parsed.value.topicSwitch.detected === true,
    };
  }

  /** Turns the AI switch on. Locked (gate closed, no settings, no permission) it stays off and sends nothing. */
  async function start() {
    if (sched || starting) return;
    starting = true;
    const token = epoch;
    try {
      await readGuard();
      if (token !== epoch) return;
      if (aiLockOf(flags).locked) {
        flags.switchOn = false;
        emit();
        return;
      }
      flags.switchOn = true;
      flags.error = null;
      sched = createScheduler({ now, setTimer, clearTimer, execute });
      sched.noteFinalSeq(latestSeq);
      sched.start();
      emit();
    } finally {
      starting = false;
    }
  }

  function stop() {
    halt();
    flags.switchOn = false;
    flags.error = null;
    emit();
  }

  /**
   * Writes the pre-meeting form (purpose and background) into the state, in memory only.
   * Blank input is valid and leaves the context empty; the first digest fills it in.
   */
  function setPreMeetingContext(input) {
    state = applyPreMeetingContext(state, input);
    emit();
  }

  /** Feeds one finalized caption segment: `seq` in finalization order, `t` on the recording clock. */
  function onFinalSegment({ seq, text, t }) {
    if (!Number.isFinite(seq) || seq <= latestSeq) return;
    const atMs = Number.isFinite(t) ? t : latestT;
    latestSeq = seq;
    latestT = Math.max(latestT, atMs);
    segments = [...segments, { seq, text: String(text ?? ''), atMs }];
    // Drop text that is already in the rolling summary and older than the digest window.
    const cutoff = latestT - LIMITS.digestWindowMs;
    segments = segments.filter((s) => s.seq > state.rollingSummary.summarizedUpToSeq || s.atMs >= cutoff);
    sched?.noteFinalSeq(seq);
  }

  function onPause() {
    sched?.pause();
  }

  function onResume() {
    sched?.resume();
  }

  /** 深入／拓展／收斂. Resolves to the scheduler's reply; never throws. */
  async function onButton(mode) {
    if (!PROPOSAL_MODES.includes(mode)) return { ok: false, code: 'bad_mode' };
    if (!sched) return { ok: false, code: 'stopped' };
    return sched.pressButton(mode);
  }

  /** Re-reads gate, settings and permission and emits, e.g. on page load. */
  async function refresh() {
    await readGuard();
    if (aiLockOf(flags).locked && flags.switchOn) lockOut();
    else emit();
  }

  function gateOpen() {
    return flags.gate === true;
  }

  return { start, stop, refresh, setPreMeetingContext, onFinalSegment, onPause, onResume, onButton, snapshot, gateOpen };
}
