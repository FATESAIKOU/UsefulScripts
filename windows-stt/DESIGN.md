# Windows STT 設計提案第二版（#30）

目標是 Windows 桌面程式：選麥克風、選定的一個 app，或兩者混音；本機辨識中、日、英。
**主案：Electron + TypeScript + WASAPI 原生 addon + whisper.cpp Node 原生 addon／多語模型。**
以 Windows 11 x64 為首版驗收平台；API 最低 build 與產品實測支援範圍是兩回事。
這是設計預設與待驗證方案，並非已完成實作或本人已核准的決定。

## Chrome 語音模型到底是什麼

- Chrome 139 公布 Web Speech API 的 on-device speech recognition；它不是單一可直接呼叫的「Chrome STT 模型」名稱，也不能斷定既有擴充套件用的是這個功能。
- `SpeechRecognition.processLocally = true` 要求本機處理；用 `available()` 查語言包、`install()` 下載。已安裝且實作支援時可離線辨識，音訊及轉錄文字不送第三方辨識；預設 `false` 可能使用遠端服務。
- `available()` 與 `install()` 的結果依瀏覽器、平台、語言、品質及權限而異；下載語言包需要網路。中／日／英在指定 Chrome 版本與 Windows 的本機語言包可用性**未查證**，不可由 API 存在推定全部支援。
- W3C Web Speech 規格是 API 草案，不規定每個瀏覽器提供相同辨識引擎或模型；Chrome 的語音包具體授權、可否獨立再分發與版本固定方式**未查證**。不將其複製或隨程式發佈。
- Electron 雖使用 Chromium，並不等於 Google Chrome：Electron 官方原始碼將 on-device speech recognition 綁定為回報不支援的 stub；其 issue 亦記錄 Google 遠端語音在 Electron 出現 network error。**標準 Electron 不能把 Chrome 本機語音包或 Google 語音後端當作現成可用功能。**
- issue 內對遠端服務的說明是個案討論；特定版本或自訂 Chromium 的可行性不等於官方提供穩定整合。Google 雲端服務需另行整合與計費，亦不符合本案離線預設。
- Chrome 的其他內建 AI 功能與 Web Speech 是不同 API，不能據此推定提供可移植的 STT 模型。

## 本機引擎與其他選項

| 引擎／整合 | 中／日／英 | 即時性與延遲 | 費用、GPU、離線 |
|---|---|---|---|
| **whisper.cpp Node 原生 addon（主案）** | 支援多語模型 | VAD／分段近即時；延遲與記憶體需實測 | 無 API 費；CPU 基準、GPU 可選；備妥模型後離線 |
| Transformers.js + Whisper 多語 ONNX（備選） | 支援；品質需實測 | 分段近即時；延遲與記憶體需實測 | 無 API 費；WebGPU 可選、CPU WASM 可用；備妥模型後離線 |
| whisper.cpp WASM | 支援多語模型 | 分段近即時；WASM 效能未實測 | 無 API 費；CPU，備妥模型後離線 |
| faster-whisper | 支援多語模型 | 分段近即時；依設備，未實測 | 無 API 費；CPU 可用、GPU 可選；備妥模型後離線；需 Python 或額外程序 |
| Azure Speech／OpenAI transcription | 支援中日英，依模型及 locale | 串流或分段；網路延遲未實測 | 依用量付費；不需本機 GPU；雲端模式不離線 |

主案選 whisper.cpp Node 原生 addon，在 Electron utilityProcess 執行，CPU 為首版基準、GPU 可選。既然 WASAPI 已需要 C++ addon 與 Electron 相容建置，Transformers.js 免原生編譯的優勢不再決定選型；原生 CPU 推論預期有較佳速度及記憶體效率，兩者仍須在目標機實測。
選多語 `base` 而非 `.en` 起步，固定模型版本、量化格式及雜湊；GPU 不作必要條件。
如 CER 超標，實測多語 `small`；須同時符合品質、延遲、CPU 門檻才切換。模型轉換版本與精度可能影響結果。
Transformers.js／WebGPU 保留為備選，實際 Electron 版本、驅動支援及 CPU fallback **未查證**。
Windows 內建語音的自由聽寫依賴線上服務及系統語言設定；離線文法辨識不等同通用會議逐字稿，因此不作主案。
Whisper 原始程式與權重為 MIT；實際選用的 whisper.cpp 模型檔、addon 與依賴須逐一核對版本及授權並附 license，不假定所有模型皆同授權。

