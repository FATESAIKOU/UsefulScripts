# Chrome 本機語音轉文字設計第五版：Chrome 擴充功能（#30）

方向改為跨平台 **Chrome 擴充功能（Manifest V3）**，目錄定為 `chrome-stt-extension/`，維持「開發人員模式 → 載入未封裝項目」直接載入，不設建置或安裝腳本。辨識**絕對離線**（`processLocally = true`），只支援日文（`ja-JP`，預設）與英文（`en-US`），不做中文與 OpenCC；介面全採純正自然日文，極簡設計（音源、語言、開始／一時停止／終了／ダウンロード，下方顯示 `[hh:mm:ss] 発言内容` 字幕框）。

## 1. MV3 架構與權限

- **UI 承載（建議獨立擴充分頁 `app.html`）**：Popup 失焦即關閉並中斷錄音／辨識，故不採用。建議點擊擴充圖示由 Service Worker 開啟或聚焦獨立分頁 `app.html`，直接承載 UI、音訊混音與 `SpeechRecognition`。相較 Side Panel＋Offscreen Document，獨立分頁可正常彈出麥克風與螢幕分享權限視窗，且不需額外維護 Offscreen（Offscreen 無法聚焦顯示權限提示，且 `SpeechRecognition` 於其中運作尚未驗證）。
- **Service Worker（`background.js`）**：負責監聽 `chrome.action.onClicked` 開啟／切換至 `app.html`，以及在分頁擷取時協助取得目標分頁資訊。
- **Permissions**：
  - `tabCapture`：透過 `chrome.tabCapture.getMediaStreamId()` 取得分頁音訊。
  - `desktopCapture`：透過 `chrome.desktopCapture.chooseDesktopMedia()` 取得螢幕／系統音訊（若改用 `getDisplayMedia` 則可省略，實測後擇一）。
  - `storage`：本機儲存語言與音源偏好。
  - **不申請 `host_permissions` 或網路權限**：不注入網頁、不攔截流量、不連任何外部伺服器或 CDN；本機語言包由 Chrome 內部機制管理，擴充本身零對外連線。

## 2. 各音源取得與跨平台差異

- **麥克風**：於可見頁面 `app.html` 呼叫 `navigator.mediaDevices.getUserMedia({ audio: true })`，首次由瀏覽器向使用者請求權限。
- **分頁（タブ音声）**：取得目標分頁 `tabId` 後，呼叫 `chrome.tabCapture.getMediaStreamId({ targetTabId })`，於 `app.html` 以 `getUserMedia({ audio: { mandatory: { chromeMediaSource: 'tab', chromeMediaSourceId } } })` 取得音軌；並將分頁音軌經 `AudioContext` 接回 `destination` 以免分頁靜音（麥克風與混音輸出**絕不**接回 `destination`，防止回授）。
- **整台電腦（PC全体の音声）**：以 `chrome.desktopCapture.chooseDesktopMedia(['screen', 'window', 'audio'], ...)` 或 `getDisplayMedia({ video: true, audio: true, systemAudio: 'include' })` 取得音軌。選擇「麥克風＋分頁／整台電腦」混音時，兩路各經 `GainNode` 匯入 `MediaStreamAudioDestinationNode` 輸出單一 live audio track。
- **Windows vs macOS 差異**：
  - Windows（Chrome 142+）原生支援桌面／系統音訊擷取［1、2］。
  - macOS 傳統上僅支援分頁音訊，不支援全系統音訊；雖近期 macOS 14.2+（CoreAudio Taps）搭配 Chrome 141+ 逐步支援 `systemAudio`［3］，但擴充功能在 macOS 實際表現與穩定度**仍須實測**。首版若偵測為 macOS 或系統音訊不可用，則**不顯示「PC全体の音声」選項**，並以日文提示改用麥克風或分頁音訊。

## 3. SpeechRecognition 與本機模型（待實測）

- 保守支援桌面 Chrome 142+。開始前依序檢查 `SpeechRecognition.available({ langs: [lang], processLocally: true })`，若為 `downloadable` 則由使用者觸發 `install()`；`unavailable` 或失敗即停止並以日文提示，**絕不回退雲端**［4］。
- 每次建立實例皆明確設定 `processLocally = true`、`continuous = true`、`interimResults = true`。
- **VM 實測項目**：`SpeechRecognition` 搭配 `processLocally = true` 與 `start(track)` 在 `chrome-extension://` 擴充頁面（及若未來改用 Offscreen Document）中能否正常載入本機語言包並辨識混音軌，官方文件未明載擴充環境細節，**須在 Windows VM 實測確認**。

