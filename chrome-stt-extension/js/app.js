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
import { formatDownloadText, downloadFileName } from './transcript.js';
import { formatClock, isNearBottom, rmsLevel, meterFill, smoothLevel, formatErrorDetail } from './ui.js';
import { acquireCapture } from './capture.js';
import { checkLanguageAvailability, installLanguagePack, startRecognition } from './recognition.js';
import { createAiController } from './ai-controller.js';
import { createAiClient } from './ai-client.js';
import { createAiPermissions } from './ai-permissions.js';
import { renderAiPane, openSettingsPage } from './ai-view.js';
import { normalizePreMeeting, truncationNote } from './pre-meeting.js';
import { degradeMessageOf } from './degrade.js';
import { parseDemoQuery, applyDemoTheme, renderDemoPage } from './demo.js';

const SETTLE_TIMEOUT_MS = 3000;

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
  statusBadge: $('status-badge'),
  timer: $('timer'),
  meter: $('meter'),
  sourceNote: $('source-note'),
  langStatusText: $('lang-status-text'),
  noticeBox: $('notice-box'),
  noticeText: $('notice-text'),
  noticeClose: $('notice-close'),
  errorBox: $('error-box'),
  errorText: $('error-text'),
  errorDetail: $('error-detail'),
  errorClose: $('error-close'),
  transcript: $('transcript'),
  transcriptEmpty: $('transcript-empty'),
  jumpBtn: $('jump-btn'),
};

// AI pane (d3a: state indicator only; nothing is sent from here).
const aiEls = {
  toggle: $('ai-switch'),
  status: $('ai-status-text'),
  settingsBtn: $('ai-settings-btn'),
  lockNote: $('ai-lock-note'),
  topicNo: $('ai-topic-no'),
  topicTitle: $('ai-topic-title'),
  modeButtons: { deep: $('ai-mode-deep'), expand: $('ai-mode-expand'), converge: $('ai-mode-converge') },
  proposal: $('ai-proposal'),
  topicList: $('ai-topic-list'),
  purpose: $('ai-purpose'),
  background: $('ai-background'),
  conditions: $('ai-conditions'),
  driftSlot: $('drift-slot'),
  driftStrip: $('drift-strip'),
  driftReason: $('drift-reason'),
  driftSay: $('drift-say'),
  noDriftStrip: $('no-drift-strip'),
  pre: { purpose: $('pre-purpose'), background: $('pre-background'), note: $('pre-note') },
  degrade: { box: $('ai-degrade'), text: $('ai-degrade-text'), action: $('ai-degrade-action') },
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
let notice = '';
let errorDismissed = false;
let errorDetail = '';

const BADGE_STATES = {
  [STATES.IDLE]: 'idle',
  [STATES.REQUESTING]: 'preparing',
  [STATES.RUNNING]: 'recording',
  [STATES.PAUSED]: 'paused',
  [STATES.RESTARTING]: 'recording',
  [STATES.STOPPING]: 'preparing',
  [STATES.ERROR]: 'error',
};

const SHARE_NOTE =
  '共有ダイアログでタブ・ウィンドウ・画面のいずれかを選び、「音声を共有」をオンにしてください（映像は使いません）。タブを選ぶと、どの環境でも音声を共有できます。';

const SOURCE_NOTES = {
  mic: 'マイクの音声を取り込みます。',
  system: SHARE_NOTE,
  'mic+system': `マイクも取り込みます。${SHARE_NOTE}`,
};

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
  NotFoundError: '音声の入力デバイスが見つかりませんでした。',
  'not-supported': 'このブラウザーでは音声認識を利用できません。',
  'max-failures-exceeded': '音声認識が繰り返し停止したため、中断しました。',
};

const NO_SHARED_AUDIO_NOTICE =
  '共有ダイアログで「音声を共有」をオンにしてください。タブを選ぶとどの環境でも音声を共有できます。';

const describeError = (code) => ERROR_MESSAGES[code] ?? `エラーが発生しました（${code}）。`;

function render() {
  const { status, errorCode } = appState;
  const downloadingModel = langAvailability === 'downloading' && !isRecordingState(status);
  els.statusText.textContent = downloadingModel
    ? '準備中（モデルをダウンロード中）'
    : (STATUS_LABELS[status] ?? status);
  els.statusBadge.dataset.state = downloadingModel ? 'preparing' : (BADGE_STATES[status] ?? 'idle');
  els.startBtn.classList.toggle(
    'is-active',
    status === STATES.RUNNING || status === STATES.RESTARTING || status === STATES.STOPPING
  );
  els.startBtn.classList.toggle('is-paused', status === STATES.PAUSED);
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
  aiEls.pre.purpose.disabled = !isIdle;
  aiEls.pre.background.disabled = !isIdle;
  els.installBtn.hidden = langAvailability !== 'downloadable';
  els.installBtn.disabled = !isIdle;

  els.noticeBox.hidden = !notice;
  els.noticeText.textContent = notice;
  const showError = status === STATES.ERROR && !errorDismissed;
  els.errorBox.hidden = !showError;
  els.errorText.textContent = showError ? describeError(errorCode) : '';
  els.errorDetail.textContent = showError ? errorDetail : '';
  els.sourceNote.textContent = SOURCE_NOTES[els.mode.value] ?? '';
  updateTimer();

}

