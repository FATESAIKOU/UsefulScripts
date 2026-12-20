/**
 * Direct client for AI meeting support (DESIGN-meeting §1, §8, §9; plan A). One
 * non-streaming POST to the Ollama Cloud chat endpoint per call. Pure apart from
 * the injected fetch, timers and AbortController: it never reads storage, never
 * keeps or logs the key, and never passes upstream bodies or headers back, only
 * fixed error codes.
 *
 * `chat()` resolves to `{ ok: true, content }` or `{ ok: false, code, retryAfterMs? }`,
 * the reply shape `ai-scheduler.js` reads from `execute`. Parsing `content` is left
 * to `parseModelOutput` (ai-prompt.js).
 *
 * - Gate: while `gate` is not `true` nothing is sent (`gate_closed`).
 * - Model: only exact ids from an explicit allowlist pass (`model_not_allowed`
 *   otherwise). No case folding, trimming, or prefix/substring matching.
 */

import { RHYTHM } from './ai-prompt.js';

export const AI_ENDPOINT = 'https://ollama.com/api/chat';

export const DEFAULT_ALLOWED_MODELS = Object.freeze(['deepseek-v4.1-flash', 'deepseek-v4-pro']);

export const DEFAULT_TIMEOUTS = Object.freeze({ [RHYTHM.OFF_TOPIC]: 5_000, default: 15_000 });

export const CLIENT_ERRORS = Object.freeze({
  GATE_CLOSED: 'gate_closed',
  MODEL_NOT_ALLOWED: 'model_not_allowed',
  BAD_REQUEST: 'bad_request',
  AUTH: 'auth',
  RATE_LIMITED: 'rate_limited',
  SERVER: 'server',
  OFFLINE_OR_CORS: 'offline_or_cors',
  TIMEOUT: 'timeout',
  ABORTED: 'aborted',
  BAD_JSON: 'bad_json',
});

function validateAllowlist(allowedModels) {
  if (!Array.isArray(allowedModels) || allowedModels.length === 0) {
    throw new TypeError('allowedModels must be a non-empty array of explicit model ids');
  }
  for (const id of allowedModels) {
    if (typeof id !== 'string' || id === '' || id !== id.trim()) {
      throw new TypeError('each allowed model id must be a non-empty string without surrounding spaces');
    }
  }
  return new Set(allowedModels);
}

// Retry-After is either delta-seconds or an HTTP date; anything else is ignored.
export function parseRetryAfterMs(value, nowMs) {
  if (typeof value !== 'string') return undefined;
  const v = value.trim();
  if (/^\d+$/.test(v)) return Number(v) * 1000;
  const at = Date.parse(v);
  if (Number.isNaN(at)) return undefined;
  return Math.max(0, at - nowMs);
}

export function createAiClient({
  gate = false,
  allowedModels = DEFAULT_ALLOWED_MODELS,
  fetchImpl = globalThis.fetch,
  createController = () => new AbortController(),
  setTimer = (fn, ms) => setTimeout(fn, ms),
  clearTimer = (id) => clearTimeout(id),
  timeouts = DEFAULT_TIMEOUTS,
  now = () => Date.now(),
} = {}) {
  const allowed = validateAllowlist(allowedModels);
  const gateOpen = () => (typeof gate === 'function' ? gate() : gate) === true;

  function fail(code, retryAfterMs) {
    return retryAfterMs === undefined ? { ok: false, code } : { ok: false, code, retryAfterMs };
  }

  /**
   * @param {{ apiKey: string, model: string, messages: object[], rhythm?: string, signal?: AbortSignal }} args
   */
  async function chat({ apiKey, model, messages, rhythm, signal } = {}) {
    if (!gateOpen()) return fail(CLIENT_ERRORS.GATE_CLOSED);
    if (typeof model !== 'string' || !allowed.has(model)) return fail(CLIENT_ERRORS.MODEL_NOT_ALLOWED);
    if (typeof apiKey !== 'string' || apiKey.trim() === '') return fail(CLIENT_ERRORS.AUTH);
    if (!Array.isArray(messages)) return fail(CLIENT_ERRORS.BAD_REQUEST);
    if (signal?.aborted) return fail(CLIENT_ERRORS.ABORTED);

    const controller = createController();
    let timedOut = false;
    let callerAborted = false;
    const onCallerAbort = () => {
      callerAborted = true;
      controller.abort();
    };
    const timer = setTimer(() => {
      timedOut = true;
      controller.abort();
    }, timeouts[rhythm] ?? timeouts.default);
    signal?.addEventListener('abort', onCallerAbort);

    const abortCode = () => (timedOut ? CLIENT_ERRORS.TIMEOUT : callerAborted ? CLIENT_ERRORS.ABORTED : undefined);

    try {
      let res;
      try {
        res = await fetchImpl(AI_ENDPOINT, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${apiKey}` },
          body: JSON.stringify({ model, messages, stream: false }),
          credentials: 'omit',
          signal: controller.signal,
        });
      } catch {
        return fail(abortCode() ?? CLIENT_ERRORS.OFFLINE_OR_CORS);
      }

      const status = res?.status;
      if (status === 401 || status === 403) return fail(CLIENT_ERRORS.AUTH);
      if (status === 429) {
        return fail(CLIENT_ERRORS.RATE_LIMITED, parseRetryAfterMs(res.headers?.get?.('Retry-After'), now()));
      }
      if (status >= 500 && status <= 599) return fail(CLIENT_ERRORS.SERVER);
      if (!(status >= 200 && status <= 299)) return fail(CLIENT_ERRORS.BAD_REQUEST);

      let body;
      try {
        body = await res.json();
      } catch {
        return fail(abortCode() ?? CLIENT_ERRORS.BAD_JSON);
      }
      const content = body?.message?.content;
      if (typeof content !== 'string') return fail(CLIENT_ERRORS.BAD_JSON);
      return { ok: true, content };
    } finally {
      clearTimer(timer);
      signal?.removeEventListener('abort', onCallerAbort);
    }
  }

  return { chat };
}
