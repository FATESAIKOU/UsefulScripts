# Windows STT 設計提案（#30）

此文件是設計提案，待決事項尚未拍板；不含實作。
目標：Windows 執行程式，可選麥克風、單一指定 app 或兩者混音，辨識中／日／英。
建議首版：Windows 11 x64、C#/.NET WPF、WASAPI、whisper.cpp 多語模型，CPU 可用。
最低 API 門檻是 Windows 10 build 20348；實際支援範圍仍須依相依套件與真機驗證。

## 擷取與混音

- 麥克風：WASAPI capture，選定或預設 capture endpoint，`IAudioClient`／`IAudioCaptureClient`；處理隱私權限、裝置拔除及預設裝置變更。
- 單一 app：`ActivateAudioInterfaceAsync` 搭配 `AUDIOCLIENT_ACTIVATION_PARAMS` 的 `AUDIOCLIENT_ACTIVATION_TYPE_PROCESS_LOOPBACK`，填入目標 PID，使用 `PROCESS_LOOPBACK_MODE_INCLUDE_TARGET_PROCESS_TREE`。最低 Windows 10 build **20348**；不支援時明確提示，不能靜默改成全系統 loopback。
- `EXCLUDE_TARGET_PROCESS_TREE` 是排除該行程樹後擷取其他聲音，與需求不符。include 也包含子行程，無法保證只包含 UI 上概念的一個 app：瀏覽器、共用音訊服務、既存或獨立行程可能不在樹內；需真機驗證並說明限制。
- app 清單以 AudioSession 的 `IAudioSessionControl2` PID 為主，同 PID 多 session 去重；以行程名稱及 PID 顯示，可見視窗僅補充標籤，支援刷新。尚未出聲的 app 可能不在清單；多行程及跨行程樹的涵蓋率**未查證**。目標結束或 PID 重用時停止並要求重選，不能自動轉到其他 app。
- app 尚未出聲可收到靜音；停止播放不代表擷取失敗。權限、裝置或啟動失敗要顯示原因；管理員權限 app 或 DRM 受保護音訊若無法擷取，提示可能受權限或保護限制，不擅自提權或繞過保護。靜音可能有多種原因，不可斷言原因。
- 混音：各自擷取，將多聲道降成 mono，轉 float PCM，分別重取樣到 16 kHz；以 WASAPI 封包時間戳映射共同單調時鐘，放入有界緩衝對齊；延後一路以吸收啟動及封包抖動，缺資料補靜音並記錄中斷。僅麥克風或僅 app 時不加兩路對齊等待緩衝。
- 長時間依時間戳估算兩路相對時脈漂移，緩慢調整重取樣比例，避免逐步錯位；失步過大時重新同步並顯示狀態。兩路各預設增益 0.5 相加，再限制峰值避免削波；耳機可降低喇叭聲重複進入麥克風的回音。同步容差、演算法和體感延遲須真機量測。

| 函式庫 | 音訊能力 | per-process loopback |
|---|---|---|
| NAudio（C#） | WASAPI 擷取、轉格式 | 主分支 `WasapiRecorder` 已有 process loopback；正式套件版本與穩定 API **未查證**，不符合時以 P/Invoke 實作官方 API |
| Rust `wasapi` | WASAPI 擷取 | 有 `new_application_loopback_client`；其 `include_tree=false` 文件與 Windows exclude 定義有歧義，實際行為須查原始碼及真機驗證 |
| PyAudioWPatch | WASAPI 裝置 loopback | 文件僅證實裝置 loopback；per-process 支援**未查證**，不能據此承諾 |

## STT 引擎比較

延遲為相對特性，不是保證值；語言支援不等於混語、方言或專有名詞辨識品質保證。

