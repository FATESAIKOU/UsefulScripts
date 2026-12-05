# Chrome 本機語音轉文字設計第四版（#30）

主案：真正的桌面 Chrome 網頁，以 HTML／CSS／JavaScript 完成音訊擷取、字幕、瀏覽器內辨識及檔案匯出；不啟動外部程序。首版驗收平台為 Windows 11，其他系統未驗證。本人已接受只選整個系統或分頁、每次手動分享，以及非獨立 exe；不能保證隔離單一桌面 app。以下是設計，不是實測結果。

## 音源與混音

- 三種模式：麥克風、系統／分頁、麥克風＋系統／分頁；開始前手動選語言與模式。
- 麥克風用 `getUserMedia({audio:true})`，由使用者授權；拒絕或裝置消失時停止並提示。［1］
- 系統／分頁由使用者按鈕直接呼叫 `getDisplayMedia({video:true,audio:true,systemAudio:'include'})`：Windows 選「整個螢幕」並勾選分享系統音訊，可收播放中的桌面 app 與其他系統聲；或選 Chrome 分頁及分享分頁音訊。提示僅是提示，音軌可能不存在，必須檢查並提示重選，不得靜默切換到麥克風。［2、3］
- 分享選擇器每次都由瀏覽器顯示、不能預存授權；顯示瀏覽器分享指示。首版不選桌面視窗專屬音訊；它的隔離效果未查證。
- API 必須取得 video track：保留但不顯示、不讀取、不儲存、不傳送影像，停止時一起停止；不立即 stop video，避免連帶結束音訊分享，縮小畫面負載是否可行另真機測試。使用者從瀏覽器停止分享或任一必要 track 結束時，停止辨識並提示。
- Web Audio 將選定來源接 `MediaStreamAudioSourceNode`，雙路各以 0.5 增益混合至 `MediaStreamAudioDestinationNode`，取 live audio track 給 `SpeechRecognition.start(track)`；單路也走相同圖。避免連到喇叭輸出造成回授。Web Audio 在同一 AudioContext 處理不同來源的取樣率；來源時鐘漂移與長時間同步效果**未實測**。［4、5］

## 本機辨識與字幕

- 支援桌面 Chrome **142 以上**作為保守交付門檻，並逐項做功能偵測。Chrome 139 公布本機辨識；目前 MDN 相容資料的 `processLocally`、`available()`、`install()` 記 139，不能把 142 當成這些 API 的已證實最低版；`start(track)` 記 135。142 是本案保守門檻，並非保證組合可用。［5–7］
- 選 `ja-JP`、`zh-TW`、`zh-CN` 或 `en-US`，逐一呼叫 `SpeechRecognition.available({langs:[lang],processLocally:true})`；`downloadable`／`downloading` 時提供下載與進度狀態，使用者觸發 `install({langs:[lang],processLocally:true})`，完成後再查 `available`；`unavailable` 或失敗即提示，禁止開始。各 locale 實際支援、下載大小、授權與可用期限**未查證**。［6、8］
- 初次下載需網路；語言包與頁面資源均備妥後才可嘗試離線。每次辨識明確設 `processLocally=true`；不支援、缺包、政策限制或任何錯誤均停止並顯示原因，**絕不回退雲端**。［6］
- `continuous=true`、`interimResults=true`；UI 將暫定文字覆寫，依 `resultIndex` 只追加一次定稿，避免重複。中文選項的文字在瀏覽器以打包的 opencc-js 轉繁體，日文／英文不轉；保留原始結果供除錯，不自動外傳。［9］
- `onend` 在使用者仍選擇錄音、音軌 live 且非致命錯誤時，以有限次數及退避重新 `start(track)`，顯示重啟及可能漏字；超限停止，避免無限迴圈。拒絕權限、缺語言包、音軌中止為致命錯誤；短暫無聲可有限重試。停止時先要求辨識結束，等待最後定稿或逾時，再釋放所有 tracks／AudioContext；重啟間隙不保證無遺漏。
- Chrome 引擎本身是日文精度基準，但指定音軌、混音、重啟與辨識參數可能影響實際結果，不能因此宣稱已通過品質驗收。

## 輸出及時間