function isRecordingState(status) {
  return status !== STATES.IDLE && status !== STATES.ERROR;
}

// Finalized caption segments go to the AI controller once each, numbered in finalization order.
const aiReported = new Set();
let aiSeq = 0;
function feedAiFinals() {
  for (const entry of captionState.entries) {
    if (!entry.isFinal || aiReported.has(entry.key)) continue;
    aiReported.add(entry.key);
    ai.onFinalSegment({ seq: ++aiSeq, text: entry.text, t: entry.startMs });
  }
}

function renderTranscript() {
  feedAiFinals();
  const list = els.transcript;
  const follow = isNearBottom(list);
  const { entries } = captionState;
  while (list.children.length > entries.length) list.lastElementChild.remove();
  entries.forEach((entry, i) => {
    let row = list.children[i];
    if (!row) {
      row = document.createElement('li');
      const time = document.createElement('span');
      time.className = 'time';
      time.textContent = formatClock(entry.startMs);
      const text = document.createElement('span');
      text.className = 'text';
      row.append(time, text);
      list.append(row);
    }
    row.classList.toggle('pending', !entry.isFinal);
    const textEl = row.lastElementChild;
    if (textEl.textContent !== entry.text) textEl.textContent = entry.text;
  });
  els.transcriptEmpty.hidden = entries.length > 0;
  els.downloadBtn.disabled = entries.length === 0;
  if (follow) list.scrollTop = list.scrollHeight;
  updateJumpButton();
}

function updateJumpButton() {
  els.jumpBtn.hidden = isNearBottom(els.transcript);
}

function updateTimer() {
  const text = formatClock(nowActive());
  if (els.timer.textContent !== text) els.timer.textContent = text;
}

// ---- level meter (local canvas only) ----------------------------------------

const METER_BARS = 48;
const meterHistory = new Array(METER_BARS).fill(0);
let meterLevel = 0;
let meterFrame = null;
let meterLastPush = 0;

function cssVar(name) {
  return getComputedStyle(document.documentElement).getPropertyValue(name).trim();
}

function drawMeter() {
  const canvas = els.meter;
  const ctx = canvas.getContext('2d');
  const { width, height } = canvas;
  ctx.clearRect(0, 0, width, height);
  const gap = 3;
  const barW = (width - gap * (METER_BARS - 1)) / METER_BARS;
  const live = appState.status === STATES.RUNNING || appState.status === STATES.RESTARTING;
  ctx.fillStyle = live ? cssVar('--meter') : cssVar('--meter-idle');
  meterHistory.forEach((v, i) => {
    const h = Math.max(3, v * height);
    ctx.beginPath();
    ctx.roundRect(i * (barW + gap), (height - h) / 2, barW, h, barW / 2);
    ctx.fill();
  });
}

function meterTick(now) {
  meterFrame = null;
  const analyser = activeCapture?.analyser;
  const live = appState.status === STATES.RUNNING || appState.status === STATES.RESTARTING;
  if (analyser && live) {
    const bytes = new Uint8Array(analyser.fftSize);
    analyser.getByteTimeDomainData(bytes);
    meterLevel = smoothLevel(meterLevel, meterFill(rmsLevel(bytes)));
  } else {
    meterLevel = 0;
  }
  if (now - meterLastPush >= 50) {
    meterLastPush = now;
    meterHistory.push(meterLevel);
    meterHistory.shift();
  }
  drawMeter();
  const moving = meterHistory.some((v) => v > 0);
  if (live || moving) meterFrame = requestAnimationFrame(meterTick);
}

