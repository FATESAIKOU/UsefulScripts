import { STATES, createInitialState, transition, shouldDisposeLateStream } from './state.js';
import {
  createRestartTracker,
  nextGeneration,
  isCurrentGeneration,
  isFatalError,
  recordError,
  recordRecognitionSuccess,
  evaluateRestart,
} from './restart.js';
import { createClock, startClock, pauseClock, resumeClock, activeMs } from './clock.js';
import { createCaptionState, applyRecognitionResults, finalizePending } from './captions.js';
import { formatTranscript, formatDownloadText, downloadFileName } from './transcript.js';
import { acquireCapture, modeUses } from './capture.js';
import { checkLanguageAvailability, installLanguagePack, startRecognition } from './recognition.js';

const SETTLE_TIMEOUT_MS = 3000;
const SYSTEM_FAILURES_BEFORE_HIDE = 2;

const $ = (id) => document.getElementById(id);
const els = {
  mode: $('mode-select'),
  lang: $('lang-select'),
  startBtn: $('start-btn'),
  pauseBtn: $('pause-btn'),
  stopBtn: $('stop-btn'),
  downloadBtn: $('download-btn'),
  installBtn: $('install-btn'),
  statusText: $('status-text'),
  langStatusText: $('lang-status-text'),
  targetText: $('target-text'),
  noticeBox: $('notice-box'),
  errorBox: $('error-box'),
  transcript: $('transcript'),
};

let appState = createInitialState();
let restartTracker = createRestartTracker();
let captionState = createCaptionState();
let clock = createClock();
let activeCapture = null;
let activeRecognition = null;
let restartTimerId = null;
let settleResolve = null; // set while waiting for the recognizer to end (pause/stop)
let transitioning = false; // pause/resume in progress
let langAvailability = 'unknown';
let target = null;
let systemFailures = 0;
let systemHidden = false;
let notice = '';

const STATUS_LABELS = {
  [STATES.IDLE]: '待機中',
  [STATES.REQUESTING]: '準備中…',
  [STATES.RUNNING]: '録音中',
  [STATES.PAUSED]: '一時停止中',
  [STATES.RESTARTING]: '認識を再開しています…',
  [STATES.STOPPING]: '停止しています…',
  [STATES.ERROR]: 'エラー',
};

const LANG_STATUS_LABELS = {
  available: 'ローカル音声認識を利用できます。',
  downloadable:
    '初回のみ、Chrome がローカル認識モデルをダウンロードします（インターネット接続が必要です）。',
  downloading: 'ローカル認識モデルをダウンロードしています…',
  unavailable: 'この言語はローカル音声認識を利用できません。',
  unsupported: 'このブラウザーではローカル音声認識を利用できません。',
  unknown: '確認しています…',
};

const ERROR_MESSAGES = {
  'not-allowed': '音声の使用が許可されていません。ブラウザーの設定を確認してください。',
  'service-not-allowed': '音声認識を利用できません。ブラウザーの設定を確認してください。',
  'language-not-supported': 'この言語のローカル音声認識を利用できません。',
  'audio-capture': '音声を取得できませんでした。入力デバイスを確認してください。',
  'track-ended': '音声の取得が終了しました。共有の停止やデバイスの切断が原因の可能性があります。',
  'no-target-tab':
    '対象のタブがありません。文字起こししたいタブを開いて、拡張機能のアイコンをクリックしてください。',
  'tab-capture-failed': 'タブの音声を取得できませんでした。もう一度アイコンをクリックしてからお試しください。',
  'no-audio-track': '音声を取得できませんでした。',
  'not-supported': 'このブラウザーでは音声認識を利用できません。',
  'max-failures-exceeded': '音声認識が繰り返し停止したため、中断しました。',
};

const describeError = (code) => ERROR_MESSAGES[code] ?? `エラーが発生しました（${code}）。`;