## 擷取、同步與混音

- 麥克風：同一 C++ Node-API addon 使用 WASAPI capture，選定音訊輸入裝置並處理 Windows 麥克風隱私權限。renderer 只負責 UI，不擷取或混音。
- Electron `desktopCapturer` + `getDisplayMedia`，由 main 的 `setDisplayMediaRequestHandler` 提供 `audio: 'loopback'`，可取得 Windows **系統**播放混音；選視窗不保證只抓該 app。它不滿足單一 app 隔離，不能靜默降級成系統音訊。
- 選定 app：Windows 原生 C++ Node-API addon 呼叫 `ActivateAudioInterfaceAsync`、`AUDIOCLIENT_ACTIVATION_TYPE_PROCESS_LOOPBACK`，設目標 PID 與 `PROCESS_LOOPBACK_MODE_INCLUDE_TARGET_PROCESS_TREE`。Microsoft 範例最低 Windows 10 build **20348**；`EXCLUDE` 是排除該樹，不符需求。
- include 包含子行程；Zoom／Teams 若音訊由樹外服務或另一個獨立行程播放，不能保證完全涵蓋。先以真機 PoC 驗證目標版本及隔離；失敗時明示限制，不改抓系統聲音。
- app 清單以 Windows AudioSession 的 `IAudioSessionControl2` PID 為主，同 PID 多 session 去重，顯示名稱及 PID、允許刷新；視窗只補標籤。尚未出聲可能不在清單；行程退出或 PID 重用須停止並要求重選。
- 函式庫：NAudio 與 Rust `wasapi` 有 process loopback 相關 API，但分別需要 .NET／Rust 原生橋接；實際版本與行為須驗證。PyAudioWPatch 文件證實裝置 loopback，per-process 支援**未查證**。首版直接封裝官方 API。
- 混音：同一原生 addon 取得兩路 WASAPI 封包的 QPC 時間戳（換算單位後），映射到共同 QPC 時間軸，在原生端緩衝對齊、降為 mono float、混音並重取樣為 16 kHz mono PCM，再經有界佇列送至推論程序。時間戳不可用或不可信時顯示並重新同步，驗證 process loopback 時間戳可靠性。
- 共同 QPC 避開 Chromium 與原生擷取之間的時鐘映射，但音訊裝置仍有各自取樣時鐘；量測相對漂移並緩慢調整重取樣比。缺資料補靜音、失步過大則提示並重新同步；單音源不等雙路對齊緩衝。
- 預設兩路增益各 0.5 後限峰，避免削波；建議戴耳機以減少喇叭聲回授。裝置中斷、權限失敗、佇列滿、靜音及目標退出均顯示狀態；靜音不等於失敗，也不推斷原因。

## 轉錄與輸出

- 使用者手動指定中文／日文／英文；保留自動偵測選項但不預設，避免短分段誤判。
- VAD 搭配片段長度上限，送至 utilityProcess 的單一有界推論佇列，以 whisper.cpp addon 執行 CPU 推論，顯示待確認／定稿與積壓；停止時排空尾段。佇列達上限停止並提示未處理範圍，不靜默丟音。
- 中文段落以 OpenCC 轉繁體，字幕與匯出一致；不對日文段落強行轉換，混語及詞彙轉換需實測。重疊說話不保證分離。
- 預設繁中介面、字幕視窗並手動匯出 txt／srt：字幕方便即看，匯出可留存但增加檔案管理。txt 僅存定稿；SRT 用共同音訊時間軸，防止時間倒退或重疊。寫檔失敗保留文字並提示。
- 模型安裝後與辨識期間不需網路；禁止把音訊或逐字稿送上雲端。模型首次下載只取得模型檔，不上傳錄音。

## 主案與原案比較

| 面向 | Electron + 原生擷取 + whisper.cpp（主案） | C# WPF + whisper.cpp（備案） |
|---|---|---|
| 開發量 | 需兩個 C++ addon、Electron 相容建置及 utilityProcess PCM 傳輸；原生端統一時間同步 | Windows 桌面 UI 與 WASAPI 整合；需 .NET 與原生模型綁定，同樣處理裝置同步 |
| 準確度 | 同 whisper.cpp 模型、量化及參數時預期接近 | 同模型預期接近；實際結果仍須驗證 |
| 延遲 | 原生 CPU 推論、PCM 傳輸與分段影響；未量測 | 原生 CPU 推論、綁定與分段影響；未量測 |
| 大小 | Electron runtime + addon + 獨立模型；實際大小未量測 | self-contained .NET + 原生庫 + 獨立模型；實際大小未量測 |
| CI | Windows 編譯 addon、合成 PCM、WAV 推論、封裝；實際音源須真機 | 同樣可編譯、測 WAV 與封裝；實際音源須真機 |

