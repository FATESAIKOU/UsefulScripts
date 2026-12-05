/**
 * Web Speech API wrapper enforcing local-only recognition (`processLocally = true`).
 * Never falls back to cloud recognition.
 */

export const SUPPORTED_LANGS = Object.freeze(['ja-JP', 'en-US']);

export function getSpeechRecognitionCtor() {
  return globalThis.SpeechRecognition || globalThis.webkitSpeechRecognition || null;
}

function assertSupportedLang(lang) {
  if (!SUPPORTED_LANGS.includes(lang)) {
    throw Object.assign(new Error(`unsupported language: ${lang}`), {
      code: 'language-not-supported',
    });
  }
}

/**
 * @returns {Promise<'available' | 'downloadable' | 'downloading' | 'unavailable' | 'unsupported'>}
 */
export async function checkLanguageAvailability(lang) {
  if (!SUPPORTED_LANGS.includes(lang)) return 'unavailable';
  const Ctor = getSpeechRecognitionCtor();
  if (!Ctor || typeof Ctor.available !== 'function') return 'unsupported';
  try {
    return await Ctor.available({ langs: [lang], processLocally: true });
  } catch {
    return 'unavailable';
  }
}

/** Must be called from a user gesture. Chrome downloads the local model. */
export async function installLanguagePack(lang) {
  assertSupportedLang(lang);
  const Ctor = getSpeechRecognitionCtor();
  if (!Ctor || typeof Ctor.install !== 'function') return false;
  return Boolean(await Ctor.install({ langs: [lang], processLocally: true }));
}

export function startRecognition({ lang, track, generation, onResult, onError, onEnd }) {
  assertSupportedLang(lang);
  const Ctor = getSpeechRecognitionCtor();
  if (!Ctor) {
    throw Object.assign(new Error('SpeechRecognition is not supported'), { code: 'not-supported' });
  }

  const recognition = new Ctor();
  recognition.lang = lang;
  recognition.continuous = true;
  recognition.interimResults = true;
  recognition.processLocally = true;

  recognition.onresult = (event) => onResult(generation, event.results, event.resultIndex ?? 0);
  recognition.onerror = (event) =>
    onError(generation, event.error || 'unknown', event.message || '');
  recognition.onend = () => onEnd(generation);

  recognition.start(track);
  return recognition;
}
