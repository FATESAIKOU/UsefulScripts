# Chrome 本機語音轉文字設計第五版：Chrome 擴充功能（#30）

方向改為跨平台 **Chrome 擴充功能（Manifest V3）**，目錄定為 `chrome-stt-extension/`，維持「開發人員模式 → 載入未封裝項目」直接載入，不設建置或安裝腳本。辨識只用**本機模型**（`processLocally = true`），只支援日文（`ja-JP`，預設）與英文（`en-US`），不做中文與 OpenCC；介面全採純正自然日文，極簡設計（音源、語言、開始／一時停止（再開）／終了／ダウンロード，下方顯示 `[hh:mm:ss] 発言内容` 字幕框）。

**網路原則（本人 2026-12-05 同意）**：辨識時的音訊與文字**絕不外傳**，不回退雲端；唯一例外是第一次使用時，由 **Chrome 自己**下載本機語言模型（`install()`，下載行為屬瀏覽器，不是擴充程式碼發出的連線）。擴充本身不申請任何網路權限，也不連任何外部伺服器或 CDN。

## 1. MV3 架構與權限

- **UI 承載（獨立擴充分頁 `app.html`）**：Popup 失焦即關閉並中斷錄音，不採用。點工具列圖示由 Service Worker 開啟或聚焦 `app.html`，由它承載 UI、音訊混音與 `SpeechRecognition`。不用 Side Panel 與 Offscreen Document：獨立分頁可正常彈出麥克風與分享權限視窗，且 `SpeechRecognition` 在 Offscreen 中能否運作未驗證（要實測）。
- **Service Worker（`background.js`）**：`chrome.action.onClicked` 開啟／切換 `app.html`（manifest **不可**設 `default_popup`，否則 `onClicked` 不會觸發）；並**負責呼叫** `chrome.tabCapture.getMediaStreamId()`（見 §2）。
- **Permissions**：`tabCapture`、`desktopCapture`、`storage`（語言與音源偏好）。
  - **不需要 `tabs`**：分頁清單用 `chrome.tabs.query` 時，沒有 `tabs` 權限拿不到 `url`／`title`。首版改為「錄製目前使用中的分頁」：使用者先切到目標分頁再按圖示，Service Worker 以 `onClicked` 傳入的 `tab`（`activeTab` 效果，要實測是否足以讓 `getMediaStreamId` 成功）記下 `tabId`，不列清單。若實測不行，再評估加 `tabs` 並顯示標題清單。
  - **不申請 `host_permissions` 或網路權限**：不注入網頁、不攔截流量。
  - 可選強化（要實測）：manifest 的 `content_security_policy.extension_pages` 加 `connect-src 'none'`，從擴充層面封鎖頁面的 fetch／XHR／WebSocket；須確認不影響 `SpeechRecognition` 與 Chrome 的模型下載。

## 2. 各音源取得與跨平台差異

- **麥克風**：在可見頁面 `app.html` 呼叫 `getUserMedia({ audio: true })`，首次由瀏覽器向使用者請求權限。
- **分頁（タブ音声）**：**由 Service Worker 呼叫** `chrome.tabCapture.getMediaStreamId({ targetTabId, consumerTabId })`，經 `chrome.runtime` 訊息把 `streamId` 交給 `app.html`；`app.html` 立即以 `getUserMedia({ audio: { mandatory: { chromeMediaSource: 'tab', chromeMediaSourceId: streamId } } })` 取得音軌［1］。`consumerTabId` 設為 `app.html` 所在分頁的 id（官方：未指定則只有呼叫的擴充可用，Chrome 116+ 限同 origin 同 render process）。官方頁面未寫明擴充頁面能否自行呼叫 `getMediaStreamId`，也未寫明「Service Worker 取得、擴充頁面消費」是否可行（只寫 Service Worker 取得的 ID 可用於 Offscreen Document），故**此流程要實測**；`streamId` 只能用一次，數秒內不用即過期［1］。擷取後分頁會靜音，官方建議以 `AudioContext` 把分頁音軌接回 `destination`［1］；麥克風與混音輸出**絕不**接回 `destination`，防止回授。
- **整台電腦（PC全体の音声）**：以 `chrome.desktopCapture.chooseDesktopMedia(['screen', 'window', 'audio'], ...)` 取得 `streamId`，或改用 `getDisplayMedia({ video: true, audio: true })`，實測後擇一。`streamId` 只能用一次且數秒內過期，**拿到後立即**呼叫 `getUserMedia`［2］。使用者須勾選「音声を共有」（對應 `canRequestAudioTrack`），否則沒有音軌；沒有音軌時以日文提示勾選並回到功能偵測（見 §7）［2］。官方頁面未寫 `getUserMedia` 該用的 `chromeMediaSource` 值（常見為 `desktop`，**要實測**）。
- **混音**：選「マイク＋タブ」「マイク＋PC全体の音声」時，兩路各經 `GainNode` 匯入 `MediaStreamAudioDestinationNode`，輸出單一 live audio track。
- **Windows vs macOS**：兩份官方頁面皆**未寫各作業系統的音訊支援**［1、2］；Windows 與 macOS 是否能取得系統音訊、需要哪個 Chrome 版本，**全部要實測**（Windows 在 VM，macOS 由本人）。不依 OS 寫死隱藏：以功能偵測為準（見 §7）。

## 3. SpeechRecognition 與本機模型

