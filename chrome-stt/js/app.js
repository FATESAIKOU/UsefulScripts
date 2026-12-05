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
import { createCaptionState, applyRecognitionResults } from './captions.js';
import { acquireCapture } from './capture.js';
import {
  checkLanguageAvailability,
  installLanguagePack,
  startRecognition,
} from './recognition.js';

const STOP_TIMEOUT_MS = 3000;

const els = {
  mode: document.getElementById('mode-select'),
  lang: document.getElementById('lang-select'),
  startBtn: document.getElementById('start-btn'),
  stopBtn: document.getElementById('stop-btn'),
  installBtn: document.getElementById('install-btn'),
  clearBtn: document.getElementById('clear-btn'),
  statusText: document.getElementById('status-text'),
  langStatusText: document.getElementById('lang-status-text'),
  errorBox: document.getElementById('error-box'),
  finalsList: document.getElementById('finals-list'),
  interimText: document.getElementById('interim-text'),
};

let appState = createInitialState();
let restartTracker = createRestartTracker();
let captionState = createCaptionState();
let activeCapture = null;
let activeRecognition = null;
let restartTimerId = null;
let stopResolve = null;
let langAvailability = 'unknown';

const STATUS_LABELS = {
  [STATES.IDLE]: '待命',
  [STATES.REQUESTING]: '等待授權／取得音訊中…',
  [STATES.RUNNING]: '收音中',
  [STATES.RESTARTING]: '重啟中（間隙可能漏字）',
  [STATES.STOPPING]: '停止中（等待最後定稿）…',
  [STATES.ERROR]: '錯誤',
};

const LANG_STATUS_LABELS = {
  available: '已就緒（本機離線可用）',
  downloadable: '可下載（需點擊安裝語言包）',
  downloading: '下載中…',
  unavailable: '不支援或無法使用（禁止開始）',
  unsupported: '此瀏覽器不支援本機語音辨識 API',
  unknown: '檢查中…',
};

function render() {
  const { status, errorCode, errorMessage } = appState;
  els.statusText.textContent = STATUS_LABELS[status] ?? status;
  els.statusText.dataset.state = status;

  els.langStatusText.textContent = LANG_STATUS_LABELS[langAvailability] ?? langAvailability;

  const isBusy =
    status === STATES.REQUESTING ||
    status === STATES.RUNNING ||
    status === STATES.RESTARTING ||
    status === STATES.STOPPING;

  const canStart = !isBusy && langAvailability === 'available';
  els.startBtn.disabled = !canStart;
  els.stopBtn.disabled =
    status !== STATES.REQUESTING &&
    status !== STATES.RUNNING &&
    status !== STATES.RESTARTING;

  els.mode.disabled = isBusy;
  els.lang.disabled = isBusy;

  els.installBtn.hidden = langAvailability !== 'downloadable';
  els.installBtn.disabled = isBusy || langAvailability !== 'downloadable';

  if (status === STATES.ERROR) {
    els.errorBox.hidden = false;
    els.errorBox.textContent = `錯誤代碼：${errorCode || 'unknown'}${errorMessage ? ` — ${errorMessage}` : ''}`;
  } else {
    els.errorBox.hidden = true;
    els.errorBox.textContent = '';
  }
}

function renderCaptions() {
  els.finalsList.innerHTML = '';
  for (const line of captionState.finals) {
    const p = document.createElement('p');
    p.className = 'final-line';
    p.textContent = line;
    els.finalsList.appendChild(p);
  }
  els.interimText.textContent = captionState.interim;
}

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

function launchRecognition() {
  if (!activeCapture || !activeCapture.isTrackLive()) {
    appState = transition(appState, {
      type: 'FAIL',
      errorCode: 'track-ended',
      errorMessage: '音訊軌已結束，無法啟動辨識',
    });
    releaseResources();
    render();
    return;
  }

  restartTracker = nextGeneration(restartTracker);
  const gen = restartTracker.generation;

  try {
    activeRecognition = startRecognition({
      lang: els.lang.value,
      track: activeCapture.track,
      generation: gen,
      onResult: handleRecognitionResult,
      onError: handleRecognitionError,
      onEnd: handleRecognitionEnd,
    });
  } catch (err) {
    appState = transition(appState, {
      type: 'FAIL',
      errorCode: err.code || 'start-failed',
      errorMessage: err.message || '啟動辨識失敗',
    });
    releaseResources();
    render();
  }
}

function handleRecognitionResult(gen, results, resultIndex) {
  if (!isCurrentGeneration(restartTracker, gen)) return;
  restartTracker = recordRecognitionSuccess(restartTracker);
  captionState = applyRecognitionResults(captionState, results, resultIndex, gen);
  renderCaptions();
}

function handleRecognitionError(gen, errorCode, errorMessage) {
  if (!isCurrentGeneration(restartTracker, gen)) return;
  restartTracker = recordError(restartTracker, errorCode);

  if (isFatalError(errorCode)) {
    if (appState.status === STATES.STOPPING) {
      if (stopResolve) {
        stopResolve();
        stopResolve = null;
      }
      return;
    }
    appState = transition(appState, {
      type: 'FAIL',
      errorCode,
      errorMessage: errorMessage || '發生致命錯誤，已停止辨識',
    });
    releaseResources();
    render();
  }
}