function render() {
  const { status, errorCode } = appState;
  els.statusText.textContent = STATUS_LABELS[status] ?? status;
  els.langStatusText.textContent = LANG_STATUS_LABELS[langAvailability] ?? '';

  const isIdle = status === STATES.IDLE || status === STATES.ERROR;
  els.startBtn.disabled = !(isIdle && langAvailability === 'available');
  els.stopBtn.disabled = !(
    status === STATES.REQUESTING ||
    status === STATES.RUNNING ||
    status === STATES.PAUSED ||
    status === STATES.RESTARTING
  );
  els.pauseBtn.textContent = status === STATES.PAUSED ? '再開' : '一時停止';
  els.pauseBtn.disabled =
    transitioning ||
    !(status === STATES.RUNNING || status === STATES.RESTARTING || status === STATES.PAUSED);
  els.downloadBtn.disabled = captionState.entries.length === 0;
  els.mode.disabled = !isIdle;
  els.lang.disabled = !isIdle;
  els.installBtn.hidden = langAvailability !== 'downloadable';
  els.installBtn.disabled = !isIdle;

  for (const opt of els.mode.querySelectorAll('option[data-system]')) {
    opt.hidden = systemHidden;
    opt.disabled = systemHidden;
  }

  els.noticeBox.hidden = !notice;
  els.noticeBox.textContent = notice;
  els.errorBox.hidden = status !== STATES.ERROR;
  els.errorBox.textContent = status === STATES.ERROR ? describeError(errorCode) : '';

  const needsTab = modeUses(els.mode.value).tab;
  els.targetText.hidden = !needsTab;
  els.targetText.textContent = target
    ? `対象のタブ：${target.title || '（直前に開いていたタブ）'}`
    : '文字起こししたいタブを開いて、拡張機能のアイコンをクリックしてください。';
}

function renderTranscript() {
  const nearBottom =
    els.transcript.scrollHeight - els.transcript.scrollTop - els.transcript.clientHeight < 40;
  els.transcript.value = formatTranscript(captionState.entries);
  if (nearBottom) els.transcript.scrollTop = els.transcript.scrollHeight;
  els.downloadBtn.disabled = captionState.entries.length === 0;
}

const nowActive = () => activeMs(clock, Date.now());

async function refreshLanguageStatus() {
  langAvailability = 'unknown';
  render();
  langAvailability = await checkLanguageAvailability(els.lang.value);
  render();
}

function clearRestartTimer() {
  if (restartTimerId !== null) {
    clearTimeout(restartTimerId);
    restartTimerId = null;
  }
}

function releaseResources() {
  clearRestartTimer();
  if (activeCapture) {
    activeCapture.cleanup();
    activeCapture = null;
  }
  if (activeRecognition) {
    try {
      activeRecognition.abort?.();
    } catch {
      // Ignore
    }
    activeRecognition = null;
  }
}

function settle() {
  if (settleResolve) {
    const resolve = settleResolve;
    settleResolve = null;
    resolve();
  }
}

/** Ask the recognizer to stop and wait (bounded) for its final results. */
function stopRecognitionAndWait() {
  if (!activeRecognition) return Promise.resolve();
  return new Promise((resolve) => {
    const timer = setTimeout(settle, SETTLE_TIMEOUT_MS);
    settleResolve = () => {
      clearTimeout(timer);
      resolve();
    };
    try {
      activeRecognition.stop();
    } catch {
      settle();
    }
  });
}

function fail(code) {
  appState = transition(appState, { type: 'FAIL', errorCode: code });
  clock = pauseClock(clock, Date.now());
  captionState = finalizePending(captionState);
  releaseResources();
  renderTranscript();
  render();
}

function launchRecognition() {
  if (!activeCapture || !activeCapture.isTrackLive()) {
    fail('track-ended');
    return;
  }
  restartTracker = nextGeneration(restartTracker);
  try {
    activeRecognition = startRecognition({
      lang: els.lang.value,
      track: activeCapture.track,
      generation: restartTracker.generation,
      onResult: handleRecognitionResult,
      onError: handleRecognitionError,
      onEnd: handleRecognitionEnd,
    });
  } catch (err) {
    fail(err.code || 'start-failed');
  }
}

function handleRecognitionResult(gen, results, resultIndex) {
  if (!isCurrentGeneration(restartTracker, gen)) return;
  restartTracker = recordRecognitionSuccess(restartTracker);
  captionState = applyRecognitionResults(captionState, results, resultIndex, gen, nowActive());
  renderTranscript();
}