建議先做 Electron 可行性驗證，尤其是 app 行程樹、時鐘同步和 CPU 推論；若未達門檻再評估 WPF 備案。

## 三張圖

### 元件與資料流

```text
[麥克風 WASAPI capture] ───┐
                            ├→ [原生 addon：QPC 對齊／混音／16kHz mono]
[選定 PID process loopback] ┘                       ↓
                                     [VAD／有界 PCM 佇列]
                                     [utilityProcess: whisper.cpp addon]
                                                    ↓
                                [OpenCC → 字幕／定稿 → txt、srt]
[Electron main + preload] ← 安全 IPC → [renderer UI]
```

### 控制時序

```text
使用者         UI／main       原生音訊 addon     推論程序         輸出
  |--開啟、選音源／語言---------->|                 |               |
  |--開始------>|--權限／PID----->|                 |               |
  |             |                 |--對齊混音／16k PCM------------->|
  |             |                 |                 |--VAD／推論     |
  |             |                 |                 |--定稿-------->|
  |<-------------------------------字幕／狀態------------------------|
  |--停止------>|--停止擷取------>|--最後片段------>|--排空-------->|
  |             |<---------------------------完成，可匯出------------|
```

### 介面

```text
+-------------------------------------------------+
| 音源 [麥克風 / 指定 app / 混音 v]               |
| 麥克風 [裝置 v]    app [名稱 (PID) v] [刷新]    |
| 語言 [請選中文 / 日文 / 英文 / 自動 v]          |
| [開始] [停止]  狀態：收音中／積壓／錯誤         |
|-------------------------------------------------|
| 字幕：定稿文字……                                |
| [待確認] 辨識中的文字……                         |
|-------------------------------------------------|
| [匯出 txt] [匯出 srt]                           |
+-------------------------------------------------+
```

## CI 與真機驗收

- GitHub Actions `windows-latest`：固定 Node／Electron／依賴，編譯 x64 addon 與程式；測音訊格式、時間戳映射、漂移模擬、補靜音、佇列、尾段、OpenCC 與 SRT。
- 固定版本及校驗雜湊的模型和可公開 WAV，跑 whisper.cpp 原生 CPU 辨識，驗非空、關鍵詞與時間範圍；建置 Windows 發行包，檢查原生檔、模型配置及可行的啟動 smoke test。
- hosted runner 不保證音訊裝置或互動桌面；無法代替真實麥克風、正在出聲 app、長時間會議及 UI 驗收。
- 真機記錄 Windows build、CPU／RAM、裝置、Electron／addon／模型版本；準備耳機、麥克風及可播放不同語句的 app A、B。
- 僅麥克風：說話並讓 A、B 播放，確認自己的聲音可辨識、無其他來源滲入；避免聲學回授。
- 僅 app：A、B 同時播放不同句，選 A 確認只收到 A，再換 B；另測 Zoom／Teams 多行程及樹外音訊，記錄版本與限制。
- 混音：先各路單獨發聲、再同時發聲，確認兩路可辨識；持續至少 10 分鐘，量測相對漂移、削波及端到端延遲。重疊語音品質另記。
- 測停止尾段、重啟、靜音、PID 退出與重用、拔裝置、拒權限、缺模型、低版本、佇列滿；另測管理員 app 與受 DRM 保護音訊，失敗／靜音提示可能原因，不繞過保護。
- 在指定目標機及各語言至少 10 分鐘代表性單人標註音檔，驗句末至定稿 P95 ≤ 5 秒、連續 10 分鐘整體 CPU 平均 ≤ 80%（所有邏輯核心合計 100%）、每語言 CER ≤ 20%；CER 先統一標點、空白、繁簡。這是提案門檻，非實測保證；混語和重疊語音另記。
- 在乾淨 Windows x64 機器斷網，使用已備妥模型的包測啟動、三音源及匯出；記錄 CPU 指令集、記憶體、效能、SmartScreen 與錯誤。

## 打包與分發

