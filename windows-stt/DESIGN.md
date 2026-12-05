# Windows STT 設計提案第三版（#30）

目標：Windows 桌面程式，選麥克風、指定一個 app、或兩者混音；中／日／英本機辨識並可打包。
只有四塊：音訊擷取、UI、辨識（含模型）、檔案存取；不啟動外部辨識程序。
**建議 A：C#／WPF + NAudio + Whisper.net，同程序呼叫原生 DLL；先以日文精度實驗決定是否可交付。**
應用程式碼使用 C#；若「不能跨語言」連第三方原生 DLL 都不允許，A 不符合，此時尚無已驗證的完整替代方案。
首版目標 Windows 11 x64；最低 API 版本與實際支援平台分開看。以下為設計，不是實測結果。

## Chrome 的 Google 模型與 Electron

Chrome 的 SODA／語言包曾由 Chrome component updater 下載供 Live Caption 使用，但不能據此斷言 Web Speech 語言包必定是同一模型；其模型授權及 Electron 可否獨立取得／再發佈**未查證**，且標準 Electron 的本機辨識後端是不可用 stub，故不能直接當現成模型使用。［1–3］

- Chrome Web Speech 的 `processLocally = true` 強制本機辨識，`available()`／`install()` 查詢與下載語言包；備妥後可離線，下載需網路，失敗時不得默默改雲端。［4］
- Chrome 139 公布功能，但 MDN 相容資料將桌面 on-device API 列為 Chrome 142；以實際版本及功能檢測為準。中、日、英各 locale 的 Windows 語言包可用性**未查證**，逐一查 `available()` 並實測。［4、5］
- 規格 `start(audioTrack)` 可接 live audio `MediaStreamTrack`，Chromium IDL 有對應實作；MDN 相容資料記 Chrome 135 起支援。指定音軌與 `processLocally` 同時使用、離線、日文及長時間穩定性仍須真機實驗。［5–7］
- Electron 遠端 Google Web Speech 亦不能當成受支援的現成後端；實際錯誤有 Electron issue 記錄，並非授權結論。［8］

## 候選方案

| 方案 | 單一技術棧／exec | 單一 app | 系統音訊 | 精度相對 Chrome 日文 | 開發量 | 打包 | CI |
|---|---|---|---|---|---|---|---|
| A C# WPF + NAudio + Whisper.net | 自寫 C#；呼叫 Windows COM／C++ DLL，跨語言 ABI；無 exec | WASAPI process tree，真機驗證 | WASAPI loopback | **未知**，先測 base／small／medium／large-v3-turbo | 中：音訊同步、UI、模型整合 | self-contained exe + 原生相依／模型 | 編譯、合成 PCM、WAV 推論及發佈 |
| B 真 Chrome 網頁／擴充 | 自寫 JS／HTML；Chrome 自帶原生引擎，無 exec | Chrome 分頁可選；桌面 app 視窗音訊隔離未證實 | Windows 螢幕分享可選系統混音 | 同一 Chrome 模型是基準；音軌與離線實作仍待驗 | 小至中；瀏覽器權限、音軌及下載 | 需安裝 Chrome；網頁／擴充非獨立 exe | JS 與模擬測試；音源、語言包和 CER 真機 |
| C Rust + Windows API + whisper-rs | 自寫 Rust；呼叫 Windows COM 和 whisper.cpp C/C++，跨 ABI；無 exec | 理論可用同一 WASAPI，整合未驗 | WASAPI loopback | 同模型與參數預期接近 A，未實測 | 中高：UI、COM 與綁定 | exe + 原生庫／模型，未實測 | 編譯、模擬與 WAV；真機音源另測 |

A 最接近三種音源與少量自寫語言的需求，且不需自行維護 C++ addon；精度及 CPU 效能尚不能保證。B 是基準和備案，不能在未證實桌面 app 隔離及獨立 exe 前宣稱滿足全部需求。C 的 Rust 原生實作／綁定與打包細節**未查證**，不作已驗證方案。［9–12］

### A：擷取與四塊功能