function ensureMeterRunning() {
  if (meterFrame === null) meterFrame = requestAnimationFrame(meterTick);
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

function fail(code, detail = '') {
  errorDetail = detail;
  appState = transition(appState, { type: 'FAIL', errorCode: code });
  clock = pauseClock(clock, Date.now());
  captionState = finalizePending(captionState);
  errorDismissed = false;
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
    fail(err.code || 'start-failed', formatErrorDetail(err));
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
  fail(errorCode, errorCode);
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

// ---- user actions ----------------------------------------------------------

async function handleStart() {
  if (appState.status !== STATES.IDLE && appState.status !== STATES.ERROR) return;
  appState = transition(appState, { type: 'REQUEST_START' });
  restartTracker = { ...createRestartTracker(), generation: restartTracker.generation };
  captionState = createCaptionState();
  clock = createClock();
  notice = '';
  errorDismissed = false;
  applyPreMeetingForm();
  renderTranscript();
  render();
  ensureMeterRunning();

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
    ensureMeterRunning();
    launchRecognition();
  } catch (err) {
    if (appState.status === STATES.STOPPING) {
      appState = transition(appState, { type: 'STOPPED' });
      releaseResources();
      render();
      return;
    }
    if (err.code === 'user-cancelled' || err.code === 'no-shared-audio') {
      // The user closed the picker, or shared without audio: not an
      // error, just tell them and go back to idle.
      releaseResources();
      appState = createInitialState();
      notice = err.code === 'no-shared-audio' ? NO_SHARED_AUDIO_NOTICE : 'キャンセルしました。';
      render();
      return;
    }
    fail(err.code || err.name || 'audio-capture', formatErrorDetail(err));
  }
}

async function handlePauseResume() {
  if (transitioning) return;

  if (appState.status === STATES.PAUSED) {
    clock = resumeClock(clock, Date.now());
    activeCapture?.setEnabled(true);
    appState = transition(appState, { type: 'RESUME' });
    ai.onResume();
    render();
    ensureMeterRunning();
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
  ai.onPause();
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

// ---- AI pane ---------------------------------------------------------------

// Created by initLive() on the live page only; the demo page never creates it.
let ai = null;

function paintAi({ state, flags, retryAfterMs }) {
  const vm = renderAiPane(state, { els: aiEls, flags });
  // A lock state already shows its reason in the lock note above, so the strip is for errors only.
  const degrade = vm.lock.locked ? null : degradeMessageOf(flags.error, { ...flags, retryAfterMs });
  aiEls.degrade.box.hidden = degrade === null;
  aiEls.degrade.text.textContent = degrade?.text ?? '';
  aiEls.degrade.action.hidden = !degrade?.action;
}

// Pre-meeting form: values stay in memory and are written to the AI state only when a meeting or
// the AI switch starts. Over-long input is cut to the limit and the cut is reported under the form.
function readPreMeetingForm() {
  return normalizePreMeeting({ purpose: aiEls.pre.purpose.value, background: aiEls.pre.background.value });
}

function applyPreMeetingForm() {
  ai.setPreMeetingContext(readPreMeetingForm());
}

function onPreMeetingInput() {
  const form = readPreMeetingForm();
  if (form.truncated.purpose) aiEls.pre.purpose.value = form.purpose;
  if (form.truncated.background) aiEls.pre.background.value = form.background;
  const note = truncationNote(form.truncated);
  aiEls.pre.note.textContent = note;
  aiEls.pre.note.hidden = note === '';
}

// ---- init ------------------------------------------------------------------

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
  // No storage (e.g. file://): the preference is simply not kept.
  globalThis.chrome?.storage?.local?.set({ lang: els.lang.value, mode: els.mode.value })?.catch(() => {});
}

// The live page: wires the recording and AI controls, then reads the stored preferences.
async function initLive() {
  // Read-only adapter: the gate, settings and key are only read here, never written.
  // Without chrome.storage every read is undefined, which the controller treats as the safe default.
  const aiStorage = { getItem: async (key) => (await globalThis.chrome?.storage?.local?.get(key))?.[key] };
  ai = createAiController({
    client: createAiClient({ gate: () => ai.gateOpen() }),
    storage: aiStorage,
    permissions: createAiPermissions(),
    lang: () => els.lang.value,
    onUpdate: paintAi,
  });

  els.startBtn.addEventListener('click', handleStart);
  els.pauseBtn.addEventListener('click', handlePauseResume);
  els.stopBtn.addEventListener('click', handleStop);
  els.downloadBtn.addEventListener('click', handleDownload);
  els.installBtn.addEventListener('click', handleInstall);
  els.noticeClose.addEventListener('click', () => {
    notice = '';
    render();
  });
  els.errorClose.addEventListener('click', () => {
    errorDismissed = true;
    render();
  });
  els.transcript.addEventListener('scroll', updateJumpButton);
  els.jumpBtn.addEventListener('click', () => {
    els.transcript.scrollTo({ top: els.transcript.scrollHeight, behavior: 'smooth' });
  });
  setInterval(updateTimer, 250);
  els.lang.addEventListener('change', () => {
    savePrefs();
    refreshLanguageStatus();
  });
  els.mode.addEventListener('change', () => {
    savePrefs();
    render();
  });

  aiEls.pre.purpose.addEventListener('input', onPreMeetingInput);
  aiEls.pre.background.addEventListener('input', onPreMeetingInput);
  aiEls.toggle.addEventListener('click', () => {
    if (ai.snapshot().flags.switchOn) {
      ai.stop();
    } else {
      applyPreMeetingForm();
      ai.start();
    }
  });
  for (const [mode, button] of Object.entries(aiEls.modeButtons)) {
    button.addEventListener('click', () => ai.onButton(mode));
  }
  aiEls.settingsBtn.addEventListener('click', () => openSettingsPage());
  aiEls.degrade.action.addEventListener('click', () => openSettingsPage());

  await loadPrefs();
  renderTranscript();
  drawMeter();
  refreshLanguageStatus();
  ai.refresh();
}

// `?theme=` applies on every page. `?demo=` renders the fictional state only (no controller, no
// storage, no recording, no requests); without it the live page starts as before.
const demoQuery = parseDemoQuery(globalThis.location?.search ?? '');
applyDemoTheme(document, demoQuery.theme);
if (demoQuery.demo) {
  renderDemoPage(demoQuery.demo, { doc: document, els: aiEls });
} else {
  initLive();
}