- 發佈 Windows x64 安裝程式或可攜目錄；安裝入口可為 exe，但 Electron runtime、`.node` 原生 addon、相依 DLL／WASM 與模型構成完整發行包，**不宣稱只有單一 exe**。
- 固定 Electron ABI／Node-API 與架構，針對 Electron 重建 addon；原生 `.node`／DLL 放在 ASAR 外可載入的位置，打包後測實際載入、相依 DLL、CPU 指令集及無支援硬體提示。
- 預設首次下載模型至使用者資料目錄，顯示來源、大小與進度，驗證 SHA-256、支援重試；提供預放模型的離線包。缺模型或網路時明確提示，不轉用雲端。
- whisper.cpp 未量化 base 約 142 MiB、small 約 466 MiB，僅供量級參考；**所選量化模型檔、Electron 套件及安裝包大小未查證**，以 CI 產物與模型檔實測公布。
- 實際分發前逐項附授權聲明。未簽章或缺乏聲譽可能觸發 SmartScreen；Authenticode 可標示發行者但不保證無警告，先內部驗收再決定簽章。
- Electron 採 context isolation、sandbox 與最小 preload IPC；原生擷取與檔案功能不直接暴露給任意網頁。

## 實作拆單建議（不建立工單）

1. **可行性 PoC**：固定 Electron／模型版本，先驗證同一 C++ addon 的 WASAPI 麥克風及 process loopback、QPC 同步和 PCM 傳輸，並驗證 utilityProcess 中的 whisper.cpp 原生 CPU 推論。
   CI：addon 編譯、固定 WAV 推論；真機：Zoom／Teams 及 A/B 隔離、基本延遲與離線。失敗先回報，不偷換系統音源。
2. **音訊管線**：原生 addon 的裝置／PID 選擇、去重、QPC 對齊、16 kHz mono 混音、漂移與異常。
   CI：合成 PCM、時間軸、缺包及佇列；真機：三模式、長時間同步、目標退出及裝置錯誤。
3. **辨識與輸出**：VAD、utilityProcess／whisper.cpp addon、模型管理、語言指定、OpenCC、字幕及匯出。
   CI：固定 WAV、尾段、文字轉換與 SRT；真機：中日英依上述品質／延遲／CPU 門檻驗收。
4. **發佈**：打包原生相依、模型下載／離線包、第三方授權。
   CI：win-x64 包與內容檢查；真機：乾淨機離線啟動、實際 addon 載入及 SmartScreen 記錄。

## 待決

- **方案**：Electron 主案／C# WPF 備案；建議 Electron 主案，先完成 PoC 再確認可交付性。
- **輸出形式**：字幕／文字檔／字幕加手動匯出；建議字幕加 txt、srt 匯出。
- **驗收門檻與目標機**：採上述 CER、P95、CPU 提案／調整數值；建議採上述數值，並指定實際目標機。

## 查證來源

- Chrome 139 on-device Web Speech：https://developer.chrome.com/blog/new-in-chrome-139
- MDN 本機辨識、下載及離線：https://developer.mozilla.org/en-US/docs/Web/API/Web_Speech_API/Using_the_Web_Speech_API
- W3C Web Speech API 草案：https://webaudio.github.io/web-speech-api/
- Electron 原始碼（on-device stub）：https://github.com/electron/electron/blob/main/shell/browser/electron_browser_client.cc
- Electron Web Speech issue：https://github.com/electron/electron/issues/46143
- Electron desktopCapturer：https://www.electronjs.org/docs/latest/api/desktop-capturer
- Microsoft per-process loopback 與 build：https://learn.microsoft.com/en-us/samples/microsoft/windows-classic-samples/applicationloopbackaudio-sample/
- Transformers.js、ONNX、WebGPU：https://huggingface.co/docs/transformers.js/guides/webgpu
- Whisper 模型與授權：https://github.com/openai/whisper ；https://github.com/ggml-org/whisper.cpp
- OpenCC：https://github.com/BYVoid/OpenCC
- Windows 語音：https://learn.microsoft.com/en-us/windows/uwp/ui-input/speech-recognition
- Azure 語言：https://learn.microsoft.com/en-us/azure/ai-services/speech-service/language-support?tabs=stt
- OpenAI STT：https://platform.openai.com/docs/guides/speech-to-text
- Electron ASAR：https://www.electronjs.org/docs/latest/tutorial/asar-archives
- SmartScreen：https://learn.microsoft.com/en-us/windows/security/operating-system-security/virus-and-threat-protection/microsoft-defender-smartscreen/