- 麥克風：NAudio WASAPI capture；系統音訊：render endpoint WASAPI loopback，兩者均是 Windows 原生 API 的 .NET 封裝。［9、13］
- 單一 app：`ActivateAudioInterfaceAsync` + `AUDIOCLIENT_ACTIVATION_TYPE_PROCESS_LOOPBACK`，採 `PROCESS_LOOPBACK_MODE_INCLUDE_TARGET_PROCESS_TREE`；exclude 是排除該樹。Microsoft 範例列 Windows 10 build **20348**，先以此保守門檻；NAudio 原始碼另標較低版本，差異未釐清，不擴大支援宣稱。［9、10］
- NAudio 3 正式版 release notes 列出 `WasapiRecorderBuilder.WithProcessLoopback` 與非同步 `BuildAsync`；固定實際 NuGet 版本並在首單驗證 API／真機，失敗則用 C# COM interop／P/Invoke 呼叫官方 API，仍無 exec。舊版不可一概認為有高階 API。［9］
- 清單以 `IAudioSessionControl2` 的 PID 為主，同 PID 多 session 去重，顯示名稱與 PID、可刷新；視窗僅補標籤。未發聲 app 可能不在清單；目標退出或 PID 重用時停止並重選。
- 樹外服務、獨立音訊行程可能漏收：Zoom／Teams 真機試 A/B 隔離；不靜默退為系統混音。管理員行程／受保護音訊不能保證可擷取，失敗或靜音顯示狀態。
- 混音：兩路 WASAPI 封包時間戳換算至共同 QPC 時間軸，緩衝對齊、轉 mono float、各路 0.5 增益並限峰、重取樣至 16 kHz；量測時鐘漂移並緩慢調整重取樣比，缺包補靜音，嚴重失步提示重同步。單一路不等另一來源。process loopback 時間戳可靠性需實測。
- 辨識：Whisper.net 是 .NET binding，載入同程序的 whisper.cpp 原生 runtime，以 unmanaged interop 呼叫；沒有 exec，卻確實存在 C# → C/C++ ABI 邊界，並非整個依賴樹都用 C# 寫。CPU 優先、GPU 非必要；多語模型在本機分段推論。［11、12］
- 手動選中／日／英，不預設自動語言偵測；VAD／分段、有界佇列及停止後尾段排空。積壓滿則停止並提示未處理範圍。中文輸出以 OpenCC 相容轉換轉繁體，僅處理中文段；C# 可用的同程序實作、詞典版本與授權**未查證**，首單驗證。［14］
- 預設繁中 UI、即時字幕加手動匯出 txt／srt；txt 易存取但無時間碼，srt 有時間碼但需播放器，字幕適合即時閱讀。寫檔失敗保留文字並提示；SRT 按共同音訊時間軸遞增。

### B：真的 Chrome

- `getUserMedia` 擷取麥克風；`getDisplayMedia({video:true,audio:true})` 取得分享音訊；Web Audio 混合後由 `MediaStreamAudioDestinationNode` 輸出音軌供 `start(track)`。［6、15］
- Windows 選「整個螢幕」並勾系統音訊時，可錄到 Zoom／Teams 等透過該系統輸出播放的聲音，也會包含其他 app；選 Chrome 分頁可只錄該分頁。選桌面視窗時是否提供該視窗專屬音訊及多行程隔離**未查證**，不能保證做到需求的單一桌面 app。［15、16］
- 螢幕分享會跳出選擇器並顯示分享狀態，每次 `getDisplayMedia` 都要使用者選擇；音訊未必附帶，必須檢查 audio track。這條路不是隱形錄音，也可能要求分享畫面。Chrome 擴充的 `tabCapture` 對使用者操作觸發的分頁可走不同流程，不代表可靜默抓桌面 app。［15］
- File System Access 可由使用者選擇路徑存檔；網頁須安全環境及相關授權。Chrome 本體、系統底層也是原生程式，因此 B 只有應用程式碼單語言。［17］

## 三張圖（A）

```text
[麥克風 WASAPI] ──┐
                   ├→ [C# 對齊／重取樣／混音] → [Whisper.net → native DLL + 模型]
[app process tree] ┘                                           ↓
[WPF UI：控制、字幕] ←────────────────────────────── [文字／OpenCC]
[檔案存取 txt／srt] ←──────────────────────────────────────────┘
```

