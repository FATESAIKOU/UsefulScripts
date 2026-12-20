/**
 * The only place that touches chrome.permissions (DESIGN-meeting §1.1, §10 d2b-2). The
 * host permission for the AI endpoint is optional: it is checked here, and requested only
 * when `requestOllamaPermission` is called from a user gesture (the options page button).
 * Nothing in this module requests a permission at load time.
 *
 * The API object is injected (`createAiPermissions(api)`), so tests pass a fake. The
 * default reads `globalThis.chrome.permissions` at call time. Every call returns one of the
 * fixed codes in `PERMISSION_STATES` and never throws.
 */

import { AI_ENDPOINT } from './ai-client.js';

// Host pattern of the AI endpoint (scheme and host), derived from ai-client.js's AI_ENDPOINT.
export const OLLAMA_ORIGIN = `${new URL(AI_ENDPOINT).origin}/*`;

export const PERMISSION_STATES = Object.freeze({
  GRANTED: 'granted',
  DENIED: 'denied',
  REVOKED: 'revoked',
  UNAVAILABLE: 'unavailable',
});

const request = Object.freeze({ origins: [OLLAMA_ORIGIN] });

/**
 * Permission adapter. `api` has the shape of chrome.permissions:
 * `{ contains(req), request(req), onRemoved: { addListener(fn) } }`.
 */
export function createAiPermissions(api = globalThis.chrome?.permissions ?? null) {
  async function hasOllamaPermission() {
    try {
      return (await api.contains(request)) ? PERMISSION_STATES.GRANTED : PERMISSION_STATES.DENIED;
    } catch {
      return PERMISSION_STATES.UNAVAILABLE;
    }
  }

  // Must be called synchronously from a click handler: permissions.request needs a user gesture.
  async function requestOllamaPermission() {
    try {
      return (await api.request(request)) ? PERMISSION_STATES.GRANTED : PERMISSION_STATES.DENIED;
    } catch {
      return PERMISSION_STATES.UNAVAILABLE;
    }
  }

  // Calls `listener(REVOKED)` when the ollama.com origin is removed. Returns whether it was registered.
  function onOllamaPermissionRemoved(listener) {
    try {
      api.onRemoved.addListener((removed) => {
        if (removed?.origins?.includes(OLLAMA_ORIGIN)) listener(PERMISSION_STATES.REVOKED);
      });
      return true;
    } catch {
      return false;
    }
  }

  return { hasOllamaPermission, requestOllamaPermission, onOllamaPermissionRemoved };
}