## 4. 沿用 #39 既有模組

| 模組 | 沿用與調整 |
|---|---|
| `state.js` | 沿用狀態機，新增 `paused` 狀態及 `PAUSE`／`RESUME` 轉換 |
| `restart.js` | 完整沿用 generation 計數、致命錯誤分類與有限退避重啟 |
| `captions.js` | 沿用 `resultIndex`＋`sessionKey` 去重與暫定覆寫；為每段定稿附帶時間戳 |
| `capture.js` | 沿用 Web Audio 混音與 track 清理；擴充 `tabCapture`／`desktopCapture` 取得與分頁防靜音路由 |
| `recognition.js` | 沿用 `available`／`install`／`start(track)` 封裝，移除非 `ja-JP`/`en-US` 邏輯 |

## 5. 暫停／停止語意與逐字稿格式

- **暫停（一時停止）**：停止目前 `SpeechRecognition` 實例（等待尾段定稿或短逾時），保留已定稿文字與麥克風／分頁串流，暫停送入或靜音音軌；**暫停期間不計入時間軸**，恢復（再開）時累加暫停毫秒數作為偏移量。
- **停止（終了）**：結束辨識、收尾最後定稿、釋放所有 `MediaStreamTrack` 與 `AudioContext`，並允許下載逐字稿。
- **時間戳與匯出**：以錄音開始為 `00:00:00`，計算 `elapsedMs = (now - startedAt) - totalPausedMs`，於定稿時格式化為 `[hh:mm:ss] 発言内容`。匯出僅提供純文字 `.txt`（UTF-8，一行一段），透過 Blob 下載或 `showSaveFilePicker()` 儲存。

## 6. 驗證方式與拆單建議

- **CI（`node --test`）**：驗證純函式——狀態機（含暫停／恢復）、重啟退避、字幕去重與 `[hh:mm:ss]` 時間軸計算、`.txt` 逐字稿格式化。
- **真機實測**：於既有 Windows VM（`winvm-chromestt`）以 Chrome 載入未封裝 `chrome-stt-extension/`，實測 `processLocally = true`、`start(track)`、三音源與混音、暫停／恢復時間軸及日文 UI；Mac 環境由本人自行實測。
- **拆單調整**：
  - 原 `#40` 改寫為：**MV3 擴充骨架、極簡日文 UI 與時間戳逐字稿匯出**（含 `manifest.json`、獨立擴充分頁、暫停／恢復狀態與 `[hh:mm:ss]` `.txt` 匯出）。
  - 原 `#41` 改寫為：**多音源整合（tabCapture / desktopCapture / 混音）、Mac 降級與 VM 實測驗證**（含 `chrome-stt/` 移除及 `README.md` 完稿）。
- **`chrome-stt/` 處理**：建議於實作完成並搬移共用純函式後**刪除 `chrome-stt/`**，避免 repo 並存兩套功能重疊的程式（Git 歷史已保留 `#38`／`#39`）。

## 7. 已定案（PM 裁定，2026-12-05）

1. **UI 承載**：採獨立擴充分頁（`app.html`）。點工具列圖示就開啟或切到這個分頁；不用 Side Panel 或 Offscreen。
2. **Mac 的「PC全体の音声」**：首版不寫死依 OS 隱藏。啟動時以功能偵測為準：取得的串流沒有音軌就隱藏該選項並以日文說明，可用就顯示。等本人在 Mac 實測後再調整。

待決：無。

## 參考出處

1. `chrome.desktopCapture`：https://developer.chrome.com/docs/extensions/reference/api/desktopCapture
2. `chrome.tabCapture`：https://developer.chrome.com/docs/extensions/reference/api/tabCapture
3. `getDisplayMedia` 與 `systemAudio`：https://developer.mozilla.org/en-US/docs/Web/API/MediaDevices/getDisplayMedia
4. Web Speech 本機辨識：https://developer.mozilla.org/en-US/docs/Web/API/Web_Speech_API/Using_the_Web_Speech_API
