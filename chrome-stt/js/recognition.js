/**
 * Web Speech API wrapper enforcing local-only recognition (`processLocally = true`).
 */

export function getSpeechRecognitionCtor() {
  return window.SpeechRecognition || window.webkitSpeechRecognition || null;
}

/**
 * Check local language pack availability via SpeechRecognition.available().
 * @param {string} lang
 * @returns {Promise<'available' | 'downloadable' | 'downloading' | 'unavailable' | 'unsupported'>}
 */
export async function checkLanguageAvailability(lang) {
  const Ctor = getSpeechRecognitionCtor();
  if (!Ctor || typeof Ctor.available !== 'function') {
    return 'unsupported';
  }
  try {
    const status = await Ctor.available({ langs: [lang], processLocally: true });
    return status;
  } catch {
    return 'unavailable';
  }
}

/**
 * Trigger language pack installation (must be called from a user gesture).
 * @param {string} lang
 * @returns {Promise<boolean>}
 */
export async function installLanguagePack(lang) {
  const Ctor = getSpeechRecognitionCtor();
  if (!Ctor || typeof Ctor.install !== 'function') {
    return false;
  }
  return Boolean(await Ctor.install({ langs: [lang], processLocally: true }));
}

/**
 * Start a local SpeechRecognition session on a specific MediaStreamTrack.
 */
export function startRecognition({ lang, track, generation, onResult, onError, onEnd }) {
  const Ctor = getSpeechRecognitionCtor();
  if (!Ctor) {
    throw Object.assign(new Error('此瀏覽器不支援 SpeechRecognition'), {
      code: 'not-supported',
    });
  }

  const recognition = new Ctor();
  recognition.lang = lang;
  recognition.continuous = true;
  recognition.interimResults = true;
  recognition.processLocally = true;

  recognition.onresult = (event) => {
    onResult(generation, event.results, event.resultIndex ?? 0);
  };

  recognition.onerror = (event) => {
    onError(generation, event.error || 'unknown', event.message || '');
  };

  recognition.onend = () => {
    onEnd(generation);
  };

  recognition.start(track);
  return recognition;
}