function handleRecognitionError(gen, errorCode) {
  if (!isCurrentGeneration(restartTracker, gen)) return;
  restartTracker = recordError(restartTracker, errorCode);
  if (!isFatalError(errorCode)) return;
  if (settleResolve) {
    settle();
    return;
  }
  fail(errorCode);
}

function handleRecognitionEnd(gen) {
  if (!isCurrentGeneration(restartTracker, gen)) return;
  captionState = finalizePending(captionState);
  renderTranscript();

  // Pause/stop in progress: just report that the recognizer has ended.
  if (settleResolve) {
    settle();
    return;
  }
  if (appState.status === STATES.PAUSED || appState.status === STATES.STOPPING) return;

  const decision = evaluateRestart(restartTracker, {
    generation: gen,
    userWantsRecording: appState.userWantsRecording,
    trackLive: Boolean(activeCapture && activeCapture.isTrackLive()),
  });
  restartTracker = decision.tracker;

  if (decision.shouldRestart) {
    appState = transition(appState, { type: 'RECOGNITION_END_RETRY' });
    render();
    clearRestartTimer();
    restartTimerId = setTimeout(() => {
      restartTimerId = null;
      if (appState.status !== STATES.RESTARTING || !appState.userWantsRecording) return;
      appState = transition(appState, { type: 'RECOGNITION_RESTARTED' });
      render();
      launchRecognition();
    }, decision.delayMs);
    return;
  }
  if (appState.userWantsRecording) fail(decision.reason);
}

// ---- audio sources ---------------------------------------------------------

async function getTabStreamId() {
  const res = await chrome.runtime.sendMessage({ type: 'get-tab-stream-id' });
  if (!res || res.error) {
    throw Object.assign(new Error(res?.error ?? 'no response'), {
      code: res?.error === 'no-target-tab' ? 'no-target-tab' : 'tab-capture-failed',
    });
  }
  return res.streamId;
}

function getDesktopStreamId() {
  return new Promise((resolve, reject) => {
    chrome.desktopCapture.chooseDesktopMedia(['screen', 'window', 'audio'], (streamId, options) => {
      if (!streamId) return resolve(null);
      if (options && options.canRequestAudioTrack === false) {
        return reject(Object.assign(new Error('audio not shared'), { code: 'no-audio-track' }));
      }
      resolve(streamId);
    });
  });
}

function handleSystemAudioFailure() {
  systemFailures += 1;
  if (systemFailures >= SYSTEM_FAILURES_BEFORE_HIDE) {
    systemHidden = true;
    if (modeUses(els.mode.value).system) els.mode.value = 'mic';
    notice =
      'この環境では「PC全体の音声」を取得できないため、選択肢を非表示にしました。マイクまたはタブの音声をお使いください。';
  } else {
    notice =
      'PC全体の音声を取得できませんでした。共有ダイアログで「音声を共有」にチェックを入れて、もう一度お試しください。';
  }
}

// ---- user actions ----------------------------------------------------------

async function handleStart() {
  if (appState.status !== STATES.IDLE && appState.status !== STATES.ERROR) return;
  appState = transition(appState, { type: 'REQUEST_START' });
  restartTracker = { ...createRestartTracker(), generation: restartTracker.generation };
  captionState = createCaptionState();
  clock = createClock();
  notice = '';
  renderTranscript();
  render();

  await refreshLanguageStatus();
  if (appState.status === STATES.STOPPING) {
    appState = transition(appState, { type: 'STOPPED' });
    render();
    return;
  }
  if (langAvailability !== 'available') {
    fail('language-not-supported');
    return;
  }

  try {
    const capture = await acquireCapture({
      mode: els.mode.value,
      isCancelled: () => shouldDisposeLateStream(appState),
      getTabStreamId,
      getDesktopStreamId,
      onTrackEnded: () => {
        if (settleResolve) return settle();
        if (appState.status === STATES.IDLE || appState.status === STATES.STOPPING) return;
        fail('track-ended');
      },
    });

    if (!capture) {
      if (appState.status === STATES.STOPPING) {
        appState = transition(appState, { type: 'STOPPED' });
      }
      render();
      return;
    }

    activeCapture = capture;
    appState = transition(appState, { type: 'STREAM_READY' });
    clock = startClock(clock, Date.now());
    render();
    launchRecognition();
  } catch (err) {
    if (appState.status === STATES.STOPPING) {
      appState = transition(appState, { type: 'STOPPED' });
      releaseResources();
      render();
      return;
    }
    if (err.code === 'user-cancelled') {
      // The user closed the picker: not an error, just go back to idle.
      releaseResources();
      appState = createInitialState();
      render();
      return;
    }
    if (err.code === 'no-audio-track' && modeUses(els.mode.value).system) {
      handleSystemAudioFailure();
    }
    fail(err.code || err.name || 'audio-capture');
  }
}