| 引擎 | 中／日／英 | 模式 | 延遲 | 成本 | GPU 必要 | 離線 |
|---|---|---|---|---|---|---|
| whisper.cpp 多語 | 是 | 分段；滑動視窗可近即時 | 視分段與 CPU，可能數秒以上 | 軟體免費，運算及儲存成本 | 否 | 是，模型預先備妥 |
| faster-whisper 多語 | 是 | 分段，可自行做近即時 | 視分段與硬體；實測未查證 | 軟體免費，運算及儲存成本 | 否 | 是，模型預先備妥 |
| Azure Speech | 是，依 locale | 串流即時、分段 | 網路與服務決定；實測未查證 | 雲端按方案／用量計價 | 否 | 雲端模式否 |
| OpenAI transcription | 是 | 檔案分段或 Realtime 串流 | 網路與服務決定；實測未查證 | API 按模型及用量計價 | 否 | 否 |

建議 whisper.cpp 多語 `base` 起步：本機處理、免 GPU、無持續 API 費，與 .NET 可透過原生綁定整合；以待決的品質門檻驗收；若任一語言的字元錯誤率超標，改測 `small`，只有同時達到品質、延遲及 CPU 門檻才建議切換。
短分段語言自動偵測容易誤判；已知語言時優先手動指定中／日／英，自動偵測為可選。
這不是原生逐字即時引擎：使用 VAD／固定上限切段，顯示待確認與定稿狀態；停止時排空最後一段。
是否達到可接受的延遲和中日英品質，需要以目標設備及代表性音檔驗收；混音重疊說話可能無法分離。
推論排程採單一有界佇列：若推論落後，顯示積壓與延遲，達上限時停止並明示未處理範圍，避免靜默丟音。

Windows 內建 `Windows.Media.SpeechRecognition` 暫不納入首版：自由聽寫須啟用線上語音服務，語言及語言包受系統設定限制；不符合此處優先離線、跨中日英的方向。離線文法約束與任意逐字稿的適用性仍須實測。

## 輸出形式

| 選項 | 優點 | 缺點 |
|---|---|---|
| 即時字幕視窗 | 可立即閱讀、無需管理檔案 | 關閉後可能無紀錄；視窗佔空間 |
| txt／srt 檔 | 可留存；SRT 可供播放器配時 | 寫檔需指定路徑；時間戳及隱私需管理 |
| 字幕＋可選匯出 | 同時觀看及保留 | UI 與測試範圍增加 |

建議字幕＋手動匯出 txt／srt；實際輸出形式交待決。SRT 用音訊共同時間軸、定稿段落產生，避免重疊與時間倒退；txt 僅存定稿文字。檔案錯誤應提示且保留尚未匯出的文字。

## 三張圖

### 實體：元件與資料流

```text
[麥克風 WASAPI] ─┐
                  ├→ [格式轉換／時間對齊／混音] → [VAD／切段]
[選定 PID loopback]┘                              ↓
                                    [有界佇列 → whisper.cpp]
                                                  ↓
                                      [字幕／定稿 → txt、srt]
             [WPF 控制介面] → 選來源、啟停、狀態與錯誤
```

### 控制時序

```text
使用者        UI         擷取／混音       STT        輸出
  |--開啟---->|               |             |            |
  |--選音源、app、開始------->|             |            |
  |           |--啟動-------->|             |            |
  |           |               |--音訊切段-->|            |
  |           |               |             |--文字----->|
  |<------------------------------字幕／狀態-------------|
  |--停止---->|--停止擷取---->|--最後音訊-->|--排空----->|
  |           |<-------------結束與可匯出----------------|
```

### 介面

```text
+------------------------------------------------+
| 音源 [麥克風 / 指定 app / 混音 v]             |
| 麥克風 [預設裝置 v]  app [名稱 (PID) v] [刷新] |
| 語言 [請選擇：中文 / 日文 / 英文 / 自動 v]     |
| [開始] [停止]  狀態：錄音中 / 延遲 / 錯誤      |
|------------------------------------------------|
| 字幕：                                          |
| 已確認的文字……                                  |
| [待確認] 辨識中的文字……                         |
|------------------------------------------------|
| [匯出 txt] [匯出 srt]                           |
+------------------------------------------------+
```

