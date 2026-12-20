/**
 * Settings page controller (DESIGN-meeting §2.1, §2.2). Reads a local JSON file the
 * user picks, validates it with ai-settings.js, and stores it in chrome.storage.local.
 * It shows only the masked key (length and last four characters), never logs, and
 * never calls the network. The gate flag is read-only here.
 */

import {
  IMPORT_ERRORS,
  parseImportText,
  saveSettings,
  loadSettings,
  clearSettings,
  maskKey,
  describeMask,
} from './ai-settings.js';
import { createAiPermissions, PERMISSION_STATES } from './ai-permissions.js';

const IMPORT_ERROR_TEXT = Object.freeze({
  [IMPORT_ERRORS.NOT_JSON]: 'JSON として読めません。',
  [IMPORT_ERRORS.NOT_OBJECT]: 'JSON のトップレベルがオブジェクトではありません。',
  [IMPORT_ERRORS.UNKNOWN_FIELD]: '知らないフィールドが含まれています。',
  [IMPORT_ERRORS.MISSING_FIELD]: '必要なフィールドがありません。',
  [IMPORT_ERRORS.BAD_PROVIDER]: 'provider は "ollama-cloud" にしてください。',
  [IMPORT_ERRORS.BAD_KEY]: 'apiKey が空、または前後に空白があります。',
  [IMPORT_ERRORS.KEY_LENGTH]: 'apiKey の長さが許容範囲外です。',
  [IMPORT_ERRORS.BAD_MODEL]: 'model の形式が正しくありません。',
  [IMPORT_ERRORS.MODEL_NOT_ALLOWED]: 'model が許可リストにありません。',
});

const statusText = document.getElementById('status-text');
const fileInput = document.getElementById('file-input');
const importDone = document.getElementById('import-done');
const confirmCheck = document.getElementById('confirm-check');
const importError = document.getElementById('import-error');
const clearBtn = document.getElementById('clear-btn');
const permStatus = document.getElementById('perm-status');
const permBtn = document.getElementById('perm-btn');
const permError = document.getElementById('perm-error');

const PERMISSION_TEXT = Object.freeze({
  [PERMISSION_STATES.GRANTED]: '許可済み',
  [PERMISSION_STATES.DENIED]: '未許可。AI は無効です。',
  [PERMISSION_STATES.REVOKED]: '取り消されました。未許可。AI は無効です。',
  [PERMISSION_STATES.UNAVAILABLE]: '権限を確認できません。AI は無効です。',
});

// chrome.storage.local wrapped in the item-style adapter ai-settings.js expects.
const area = globalThis.chrome?.storage?.local;
const storage = area
  ? {
      async getItem(key) {
        return (await area.get(key))[key];
      },
      async setItem(key, value) {
        await area.set({ [key]: value });
      },
      async removeItem(key) {
        await area.remove(key);
      },
    }
  : null;

function showError(text) {
  importError.textContent = text;
  importError.hidden = false;
}

function clearError() {
  importError.textContent = '';
  importError.hidden = true;
}

function showPermError(text) {
  permError.textContent = text;
  permError.hidden = false;
}

function clearPermError() {
  permError.textContent = '';
  permError.hidden = true;
}

const perms = createAiPermissions();

function renderPermission(state) {
  permStatus.textContent = PERMISSION_TEXT[state] ?? PERMISSION_TEXT[PERMISSION_STATES.UNAVAILABLE];
}

async function refreshStatus() {
  if (!storage) {
    statusText.textContent = '保存先が使えません（拡張機能の画面として開いてください）。';
    fileInput.disabled = true;
    clearBtn.disabled = true;
    return;
  }
  const settings = await loadSettings(storage);
  statusText.textContent = settings ? describeMask(maskKey(settings.apiKey)) : '未設定';
}

fileInput.addEventListener('change', async () => {
  const file = fileInput.files?.[0];
  if (!file || !storage) return;
  clearError();
  importDone.hidden = true;
  confirmCheck.checked = false;

  let text;
  try {
    text = await file.text();
  } catch {
    fileInput.value = '';
    showError('ファイルを読み込めませんでした。別のファイルを選んでください。');
    return;
  }
  const parsed = parseImportText(text);
  const result = parsed.ok ? await saveSettings(storage, parsed.value) : parsed;
  fileInput.value = '';

  if (!result.ok) {
    showError(IMPORT_ERROR_TEXT[result.code] ?? '読み込みに失敗しました。');
    return;
  }
  importDone.hidden = false;
  await refreshStatus();
});

confirmCheck.addEventListener('change', () => {
  if (confirmCheck.checked) importDone.hidden = true;
});

clearBtn.addEventListener('click', async () => {
  if (!storage) return;
  if (!window.confirm('API キーと設定を消去します。よろしいですか？')) return;
  await clearSettings(storage);
  importDone.hidden = true;
  clearError();
  await refreshStatus();
});

// Permission button: the request runs only from this click, never on page load.
permBtn.addEventListener('click', async () => {
  clearPermError();
  const state = await perms.requestOllamaPermission();
  renderPermission(state);
  if (state === PERMISSION_STATES.UNAVAILABLE) showPermError('権限の確認に失敗しました。Chrome を再読み込みしてからお試しください。');
});

perms.onOllamaPermissionRemoved((state) => renderPermission(state));

refreshStatus();
perms.hasOllamaPermission().then(renderPermission);