async function handlePauseResume() {
  if (transitioning) return;

  if (appState.status === STATES.PAUSED) {
    clock = resumeClock(clock, Date.now());
    activeCapture?.setEnabled(true);
    appState = transition(appState, { type: 'RESUME' });
    render();
    launchRecognition();
    return;
  }

  if (appState.status !== STATES.RUNNING && appState.status !== STATES.RESTARTING) return;
  transitioning = true;
  render();
  const wasRestarting = appState.status === STATES.RESTARTING;
  clearRestartTimer();
  if (!wasRestarting) await stopRecognitionAndWait();
  transitioning = false;
  // The user may have stopped (or an error occurred) while waiting.
  if (appState.status !== STATES.RUNNING && appState.status !== STATES.RESTARTING) {
    render();
    return;
  }
  captionState = finalizePending(captionState);
  clock = pauseClock(clock, Date.now());
  activeCapture?.setEnabled(false);
  activeRecognition = null;
  appState = transition(appState, { type: 'PAUSE' });
  renderTranscript();
  render();
}

async function handleStop() {
  const { status } = appState;
  if (
    status !== STATES.REQUESTING &&
    status !== STATES.RUNNING &&
    status !== STATES.PAUSED &&
    status !== STATES.RESTARTING
  ) {
    return;
  }
  appState = transition(appState, { type: 'REQUEST_STOP' });
  clearRestartTimer();
  render();

  if (status === STATES.REQUESTING) return; // handleStart disposes late streams and finishes.

  if (status === STATES.RUNNING) {
    if (settleResolve) settle(); // abort an in-flight pause wait
    await stopRecognitionAndWait();
  }
  clock = pauseClock(clock, Date.now());
  captionState = finalizePending(captionState);
  releaseResources();
  appState = transition(appState, { type: 'STOPPED' });
  renderTranscript();
  render();
}

async function handleInstall() {
  langAvailability = 'downloading';
  render();
  try {
    await installLanguagePack(els.lang.value);
  } catch {
    // Reported through the refreshed availability status.
  } finally {
    await refreshLanguageStatus();
  }
}

function handleDownload() {
  const text = formatDownloadText(captionState.entries);
  if (!text) return;
  const blob = new Blob([text], { type: 'text/plain;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = downloadFileName();
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

// ---- init ------------------------------------------------------------------

async function refreshTarget() {
  try {
    const res = await chrome.runtime.sendMessage({ type: 'get-target' });
    target = res?.target ?? null;
  } catch {
    target = null;
  }
  render();
}

async function loadPrefs() {
  try {
    const prefs = await chrome.storage.local.get(['lang', 'mode']);
    if (['ja-JP', 'en-US'].includes(prefs.lang)) els.lang.value = prefs.lang;
    if ([...els.mode.options].some((o) => o.value === prefs.mode)) els.mode.value = prefs.mode;
  } catch {
    // Preferences are optional.
  }
}

function savePrefs() {
  chrome.storage.local.set({ lang: els.lang.value, mode: els.mode.value }).catch(() => {});
}

els.startBtn.addEventListener('click', handleStart);
els.pauseBtn.addEventListener('click', handlePauseResume);
els.stopBtn.addEventListener('click', handleStop);
els.downloadBtn.addEventListener('click', handleDownload);
els.installBtn.addEventListener('click', handleInstall);
els.lang.addEventListener('change', () => {
  savePrefs();
  refreshLanguageStatus();
});
els.mode.addEventListener('change', () => {
  savePrefs();
  render();
});
chrome.storage.onChanged.addListener(refreshTarget);
document.addEventListener('visibilitychange', () => {
  if (!document.hidden) refreshTarget();
});

await loadPrefs();
await refreshTarget();
renderTranscript();
refreshLanguageStatus();