```text
使用者          UI           擷取／混音       辨識             檔案
  |--選音源、語言-->|              |              |                |
  |--開始---------->|--建立裝置/PID->|--PCM-------->|--本機辨識      |
  |<-----------------------------字幕與狀態---------|                |
  |--停止---------->|--停止-------->|--尾段-------->|--排空定稿      |
  |--匯出---------->|--------------------------------------------->|
```

```text
+--------------------------------------------------+
| 音源 [麥克風 / 指定 app / 混音 v]                |
| 麥克風 [裝置 v]   app [名稱 (PID) v] [刷新]      |
| 語言 [中文 / 日文 / 英文 v]    [開始] [停止]     |
| 狀態：收音中／積壓／錯誤                         |
|--------------------------------------------------|
| 字幕：定稿文字……   [待確認] 辨識中……             |
|--------------------------------------------------|
| [匯出 txt] [匯出 srt]                            |
+--------------------------------------------------+
```

## 首要實驗：日文精度必須達到 Chrome 基準

- 固定同一 Windows 真機、Chrome 版本與日文語言包、Whisper.net／runtime、模型版本／量化／解碼設定；記錄 CPU、RAM、是否 GPU、網路關閉狀態。Chrome 設 `ja-JP`、`processLocally=true`，確認離線成功且非雲端，否則基準無效。
- 同一批可授權使用、有人工逐字稿的日文會議類單人語音，至少 10 分鐘，含不同說話者／音質；逐檔同樣音量及來源、固定分段。優先把相同 WAV 以 Web Audio 輸出 live track 餵 Chrome、以同樣 PCM 餵 Whisper；若 Chrome 拒絕該音軌或不能離線，標記基準不可用，**不以麥克風隨意播放的不同錄音冒充同一輸入**。
- 對 base、small、medium、large-v3-turbo 多語模型逐一測試（資源不足者標無法完成）；兩端使用同一標註、Unicode NFKC，統一移除空白和標點、保留日文假名漢字；先鎖定規則，再計算 CER =（替換 + 刪除 + 插入）／參考字數。
- **通過條件：候選整批 CER ≤ Chrome 整批 CER**，同時計算逐檔 CER 與差異，報告原始逐字稿、分段及規範化後結果；不把尚未測得的某個模型寫成達標。另驗各語言 CER ≤ 20%（同規範化）、句末至定稿 P95 ≤ 5 秒、10 分鐘 CPU 平均 ≤ 80%（整機所有邏輯核心合計 100%），目標機與負載須記錄。以上為提案門檻，重疊語音另報。
- 精度不達標、算力不足或 Chrome 基準不可取得時，記錄失敗與原因，停止把 A 視為已符合要求；回報測試結果再選模型或方案。

## CI、真機及打包

- Actions `windows-latest`：固定 SDK／NuGet／模型雜湊，建置、單元測試 PCM 對齊／漂移／靜音／佇列、OpenCC 與 SRT，固定公開 WAV 測本機推論、打包及載入 smoke test。runner 不保證互動桌面或音訊裝置，不能取代真機。［18］
- 真機用耳機：先測僅麥克風；讓 A、B app 同時播放不同內容，選 A 再選 B，確認隔離；測 Zoom／Teams；混音分別及同時發聲、連續 10 分鐘量漂移／延遲／削波。測權限拒絕、裝置拔除、PID 退出／重用、靜音、佇列滿、尾段及離線匯出；記錄系統、應用版本與失敗。
- A 發佈 win-x64 self-contained，預設 exe 加原生庫／模型；.NET 單檔可設 `IncludeNativeLibrariesForSelfExtract=true`，原生庫啟動時解壓，仍需驗證 Whisper.net loader、相依 DLL、VC runtime 與 CPU 指令集；不保證整套只有一個檔案。［11、19］
- 模型預設首次下載、驗 SHA-256 並可重試，也提供預放模型的離線包；不傳送音訊或逐字稿。whisper.cpp 未量化 base 約 142 MiB、small 約 466 MiB；選定模型與完整發佈包大小**未查證**，以實際產物量測。［12］
- 附第三方授權；未簽章或聲譽不足可能觸發 SmartScreen，簽章不保證無警告。［20］