function handleRecognitionEnd(gen) {
  if (!isCurrentGeneration(restartTracker, gen)) {
    return;
  }

  if (appState.status === STATES.STOPPING) {
    if (stopResolve) {
      stopResolve();
      stopResolve = null;
    }
    return;
  }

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
      if (appState.status !== STATES.RESTARTING || !appState.userWantsRecording) {
        return;
      }
      appState = transition(appState, { type: 'RECOGNITION_RESTARTED' });
      render();
      launchRecognition();
    }, decision.delayMs);
    return;
  }

  if (appState.userWantsRecording) {
    appState = transition(appState, {
      type: 'FAIL',
      errorCode: decision.reason,
      errorMessage: '辨識已停止且無法繼續重啟',
    });
    releaseResources();
    render();
  }
}

async function handleStart() {
  if (appState.status !== STATES.IDLE && appState.status !== STATES.ERROR) {
    return;
  }

  const nextState = transition(appState, { type: 'REQUEST_START' });
  if (nextState === appState) {
    return;
  }
  appState = nextState;
  restartTracker = {
    ...createRestartTracker(),
    generation: restartTracker.generation,
  };
  els.startBtn.disabled = true;
  render();

  await refreshLanguageStatus();
  if (appState.status === STATES.STOPPING) {
    appState = transition(appState, { type: 'STOPPED' });
    render();
    return;
  }
  if (langAvailability !== 'available') {
    appState = transition(appState, {
      type: 'FAIL',
      errorCode: 'language-not-supported',
      errorMessage: '語言包尚未就緒或不可用，禁止開始',
    });
    render();
    return;
  }

  try {
    const capture = await acquireCapture({
      mode: els.mode.value,
      isCancelled: () => shouldDisposeLateStream(appState),
      onTrackEnded: (reason) => {
        if (appState.status === STATES.STOPPING) {
          if (stopResolve) {
            stopResolve();
            stopResolve = null;
          }
          return;
        }
        if (appState.status === STATES.IDLE) {
          return;
        }
        appState = transition(appState, {
          type: 'FAIL',
          errorCode: 'track-ended',
          errorMessage: reason,
        });
        if (activeRecognition) {
          try {
            activeRecognition.stop();
          } catch {
            // Ignore
          }
        }
        releaseResources();
        render();
      },
    });

    if (!capture) {
      // User clicked Stop while permission prompt was open
      if (appState.status === STATES.STOPPING) {
        appState = transition(appState, { type: 'STOPPED' });
      }
      render();
      return;
    }

    activeCapture = capture;
    appState = transition(appState, { type: 'STREAM_READY' });
    render();
    launchRecognition();
  } catch (err) {
    if (appState.status === STATES.STOPPING) {
      appState = transition(appState, { type: 'STOPPED' });
    } else {
      appState = transition(appState, {
        type: 'FAIL',
        errorCode: err.code || err.name || 'capture-failed',
        errorMessage: err.message || '無法取得音訊來源',
      });
    }
    releaseResources();
    render();
  }
}

async function handleStop() {
  if (
    appState.status !== STATES.REQUESTING &&
    appState.status !== STATES.RUNNING &&
    appState.status !== STATES.RESTARTING
  ) {
    return;
  }

  const wasRequesting = appState.status === STATES.REQUESTING;
  const wasRestarting = appState.status === STATES.RESTARTING;
  appState = transition(appState, { type: 'REQUEST_STOP' });
  clearRestartTimer();
  render();

  if (wasRequesting) {
    // Wait for pending permission prompt to settle; acquireCapture will dispose late tracks
    return;
  }

  if (!wasRestarting && activeRecognition) {
    await new Promise((resolve) => {
      stopResolve = resolve;
      const timer = setTimeout(() => {
        if (stopResolve) {
          stopResolve = null;
          resolve();
        }
      }, STOP_TIMEOUT_MS);

      const originalResolve = stopResolve;
      stopResolve = () => {
        clearTimeout(timer);
        originalResolve();
      };

      try {
        activeRecognition.stop();
      } catch {
        clearTimeout(timer);
        stopResolve = null;
        resolve();
      }
    });
  }

  releaseResources();
  appState = transition(appState, { type: 'STOPPED' });
  render();
}

async function handleInstallLanguage() {
  langAvailability = 'downloading';
  render();
  try {
    await installLanguagePack(els.lang.value);
  } finally {
    await refreshLanguageStatus();
  }
}

els.startBtn.addEventListener('click', handleStart);
els.stopBtn.addEventListener('click', handleStop);
els.installBtn.addEventListener('click', handleInstallLanguage);
els.lang.addEventListener('change', refreshLanguageStatus);
els.clearBtn.addEventListener('click', () => {
  captionState = createCaptionState();
  renderCaptions();
});

refreshLanguageStatus();
renderCaptions();
render();
