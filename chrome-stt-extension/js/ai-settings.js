/**
 * Settings import, storage and gate flag for AI meeting support (DESIGN-meeting §2.1,
 * §2.2, appendix A-3 d2b-1). Pure functions plus an injected async storage adapter
 * `{ getItem(key), setItem(key, value), removeItem(key) }` (the shape options.js builds
 * over the extension's local storage). This module touches no browser API, never logs, and
 * reports failures only as the fixed codes in `IMPORT_ERRORS`; no error or result
 * carries a value from the imported file except the settings the caller stores.
 *
 * - Model: the same allowlist as ai-client.js (`DEFAULT_ALLOWED_MODELS`), exact match.
 * - Unknown top-level or model fields are rejected (`unknown_field`), not ignored.
 * - The gate `aiEnabledGate` defaults to `false`; only `readAiEnabledGate` reads it,
 *   and the one writer is named for the PR that flips it. The settings UI must not use it.
 */

import { DEFAULT_ALLOWED_MODELS } from './ai-client.js';

export const SETTINGS_KEY = 'aiSettings';
export const GATE_KEY = 'aiEnabledGate';
export const PROVIDER = 'ollama-cloud';
export const KEY_LENGTH = Object.freeze({ min: 16, max: 256 });

export const IMPORT_ERRORS = Object.freeze({
  NOT_JSON: 'not_json',
  NOT_OBJECT: 'not_object',
  UNKNOWN_FIELD: 'unknown_field',
  MISSING_FIELD: 'missing_field',
  BAD_PROVIDER: 'bad_provider',
  BAD_KEY: 'bad_key',
  KEY_LENGTH: 'key_length',
  BAD_MODEL: 'bad_model',
  MODEL_NOT_ALLOWED: 'model_not_allowed',
});

const TOP_FIELDS = Object.freeze(['provider', 'apiKey', 'model']);
const MODEL_FIELDS = Object.freeze(['fast', 'main']);
const ALLOWED = new Set(DEFAULT_ALLOWED_MODELS);

const isPlainObject = (v) => typeof v === 'object' && v !== null && !Array.isArray(v);
const fail = (code) => ({ ok: false, code });

/** Parse the text of an imported file. Returns `{ ok, value }` or `{ ok: false, code }`. */
export function parseImportText(text) {
  try {
    return { ok: true, value: JSON.parse(String(text)) };
  } catch {
    return fail(IMPORT_ERRORS.NOT_JSON);
  }
}

/**
 * Validate an imported settings object. On success `settings` is a fresh object with
 * exactly the known fields, so nothing extra from the file is stored.
 */
export function validateImport(obj) {
  if (!isPlainObject(obj)) return fail(IMPORT_ERRORS.NOT_OBJECT);
  if (Object.keys(obj).some((k) => !TOP_FIELDS.includes(k))) return fail(IMPORT_ERRORS.UNKNOWN_FIELD);
  if (!TOP_FIELDS.every((f) => Object.hasOwn(obj, f))) return fail(IMPORT_ERRORS.MISSING_FIELD);

  if (obj.provider !== PROVIDER) return fail(IMPORT_ERRORS.BAD_PROVIDER);

  const { apiKey, model } = obj;
  if (typeof apiKey !== 'string' || apiKey.trim() === '' || apiKey !== apiKey.trim()) {
    return fail(IMPORT_ERRORS.BAD_KEY);
  }
  if (apiKey.length < KEY_LENGTH.min || apiKey.length > KEY_LENGTH.max) return fail(IMPORT_ERRORS.KEY_LENGTH);

  if (!isPlainObject(model)) return fail(IMPORT_ERRORS.BAD_MODEL);
  if (Object.keys(model).some((k) => !MODEL_FIELDS.includes(k))) return fail(IMPORT_ERRORS.UNKNOWN_FIELD);
  if (!MODEL_FIELDS.every((f) => Object.hasOwn(model, f))) return fail(IMPORT_ERRORS.MISSING_FIELD);
  if (!MODEL_FIELDS.every((f) => typeof model[f] === 'string' && ALLOWED.has(model[f]))) {
    return fail(IMPORT_ERRORS.MODEL_NOT_ALLOWED);
  }

  return { ok: true, settings: { provider: PROVIDER, apiKey, model: { fast: model.fast, main: model.main } } };
}

/** Length and last four characters only; never the full key. */
export function maskKey(key) {
  if (typeof key !== 'string') return { length: 0, last4: '' };
  return { length: key.length, last4: key.slice(-4) };
}

/** Display text for a mask, e.g. `設定済み（長さ: 64 / 末尾: ****abcd）`. */
export function describeMask({ length, last4 }) {
  return `設定済み（長さ: ${length} / 末尾: ****${last4}）`;
}

/** Validate, store, and return only the mask (the key is not handed back). */
export async function saveSettings(storage, settings) {
  const r = validateImport(settings);
  if (!r.ok) return r;
  await storage.setItem(SETTINGS_KEY, r.settings);
  return { ok: true, mask: maskKey(r.settings.apiKey) };
}

/** Stored settings, or `null` when absent or no longer valid. */
export async function loadSettings(storage) {
  const raw = await storage.getItem(SETTINGS_KEY);
  if (raw === undefined || raw === null) return null;
  const r = validateImport(raw);
  return r.ok ? r.settings : null;
}

/** One-click clear: removes the key together with the other settings. */
export async function clearSettings(storage) {
  await storage.removeItem(SETTINGS_KEY);
}

/** Gate flag; anything but a stored `true` (including absent) is closed. */
export async function readAiEnabledGate(storage) {
  return (await storage.getItem(GATE_KEY)) === true;
}

/**
 * The only writer for the gate. For the PR that flips it after the DESIGN-meeting §3
 * audio check. The settings UI must not reference this name.
 */
export async function setAiEnabledGateForFlipPR(storage, value) {
  if (typeof value !== 'boolean') throw new TypeError('gate value must be a boolean');
  await storage.setItem(GATE_KEY, value);
}