## 拆單建議（不建立 issue）

1. **先驗精度與可行性**：照上述同音檔 CER 實驗測四模型；驗 Chrome 本機音軌、NAudio 固定版本 process loopback 與 C# OpenCC 方案。CI：固定 WAV／模型可重現；真機：離線 Chrome 基準、A/B 隔離、日文 CER／延遲／CPU。未通過不進入交付假設。
2. **音訊與 UI**：三音源、PID 去重、同步／重取樣、狀態。CI：合成 PCM 與錯誤；真機：Zoom／Teams、三模式及 10 分鐘漂移。
3. **辨識與輸出**：模型管理、語言指定、尾段、字幕與 txt／srt。CI：固定 WAV、佇列、中文轉換與輸出；真機：中日英與目標門檻。
4. **發佈**：exe、原生相依與模型、授權。CI：發佈包檢查及 smoke test；真機：乾淨 Windows、離線載入、安裝與 SmartScreen。

## 待決

1. **原生相依邊界**：接受 C# 應用同程序呼叫 C/C++ DLL／嚴格禁止任何跨語言依賴；建議接受前者，否則 A、B、C 均不能宣稱符合。
2. **驗收設備與門檻**：指定實際 Windows 目標機並採上列日文不劣於 Chrome、CER／延遲／CPU 門檻；或指定其他設備及數值。建議採前者。

## 官方出處

1. Chrome SODA 元件原始碼：https://chromium.googlesource.com/chromium/src.git/+/dff7c7d8b77ae63a721a52f46dc3477f3c52cd0c/chrome/browser/component_updater/soda_component_installer.cc
2. Electron 本機後端：https://github.com/electron/electron/blob/main/shell/browser/electron_browser_client.cc
3. Chrome 發布說明：https://developer.chrome.com/blog/new-in-chrome-139
4. MDN 本機辨識：https://developer.mozilla.org/en-US/docs/Web/API/Web_Speech_API/Using_the_Web_Speech_API
5. MDN 相容資料變更：https://chromium.googlesource.com/external/github.com/mdn/browser-compat-data/+/2d047ffb5f58a5e917fc95072c34804f2c7211e8
6. Web Speech 規格：https://webaudio.github.io/web-speech-api/ ；MDN：https://developer.mozilla.org/en-US/docs/Web/API/SpeechRecognition/start
7. Chromium IDL：https://chromium.googlesource.com/chromium/src/+/refs/heads/main/third_party/blink/renderer/modules/speech/speech_recognition.idl
8. Electron 語音 issue：https://github.com/electron/electron/issues/46143
9. NAudio 發布紀錄：https://github.com/naudio/NAudio/blob/main/RELEASE_NOTES.md
10. Microsoft process loopback 範例：https://learn.microsoft.com/en-us/samples/microsoft/windows-classic-samples/applicationloopbackaudio-sample/
11. Whisper.net 原生架構：https://github.com/sandrohanea/whisper.net/blob/main/DEVELOPMENT.md ；runtime：https://github.com/sandrohanea/whisper.net
12. whisper.cpp：https://github.com/ggml-org/whisper.cpp
13. Microsoft loopback：https://learn.microsoft.com/en-us/windows/win32/coreaudio/loopback-recording
14. OpenCC：https://github.com/BYVoid/OpenCC
15. Chrome 畫面擷取：https://developer.chrome.com/docs/extensions/how-to/web-platform/screen-capture
16. Chrome 分享選項：https://developer.chrome.com/docs/web-platform/screen-sharing-controls
17. Chrome File System Access：https://developer.chrome.com/docs/capabilities/web-apis/file-system-access
18. GitHub runner：https://docs.github.com/en/actions/reference/runners/github-hosted-runners
19. .NET 單檔：https://learn.microsoft.com/en-us/dotnet/core/deploying/single-file/overview
20. SmartScreen：https://learn.microsoft.com/en-us/windows/security/operating-system-security/virus-and-threat-protection/microsoft-defender-smartscreen/
