/**
 * Degradation hints for the AI pane (DESIGN-meeting §8; d3c).
 *
 * `degradeMessageOf(code, flags)` turns an AI error code (or a lock state from `flags`) into
 * `{ text, action }`, or `null` when there is nothing to show. `action` is `null` or
 * `{ kind, label }`; the only kind is `open-settings`, which the page wires to the options page.
 *
 * Every text is a fixed Japanese string. Nothing from the key, the request, or the upstream
 * reply is ever included; a Retry-After value is shown only as a whole number of seconds.
 * This module imports no recording or caption code, so AI failures cannot reach recording,
 * captions, or the .txt export.
 */

import { aiLockOf, LOCK_REASON } from './ai-view.js';
import { CLIENT_ERRORS } from './ai-client.js';
import { ERROR_CODES } from './ai-prompt.js';

export const DEGRADE_ACTIONS = Object.freeze({
  OPEN_SETTINGS: Object.freeze({ kind: 'open-settings', label: '設定を開く' }),
});

const CONTINUE_NOTE = '録音と字幕は続いています。';

// Retry-After as whole seconds, only when the server gave a usable positive value.
function waitHint(retryAfterMs) {
  if (!Number.isFinite(retryAfterMs) || retryAfterMs <= 0) return '';
  return `（目安：約 ${Math.ceil(retryAfterMs / 1000)} 秒）`;
}

const MESSAGES = Object.freeze({
  [CLIENT_ERRORS.GATE_CLOSED]: () => ({ text: LOCK_REASON.GATE, action: null }),
  [CLIENT_ERRORS.MODEL_NOT_ALLOWED]: () => ({
    text: 'モデルが許可リストにありません。設定ページでモデルを確認してください。',
    action: DEGRADE_ACTIONS.OPEN_SETTINGS,
  }),
  [CLIENT_ERRORS.BAD_REQUEST]: () => ({
    text: `送信内容がサーバーに拒否されました。${CONTINUE_NOTE}`,
    action: null,
  }),
  [CLIENT_ERRORS.AUTH]: () => ({
    text: '認証エラー（401/403）：キーか接続の許可を確認してください。',
    action: DEGRADE_ACTIONS.OPEN_SETTINGS,
  }),
  [CLIENT_ERRORS.RATE_LIMITED]: (flags) => ({
    text: `レート制限中です。しばらく待って再試行してください${waitHint(flags.retryAfterMs)}。${CONTINUE_NOTE}`,
    action: null,
  }),
  [CLIENT_ERRORS.SERVER]: () => ({
    text: `サーバーの一時エラーです。しばらく待って再試行してください。${CONTINUE_NOTE}`,
    action: null,
  }),
  [CLIENT_ERRORS.OFFLINE_OR_CORS]: () => ({
    text: `オフラインか接続できません（CORS の可能性もあります）。接続を確認してください。${CONTINUE_NOTE}`,
    action: null,
  }),
  [CLIENT_ERRORS.TIMEOUT]: () => ({
    text: `応答がタイムアウトしました。しばらく待って再試行してください。${CONTINUE_NOTE}`,
    action: null,
  }),
  [ERROR_CODES.BAD_JSON]: () => ({
    text: `AI の応答を読み取れませんでした（この回の結果は破棄）。${CONTINUE_NOTE}`,
    action: null,
  }),
});

/**
 * Lock states first (they stop AI calls), then the error code. `flags` may carry `gate`,
 * `permission`, `hasSettings` and `retryAfterMs`. `aborted` is never shown: it is our own stop.
 */
export function degradeMessageOf(code, flags = {}) {
  const lock = aiLockOf(flags);
  if (lock.locked) {
    return lock.reason === LOCK_REASON.GATE
      ? { text: LOCK_REASON.GATE, action: null }
      : { text: lock.reason, action: DEGRADE_ACTIONS.OPEN_SETTINGS };
  }
  if (code === CLIENT_ERRORS.ABORTED) return null;
  const message = MESSAGES[code];
  if (message) return message(flags);
  if (code === null || code === undefined || code === '') return null;
  return { text: `AI 支援でエラーが発生しました。${CONTINUE_NOTE}`, action: null };
}