- 預設繁中介面，即時顯示定稿與暫定，停止後可手動匯出 txt 或 srt。txt 方便閱讀；srt 可用於播放器但時間為近似。
- 定稿結果以 `performance.now()` 對照本次錄音開始單調時鐘記錄時間；SRT 段落開始為前一段結束或本段開始觀察時間，結束為本次定稿收到時間，確保非負、遞增、格式 `HH:MM:SS,mmm`。Web Speech 不保證逐字音訊時間戳，包含辨識延遲及重啟空檔，不能宣稱精確字幕對齊。停止未定稿的文字明示為未定稿，不混入正式 SRT。
- 匯出按鈕直接呼叫 `showSaveFilePicker()` 選檔後寫入 UTF-8，關閉檔案才算成功；API 不支援時用 Blob／`<a download>` 下載，不能覆寫選定原檔。取消或寫入失敗保留畫面文字並提示；關閉頁面前提醒尚未匯出。［10］

## 發佈形態與開啟

| 形態 | 優點 | 代價 |
|---|---|---|
| 靜態網頁（建議） | HTML、JS、CSS 及 OpenCC 資源放同目錄；無安裝、無後端 | 首次載入與語言包下載需網路；不保證離線重開 |
| PWA | 可安裝、可設計資源快取 | 多維護 manifest／service worker、快取更新；語言包仍由 Chrome 管理 |
| Chrome 擴充 | 有瀏覽器整合能力 | 安裝與擴充權限、版本維護較重；一般螢幕分享仍需選擇器 |

- 建議未來放 repo 的 `chrome-stt/`，保留本文件原路徑供審查；實作時放 `index.html`、本地 JS／CSS 及固定版本 OpenCC 與授權，避免 CDN 與額外資料上傳。大小以實際產物量測，**未查證**；模型由 Chrome 管理，不放 repo。
- 正式開啟：公開 repo 可部署不含使用者資料的靜態頁至 GitHub Pages 的 HTTPS 網址，在 Chrome 開啟；這只是可行的建議，尚未部署。頁面不要記錄或傳送音訊、逐字稿；檢查實際程式及網路請求。［11］
- 開發可從該目錄啟動靜態 HTTP 伺服器，Chrome 開 `http://localhost:8000/`（例如 Python `python -m http.server 8000`；僅提供頁面，不是辨識程序）。`localhost` 與 `file://` 通常視為可信安全環境，但 `file://` 的不透明 origin／API 個別限制不等於全功能可用：`getDisplayMedia`、Web Speech 語言包與 File System Access 組合實測**未查證**，正式使用 HTTPS／localhost。［2、10、12］
- 麥克風權限可能依站點與瀏覽器設定記住或再次詢問；畫面分享每次選、音訊勾選依選擇器；首次語言包安裝可能提示，匯出每次開儲存選擇器。混音模式可能需分別完成分享與麥克風授權，不保證固定提示次數。
- 真正離線重開：靜態頁預設無 service worker，瀏覽器快取不能保證；使用已載入的頁面並先備妥包可測離線，若要保證離線重開，須另加可靠的本地靜態伺服器或 PWA 快取並驗證。

## 三張圖

```text
[麥克風 getUserMedia] ──────┐
[系統／分頁 getDisplayMedia] ├→ [Web Audio 混音 → live track]
                              └→ [Chrome 本機語言包 → 定稿／暫定 → OpenCC]
                                                         ↓
                                               [字幕 UI → txt／srt]
```

```text
使用者          UI／擷取             Chrome 本機辨識       檔案
  |--選音源、語言-->|--查／安裝語言包------>|                |
  |--開始---------->|--授權、分享、混音---->|--start(track)->|
  |<----------------|<--暫定／定稿／onend 重啟---------------|
  |--停止---------->|--stop、尾段、釋放---->|                |
  |--匯出---------->|--------------------------------------->|
```

```text
+--------------------------------------------------+
| 音源 [麥克風／系統或分頁／混音 v]               |
| 語言 [日文／繁中／簡中／英文 v] [開始] [停止]   |
| 狀態：下載語言包／分享中／辨識中／重啟／錯誤     |
|--------------------------------------------------|
| 定稿：……                                         |
| 暫定：……                                         |
|--------------------------------------------------|
| [匯出 txt] [匯出 srt]                            |
+--------------------------------------------------+
```

## 驗收與拆單（不建立工單）