- 桌面 Chrome 的版本下限**要實測**（本設計未查到官方版本說明；Chrome 142 beta 發行說明未提及本機辨識）。開始前依序：`SpeechRecognition.available({ langs: [lang], processLocally: true })`；`downloadable` 時由使用者按鈕觸發 `install()`——這是**唯一會連網的一步，由 Chrome 執行**，畫面以日文說明「初回のみ Chrome がローカル認識モデルをダウンロードします」；無網路而下載失敗、或 `unavailable`，即停止並以日文提示，**絕不回退雲端**。
- 每次建立實例皆設定 `processLocally = true`、`continuous = true`、`interimResults = true`。
- **要在 Windows VM 實測**：`processLocally`、`available`／`install`、`start(track)` 在 `chrome-extension://` 擴充頁面中是否可用、能否辨識混音軌。這些 API 未能對到 Chrome 官方文件，本設計不附出處、不宣稱可用。

## 4. 沿用 #39 既有模組（原位於舊 `chrome-stt/js/`，現已併入 `chrome-stt-extension/js/`，舊目錄已刪除）

| 模組 | 沿用與調整 |
|---|---|
| `state.js` | 沿用狀態機，新增 `paused` 狀態與 `PAUSE`／`RESUME` 轉換 |
| `restart.js` | 完整沿用 generation 計數、致命錯誤分類與有限退避重啟 |
| `captions.js` | 沿用 `resultIndex`＋`sessionKey` 去重與暫定覆寫；每段發言記錄開始時間（見 §5） |
| `capture.js` | 沿用 Web Audio 混音與 track 清理；擴充 `tabCapture`／`desktopCapture` 取得與分頁防靜音路由 |
| `recognition.js` | 沿用 `available`／`install`／`start(track)` 封裝，移除非 `ja-JP`／`en-US` 邏輯 |

## 5. 逐字稿、暫停／停止語意

- **有效時鐘 `activeMs`**：只在「錄音中」累加的時鐘；進入 `paused` 即凍結，`RESUME` 後從凍結值繼續。實作為 `activeMs = baseMs + (now - runningSince)`（進行中）或 `baseMs`（暫停中），為純函式，可用 node:test 驗證。
- **時間戳 = 發言開始時間**：每段發言（新的 `sessionKey`＋`resultIndex`）的**第一個 interim 結果**到達時，記下當下 `activeMs` 作為該段的 `startMs`；後續 interim 與定稿**只更新文字、不改時間**。定稿發生在暫停期間也無妨，因為時間早已固定。顯示為 `[hh:mm:ss]`（無條件捨去到秒）。
- **暫停（一時停止）**：停止辨識實例（等尾段定稿，逾時即以最後 interim 當定稿），保留已定稿文字與音源串流（音軌 `enabled = false`）；`activeMs` 凍結，暫停期間的音訊**不辨識也不計時**。**再開**與暫停是**同一個切換按鈕**（顯示「一時停止」⇄「再開」），恢復時建立新辨識實例。
- **重啟空窗**：辨識器因錯誤重啟（`restart.js` 退避）期間，`activeMs` **照常累加**（音源仍在錄音，只是該段音訊未被辨識），所以重啟後的時間戳仍與實際錄音時間對齊。
- **停止（終了）**：結束辨識、收尾最後定稿、釋放所有 `MediaStreamTrack` 與 `AudioContext`，允許下載。
- **匯出**：UTF-8 純文字 `.txt`，`[hh:mm:ss] 内容` 一行一段，Blob 下載。

## 6. 驗證方式與拆單建議

- **CI（`node --test`）**：純函式——狀態機（含暫停／恢復）、重啟退避、字幕去重、`activeMs` 與發言開始時間（含「錄 10 秒、暫停 60 秒、恢復後第一句應約 10 秒」案例）、`.txt` 格式化。
- **真機**：在既有的 Windows VM 載入未封裝 `chrome-stt-extension/`，實測 §1–§3 標「要實測」的各項、三音源與混音、暫停／恢復時間軸、日文 UI；Mac 由本人自己測。
- **拆單**：`#40` 改寫為「MV3 擴充骨架、極簡日文 UI、發言開始時間戳與 `.txt` 匯出」（含 `manifest.json`、`app.html`、`paused` 狀態）；`#41` 改寫為「多音源整合（tabCapture／desktopCapture／混音）、Mac 功能偵測降級、VM 實測，並刪除 `chrome-stt/`、完稿 `README.md`」。
- **舊 `chrome-stt/`**：共用純函式搬移後**已刪除**，避免並存兩套重疊程式（歷史已保留 #38／#39）。

## 7. 已定案

1. **UI 承載**：獨立擴充分頁 `app.html`（PM 裁定，2026-12-05）。
2. **PC全体の音声的顯示**：不依 OS 隱藏；啟動時以功能偵測為準——取得的串流沒有音軌就隱藏該選項並以日文說明，可用就顯示；待本人在 Mac 實測後調整。
3. **模型下載**：接受「Chrome 管理的一次性本機模型下載」為「絕不外傳」的唯一例外（本人 2026-12-05 同意）；README 不寫「完全オフライン」。

待決：無。

## 參考出處（已核對官方頁面的內容限於下列）

1. `chrome.tabCapture`（`getMediaStreamId`、`consumerTabId`、一次性 ID、分頁靜音與 `AudioContext` 接回）：https://developer.chrome.com/docs/extensions/reference/api/tabCapture
2. `chrome.desktopCapture`（`streamId` 一次性與過期、`canRequestAudioTrack`「音声を共有」）：https://developer.chrome.com/docs/extensions/reference/api/desktopCapture

其餘主張（各 OS 系統音訊支援與版本、`processLocally`／`start(track)`／`available`／`install` 的版本與擴充頁面可用性、`getMediaStreamId` 的呼叫上下文、`desktop` 的 `chromeMediaSource` 值）**未查到官方出處，一律要實測**。