## CI、真機驗收

- GitHub Actions `windows-latest` 可還原依賴、編譯、執行無裝置的單元測試，驗證混音增益、補靜音、時間戳、漂移、分段與 SRT。
- 以可公開使用的固定 WAV 和固定模型版本做 CPU 管線測試：檢查輸出非空、關鍵詞及時間範圍，不要求逐字完全一致；模型快取並校驗雜湊。
- CI 發佈 win-x64、檢查封裝內容與啟動 smoke test；桌面 UI 自動化／實際音訊設備不假定可用。`windows-latest` 映像會變動，固定版本的需求另行決定。
- hosted runner 不保證有可用音訊裝置或互動桌面；per-app 實測還需正在出聲的目標 app。因此不能以 CI 通過當作實際擷取成功。
- 真機：記錄 Windows build、CPU、裝置、模型版本；接麥克風及耳機，準備會分別播放可區分語句的 app A、B。
- 僅麥克風：說測試句，確認字幕有自己的聲音，A／B 聲音不應進入（避免聲學回授）。
- 僅 app：選 A，讓 A、B 同時播放不同句子；確認只有 A 內容，切選 B 重測；涵蓋多行程 app 並記錄限制。
- 混音：同時說話及播放 A，確認兩路均可辨識；分別單獨發聲驗證來源，長時間運行量測漂移、削波及延遲。
- 驗證停止尾段、重新開始、靜音、目標退出、裝置拔除、拒絕權限、缺模型和不支援版本的提示；匯出檔內容及 SRT 時間正確。
- 分別測試目標 app 以管理員身分執行及受 DRM 保護音訊；記錄可否擷取，失敗或持續靜音時顯示可能原因，不聲稱必然受阻。
- 乾淨 Windows x64 機器離線啟動已備模型的發佈包，記錄 CPU 指令集、首次啟動、模型載入、資源與警告；依待決門檻量測品質及延遲。

## 打包與分發

- .NET `win-x64` self-contained single-file 發佈；WPF 與 whisper.cpp 原生 DLL 的實際封裝及載入須驗證。預設原生 DLL 可能留在 exe 旁；設定 `IncludeNativeLibrariesForSelfExtract=true` 將原生庫納入並於啟動時解壓，仍須確認綁定套件的實際資產。模型獨立放置，不把執行程式等同整個離線套件。
- 確認 whisper.cpp 的 C# 綁定及原生二進位與目標 CPU 指令集（如 AVX2）相容；提供相容版本或明確提示不支援。最低指令集與 fallback **未查證**，須在不同 CPU 真機驗收。
- 建議首次下載多語 `base` 至使用者資料目錄：明示大小、來源，支援重試及 SHA-256 校驗；亦提供可事先放入模型的離線包。下載不完整或無網路時清楚提示。
- 參考 whisper.cpp 非量化模型：base 約 142 MiB、small 約 466 MiB；模型版本及量化會改變大小。exe 本身含 .NET runtime、UI 和原生庫的大小**未查證**，以實際 CI 產物量測，不把估計當承諾。
- 下載的未簽章或尚無聲譽程式可能觸發 SmartScreen；Authenticode 簽章可標示發行者，但不保證免警告。Smart App Control 亦可能阻擋未簽章程式；簽章成本和發行流程待決。

## 實作拆單建議（不在此建立工單）

1. 擷取雛形：第一步確認正式 NAudio 套件版本的 process loopback API 可用並真機驗證；不可用即拍板改用 P/Invoke。接著完成裝置選擇、PID 樹擷取及例外處理。
   CI：介面及狀態轉換測試、建置；真機：三音源各可收音，A/B 隔離、PID 結束與權限錯誤。
2. 音訊管線：格式轉換、混音、對齊、漂移及有界緩衝。
   CI：合成 PCM 驗增益、長時漂移、缺包與溢位；真機：混音、長時間同步及回音情形。