首版目標門檻：Windows 11 目標機記錄 CPU／RAM、Chrome 版本與負載；10 分鐘可授權日文音檔，含多說話者及音質，人工逐字稿先以 NFKC 正規化並移除空白、標點，CER =（替換＋刪除＋插入）／參考字數。日文 Chrome 即基準，不做與自己比較的 CER 宣稱；報告 CER，參考門檻 ≤ 20%。另測中文／英文 CER ≤ 20%、句末至定稿延遲 P95 ≤ 5 秒、整機平均 CPU ≤ 80%（所有邏輯核心合計為 100%）。均為設計目標，未達須回報，不能宣稱通過。量測以有已知句末時間的測試音檔為準；重疊語音另報。

1. **先驗可行性**：真機先連網安裝 `ja-JP`，開啟頁面後斷網，確認 `processLocally=true` 仍可辨識；讓已知日文音檔透過系統播放，分享整個螢幕＋系統音訊，以 `start(track)` 接收並產出正確文字，記錄版本、網路、輸入與結果。確認 track 確為分享音訊而非麥克風（停用麥克風並用不同測試語句），另測混音與分頁。任一失敗即阻塞後續交付假設，不改雲端。CI：功能偵測與拒絕狀態模擬。
2. **擷取與字幕**：CI 測三模式狀態機、模擬授權拒絕／缺音軌／ended、暫定覆寫與定稿去重、重啟上限。真機測麥克風、系統、分頁和混音；同時播放不同音源、靜音／停止分享／拔裝置，連續 10 分鐘觀察漏字、漂移與回授。
3. **文字與匯出**：CI 測中文 OpenCC、非中文不轉、SRT 時間格式與遞增、取消及寫檔錯誤；真機測四種 locale 的可用性、中日英辨識、離線及上述品質／效能門檻，人工檢視 txt／srt 與時間誤差。
4. **靜態發佈**：CI 檢查資源、授權、靜態頁載入及無 CDN；Windows Actions + Playwright 可測 UI 和 mock API，也可指定已安裝的 Chrome，不能把 Playwright 自帶 Chromium 當 Google Chrome 語言包的證據。真機以 Chrome 測 HTTPS／localhost、首次權限、下載、斷網、匯出；runner 不保證真實裝置、互動選擇器及語言包，不能代替真機。［13］

備案 A：C#／WPF＋NAudio／Windows WASAPI process loopback＋Whisper.net 可追求桌面 app 擷取和 exe，但呼叫原生 DLL 有跨語言 ABI，模型精度及整合仍待實驗；僅主案無法交付時再討論。［14］

## 待決

目前無需本人再選；實測若不達上述門檻或首單失敗，附證據回報後再裁定。

## 官方出處

1. 麥克風：https://developer.mozilla.org/en-US/docs/Web/API/MediaDevices/getUserMedia
2. 螢幕擷取與權限：https://developer.mozilla.org/en-US/docs/Web/API/MediaDevices/getDisplayMedia
3. Chrome 分享選項：https://developer.chrome.com/docs/web-platform/screen-sharing-controls
4. Web Audio 輸出音軌：https://developer.mozilla.org/en-US/docs/Web/API/MediaStreamAudioDestinationNode
5. Web Speech 音軌：https://developer.mozilla.org/en-US/docs/Web/API/SpeechRecognition/start ；規格：https://webaudio.github.io/web-speech-api/
6. 本機辨識：https://developer.mozilla.org/en-US/docs/Web/API/Web_Speech_API/Using_the_Web_Speech_API
7. Chrome 139：https://developer.chrome.com/release-notes/139 ；MDN 相容資料：https://github.com/mdn/browser-compat-data/blob/main/api/SpeechRecognition.json
8. 語言包狀態：https://developer.mozilla.org/en-US/docs/Web/API/SpeechRecognition/available_static
9. opencc-js 專案：https://github.com/nk2028/opencc-js
10. 存檔：https://developer.chrome.com/docs/capabilities/web-apis/file-system-access
11. Pages：https://docs.github.com/en/pages/getting-started-with-github-pages/what-is-github-pages
12. 安全環境：https://developer.mozilla.org/en-US/docs/Web/Security/Defenses/Secure_Contexts
13. Playwright 瀏覽器：https://playwright.dev/docs/browsers
14. Whisper.net：https://github.com/sandrohanea/whisper.net