3. 辨識：封裝 whisper.cpp、模型管理、分段及佇列。
   CI：固定 WAV／模型辨識、尾段和錯誤測試；真機：中日英品質、延遲、CPU 及積壓。
4. UI 與輸出：音源選擇、狀態、字幕和選定的匯出形式。
   CI：狀態及 txt/SRT 內容時間測試；真機：完整啟停、異常提示、操作與輸出。
5. 發佈：single-file、自解壓原生庫、模型離線配置與說明。
   CI：win-x64 打包及產物檢查；真機：乾淨環境安裝／離線啟動、簽章及 SmartScreen 記錄。

## 待決

- 輸出：字幕／txt 或 srt／兩者；**建議字幕＋手動匯出 txt、srt**。
- 引擎：本機 whisper.cpp／faster-whisper／Azure／OpenAI；**建議本機 whisper.cpp base 多語**，雲端後續再考慮。
- 技術棧：C# WPF＋WASAPI／Rust 桌面程式／Python；**建議 C# WPF**，Windows 整合直接；NAudio 版本可行性須先驗證。
- 介面語言：繁中／日文／英文／多語切換；**建議繁中首版**。
- 作業系統：build 20348 以上廣泛支援／Windows 11 x64 先行；**建議 Windows 11 x64 先行**，API 版本不等於已測支援。
- 模型：隨包附帶／首次下載＋離線包；**建議後者**。
- 中文輸出轉換：保留模型原文／使用 OpenCC 轉繁體；**建議轉繁體**，僅對中文段落處理，字幕與匯出一致；混語判別與轉換字詞正確性須驗證。
- 驗收門檻：嚴格／寬鬆／自訂；**建議**在指定目標機、代表性中／日／英各至少 10 分鐘標註音檔及穩定單人語音下，句末到定稿端到端延遲 P95 ≤ 5 秒，連續運行 10 分鐘的整體 CPU 平均 ≤ 80%（全部邏輯核心合計為 100%），各語言字元錯誤率 CER ≤ 20%。計算 CER 前統一標點、空白及繁簡；記錄設備與方法，這是提案而非實測保證，混語及重疊語音另行記錄。
- 分發：未簽章／購買並使用簽章；**建議先內部驗收，再評估簽章**。

## 查證來源

- Microsoft process loopback 範例及最低 build：https://learn.microsoft.com/en-us/samples/microsoft/windows-classic-samples/applicationloopbackaudio-sample/
- Microsoft process loopback 參數：https://learn.microsoft.com/en-us/windows/win32/api/audioclientactivationparams/ns-audioclientactivationparams-audioclient_process_loopback_params
- NAudio 主分支：https://github.com/naudio/NAudio/blob/main/src/NAudio.Wasapi/WasapiRecorder.cs
- Rust wasapi：https://docs.rs/wasapi/latest/wasapi/struct.AudioClient.html
- PyAudioWPatch：https://pypi.org/project/PyAudioWPatch/
- whisper.cpp（模型與執行）：https://github.com/ggml-org/whisper.cpp
- faster-whisper：https://github.com/SYSTRAN/faster-whisper
- Azure 語言：https://learn.microsoft.com/en-us/azure/ai-services/speech-service/language-support?tabs=stt
- OpenAI STT：https://platform.openai.com/docs/guides/speech-to-text
- .NET 單檔與原生庫：https://learn.microsoft.com/en-us/dotnet/core/deploying/single-file/overview
- Actions 映像：https://github.com/actions/runner-images
- SmartScreen：https://learn.microsoft.com/en-us/windows/security/operating-system-security/virus-and-threat-protection/microsoft-defender-smartscreen/

- Windows 語音辨識及線上聽寫：https://learn.microsoft.com/en-us/windows/uwp/ui-input/speech-recognition
- OpenCC 繁簡轉換：https://github.com/BYVoid/OpenCC
