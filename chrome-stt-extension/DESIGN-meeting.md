# Chrome 本機語音轉文字擴張：會議支援工具設計（#68）

本文件為 `FATESAIKOU/UsefulScripts#68` 的架構設計文件，說明如何在**修訂 [DESIGN.md](./DESIGN.md) 網路原則**、並保留「音訊本機辨識、零建置、MV3 獨立分頁」的基礎上，將「ローカル文字起こし」擴張為**字幕辨識＋AI 會議支援**（論點管理、背景／目的／議論條件整理、行動提案與離題導正提示）工具。

> **階段說明**：本設計已完成本人 2026-12-20 裁定（改採方案 A：擴充直連供應商，版面選定 C2），供實作拆單（`d1` → `d2a` → `d2b` → `d3a` → `d3b` → `d3c`；其中 `d3a` 依賴 `d2b`、`d3b` 依賴 `d2a`＋`d3a`）依循。UI 版面以 `b68-ux` branch 的 [`chrome-stt-extension/prototype-meeting-C2.html`](./prototype-meeting-C2.html)（**C2**）為準，本文件不再寫死版面幾何配置，僅定義功能、互動狀態與資料模型。

---

## 0. 設計範圍與原則調整

1. **字幕辨識維持不變**：沿用 `DESIGN.md` 的三音源（マイク／PCの音声／マイク＋PCの音声）、`SpeechRecognition`（`processLocally = true`，只支援 `ja-JP` 與 `en-US`）、`activeMs` 時間戳與 `.txt` 匯出。
2. **原則修訂（聲音留本機、僅逐字稿文字與會議脈絡可控送出；本人已同意，2026-12-20）**：
   - 既有原則：「辨識時的音訊與文字絕不外傳，擴充本身不申請任何網路權限」（本人 2026-12-05 同意）。
   - 修訂後原則：**「音訊依 [DESIGN.md §3](./DESIGN.md) `processLocally`／`available`／`install` 實測結果留在本機，不外傳（實測結果尚未驗證，見 §11.3）；唯有在 AI 支援開關開啟時，已辨識之逐字稿文字與會議脈絡（滾動摘要、論點結構、開場目的與背景）才會送往使用者設定之白名單內供應商端點（付費分級未驗，見 §11.3；目前預設為 Ollama Cloud `https://ollama.com/api`）」**（**已同意，2026-12-20**，詳見 §11.2）。
   - **CSP 新增與對齊說明**：[DESIGN.md §1](./DESIGN.md) 原列可選強化 `content_security_policy.extension_pages` 含 `connect-src 'none'`，現況 `manifest.json` 尚未設定 `content_security_policy`。因採**方案 A（擴充直連發起 `fetch`）**，本案於 `manifest.json` **新增 `content_security_policy.extension_pages`**，完整字串為 **`"script-src 'self'; object-src 'self'; connect-src 'self' https://ollama.com"`**（僅允許本機腳本與連線至 `https://ollama.com`）。
   - **明確禁止與資料等級**：會議逐字稿一律視為真實資料（`data=real`）。**不使用任何免費模型**（如 `agnes free` 等備選均不做）；**免費模型不得出現在 UI 預設白名單**，亦不使用個人 Claude 訂閱權限作為 API。由擴充端 **fail-closed 模型 ID 白名單**與設定頁明確警語控管（白名單外之模型字串一律拒絕；白名單內模型之付費分級未驗，見 §11.3）。
3. **開關、狀態指示與 Prototype 參考**：
   - 提供獨立的「AI 支援」開關（預設關閉；受 `chrome.storage.local` 內啟用閘門旗標 `aiEnabledGate`（預設 `false`＝不可啟用）控管，須完成 [DESIGN.md §3](./DESIGN.md) 音訊不外傳實測通過並透過 PR 翻轉閘門、使用者授權 `optional_host_permissions` 與金鑰設定後，才允許啟用並發送文字）。
   - 介面需有明確的傳送狀態指示燈與文字標籤（如 `AI 待機`／`AI 送信中`／`AI 停止中`／`AI エラー`／未設定金鑰或未授權提示），讓使用者隨時看得出來文字是否正在外傳。
   - **Prototype 說明**：版面已選定 **C2**，實作依 `b68-ux` branch 的 `chrome-stt-extension/prototype-meeting-C2.html` 為準（本文件不再描述版面幾何）。
4. **已知限制（無說話者區分）**：
   - **本機 `SpeechRecognition` 分不出說話者，字幕與逐字稿不標說話者；AI 的論點與提案不得依賴說話者身分；若日後要區分說話者需另設方案**。

---

## 1. AI 從哪裡來（設計要回答 #1）

依本人 2026-12-20 裁定，**AI 來源採用方案 A：擴充直連供應商**。**不做 Mac helper、不做 Native Messaging、不經 LLMGateway、不進行 Mac 名冊登記**，亦不另開 `c-helper` 工單。

### 1.1 方案 A 規格（擴充直連 Ollama Cloud）

- **供應商與端點（未驗）**：先採用 **Ollama Cloud** 的 DeepSeek 系列模型。
  - 直連端點與認證寫法：`https://ollama.com/api`（例：`POST https://ollama.com/api/chat`，標頭帶 `Authorization: Bearer <key>`；來源：Ollama 官方 docs [https://docs.ollama.com/cloud](https://docs.ollama.com/cloud) 與 [https://docs.ollama.com/api/authentication](https://docs.ollama.com/api/authentication) ，查證日 2026-12-20，**未驗**）。
- **官方雲端模型、fail-closed 白名單與預設分層（查證日 2026-12-20，未驗）**：
  - 預設模型 ID 白名單僅允許：`deepseek-v4.1-flash`、`deepseek-v4-pro`（來源：Ollama 官方 cloud library 頁 [https://ollama.com/search?c=cloud](https://ollama.com/search?c=cloud) 與官方 docs [https://docs.ollama.com/cloud](https://docs.ollama.com/cloud) ，查證日 2026-12-20；**官方 library 列為雲端型號；是否屬訂閱付費層尚未逐一驗證，見 §11.3**）。
  - **Fail-closed 判定規則**：擴充端（含 JSON 匯入驗證與設定頁切換）只允許白名單內的具體模型 ID；**白名單以外的任何 `model` 字串一律拒絕**（不因未知型號而放行），免費模型亦不得出現在 UI 預設白名單。本人已確認走 Ollama Cloud 訂閱，真實資料不走免費模型；模型付費分級須於 `d2a`／`d2b` 驗收前完成確認（見 §11.3）。
  - 預設分層用途：
    - **10 秒離題檢查（輕量節奏）**：預設 `deepseek-v4.1-flash`（官方頁面標示 vision／tools／thinking、最新且定位偏快速，適合作為每 10 秒低延遲二元分類＋一句短話術之預設；實際延遲與付費分級待實測，**未驗**）。
    - **1 分鐘論點整理、切換論點審視與三按鈕互動（主力節奏）**：預設 `deepseek-v4-pro`（官方頁面標示 tools／thinking，適合作為複雜論點整併與提案之預設；實際輸出品質、延遲與付費分級待實測，**未驗**）。
- **權限策略與 CSP**：
  - 採用 **`optional_host_permissions`**：`["https://ollama.com/*"]`。未開啟 AI 支援或未由使用者於設定頁透過使用者手勢呼叫 `chrome.permissions.request({ origins: ['https://ollama.com/*'] })` 授權前，不申請網路權限且不發起任何對外連線。
  - **CSP 新增**：現況 `manifest.json` 尚未設定 `content_security_policy`（[DESIGN.md §1](./DESIGN.md) 原列 `connect-src 'none'` 僅為未採用的可選強化）。本擴充於 `manifest.json` 新增 `content_security_policy.extension_pages`，完整字串為 **`"script-src 'self'; object-src 'self'; connect-src 'self' https://ollama.com"`**（僅允許本機腳本與連線至 `https://ollama.com`）。
- **CORS 與 `chrome-extension` Origin 風險（未驗）**：
  - Ollama Cloud 官方文件未提及 CORS 與 `chrome-extension://<id>` Origin 的回應標頭行為（**未驗**）；實作以 `optional_host_permissions`（`https://ollama.com/*`）處理並須於實機實測驗證（理論上 MV3 擴充頁面取得 host permission 後發起 `fetch` 可繞過標準瀏覽器 CORS 預檢限制，但若伺服器端主動拒絕特定 `Origin` 標頭仍可能回傳錯誤，須實測確認）。

### 1.2 已捨棄方案與理由（記錄）

- **原方案 B（擴充經 LLMGateway 代打 API）**：已作廢。LLMGateway 僅負責憑證選管、核發與冷卻記錄，不是推論代轉閘道，且憑證值不得進入擴充可見處。
- **原方案 C（Mac 本機 helper 經 Native Messaging）與更早的回送埠常駐方案**：已於 2026-12-20 依本人裁定捨棄。為消除本機安裝門檻、Mac 名冊登記前置與 Native Host 維護成本，改採零本機依賴的方案 A 直連供應商。

---

## 2. 金鑰與憑證管理（設計要回答 #2）

本 repo 為**公開倉庫**，絕對禁止任何真實 API Key、憑證值、私人網域、內部位址、內部主機名或機器 IP 進入程式碼、設定檔、文件或測試範例；所有範例一律使用 `<key>` 等佔位符。

### 2.1 免手貼匯入流程（PMO 代填、值不經過 AI）

為避免使用者手動複製貼上金鑰，金鑰由 PMO 從本人的密碼檔代填，且**金鑰值不經過 AI**：

1. **擴充設定頁「從檔案匯入」**：
   - 設定頁提供檔案選擇器（`<input type="file" accept="application/json">`），讀取本機 JSON 匯入檔，格式例如：
     ```json
     {
       "provider": "ollama-cloud",
       "apiKey": "<key>",
       "model": {
         "fast": "deepseek-v4.1-flash",
         "main": "deepseek-v4-pro"
       }
     }
     ```
   - 讀入並驗證欄位（檢查 `apiKey` 非空且長度合理、`provider` 為 `"ollama-cloud"`，且 `model.fast`／`model.main` **必須命中 fail-closed 模型 ID 白名單**；白名單外之模型字串一律拒絕，包含匯入檔與設定頁切換；白名單內模型之付費分級未驗，見 §11.3）後，**僅寫入 `chrome.storage.local`**，不保存檔案內容於 `chrome.storage.local` 以外。
   - **遮罩與防外洩**：設定頁與任何 UI **不回顯完整金鑰、不寫入 `console.log`／錯誤訊息**；畫面僅顯示**長度與末 4 碼遮罩**（例如：`設定済み（長さ: 64 / 末尾: ****abcd）`）。
2. **「安裝／填入腳本」交接與刪除流程（由 PMO 於本人機器執行，不由 AI 或隊員處理）**：
   - **權責與位置**：由 PMO 在本人機器上以腳本將值寫成 `0600` 權限之暫存匯入檔（**Windows 無 `0600` 權限機制，改用僅限本人帳號存取之使用者專屬目錄**）；**本設計不支援不落地直接寫入 `chrome.storage.local`**。使用者於設定頁完成匯入後，畫面明確提示「匯入成功，請立即刪除暫存檔」，要求使用者確認並由使用者手動刪除該暫存檔。**該腳本不在本 repo 內、不由隊員或 AI 接觸或執行，並另開一張工單追蹤**（見 §10）。
   - **不碰內容原則**：腳本只驗證金鑰存在與長度非零，不印出、不寫 log、不將金鑰值送入任何 AI 或測試輸出，亦不在任何工單或程式中寫死私人路徑或機器位址。
   - **工單註記**：會接觸本人密碼檔者為 **PMO 的本機操作流程**，並非本 repo 內程式；另開之腳本工單上須註明會碰密碼檔（層級 `d`，狀態由 PMO 定）。

### 2.2 儲存風險揭露與一鍵清除

- **已知風險（本人已接受方案 A，仍須如實列明）**：`chrome.storage.local` 儲存於 Chrome 使用者 profile 目錄下，**本身未加密**；同一 OS 使用者帳號下的其他本機程序理論上可讀取該儲存區內容。
- **控管與一鍵清除**：
  - 設定頁提供**「一鍵清除金鑰」按鈕**，點擊後立即從 `chrome.storage.local` 移除 `apiKey` 並將 AI 支援開關切回關閉狀態。
  - 設定頁明確標示「僅限使用白名單內模型（付費分級未驗，見 §11.3）、會議逐字稿屬於真實資料」警語，並以 **fail-closed 模型 ID 白名單**過濾與拒絕非白名單模型（嚴禁免費模型）。

---

## 3. 一小時會議的呼叫次數、Token 與費用估算（設計要回答 #3）

### 3.1 計算假設（明確列出）

- **會議時長**：60 分鐘。
- **有效發言比例**：80%（即 48 分鐘有新發言，12 分鐘因靜音、思考或簡報切換而無新定稿發言——依規則「沒有新發言不呼叫」跳過）。
- **逐字稿產出速率**：約 **150–250 tokens / 分鐘**（對應日文約 200–350 字/分，或英文約 120–180 詞/分）。1 小時總逐字稿約 **9,000–15,000 tokens**。
- **模型分級（白名單內模型，付費分級未驗，見 §11.3；嚴禁免費模型）**：
  - **輕量模型（Fast，預設 `deepseek-v4.1-flash`）**：用於「每 10 秒離題判斷」，選用 Ollama Cloud 白名單內最新且較快的模型（付費分級未驗，見 §11.3；設定可改；目前以 `deepseek-v4.1-flash` 作為低延遲二元分類＋一句短話術的預設選擇，實際延遲待實測）。
    - **延遲目標（估計，未量測）**：TTFB < 800 ms、端到端完成 < 1.5–2.0 秒（確保離題提示能在下一輪 10 秒週期前出現，且不阻塞 UI）。
  - **主力模型（Main，預設 `deepseek-v4-pro`）**：用於「每 1 分鐘論點整理」、「切換論點審視」與「三個按鈕（深入／拓展／收斂）」，需具備穩定的 JSON 結構化輸出與多論點摘要能力（設定可改；目前以 `deepseek-v4-pro` 作為預設選擇，實際輸出品質與延遲待實測）。
    - **延遲目標（估計，未量測）**：1 分鐘整理 < 4–6 秒；切換論點審視 < 6–8 秒；按鈕互動 < 3–5 秒。

### 3.2 各節奏呼叫次數與 Token 算式

1. **節奏①：每 10 秒離題判斷（輕量模型）**
   - 觸發來源：每 10 秒週期檢查，**只管離題判斷**（不負責偵測論點切換）。
   - 次數計算：最大次數 $60 \times 6 = 360$ 次；扣除無新發言（約 20%）$= 360 \times 0.8 =$ **288 次**（統一以 **288 次**計）。
   - 單次輸入：系統提示（~200 tokens）＋ 當前論點摘要（目的 1 條＋條件 5 條，~180 tokens）＋ 最近 30–60 秒原文（~120–220 tokens）$\approx$ **500–600 input tokens**。
   - 單次輸出：精簡 JSON（`offTopic`, `reason`, `suggestedLine`）$\approx$ **60–100 output tokens**。
   - 1 小時小計（以 288 次計）：
     - Input：$288 \times (500 \text{–} 600) = \mathbf{144,000 \text{–} 172,800\text{ tokens}}$
     - Output：$288 \times (60 \text{–} 100) = \mathbf{17,280 \text{–} 28,800\text{ tokens}}$

2. **節奏②：每 1 分鐘論點整理（主力模型）**
   - 次數計算：$60 \times 0.8 = 48$，取 **50** 為保守整數（以下費用與 token 估算表統一以 **50 次**計）。
   - 單次輸入：系統提示（~300 tokens）＋ 滾動摘要（~500–700 tokens）＋ 當前論點狀態（背景 5／目的 1／條件 5，~350 tokens）＋ 最近 2 分鐘原文（~300–500 tokens）$\approx$ **1,450–1,850 input tokens**。
   - 單次輸出：更新後論點結構＋話題切換旗標（`topicSwitch`）＋ AI 提案 $\approx$ **300–500 output tokens**。
   - 1 小時小計（以 50 次計）：
     - Input：$50 \times (1,450 \text{–} 1,850) = \mathbf{72,500 \text{–} 92,500\text{ tokens}}$
     - Output：$50 \times (300 \text{–} 500) = \mathbf{15,000 \text{–} 25,000\text{ tokens}}$

3. **節奏③：切換論點審視（主力模型）**
   - 觸發來源與次數：由**節奏②（1 分鐘整理）**輸出 `topicSwitch.detected = true` 時觸發（見 §7.1）；假設 1 小時切換論點 **4–6 次**（以 **5 次**計）。
   - 單次輸入：系統提示（~350 tokens）＋ 全體論點列表（隨會議增長，平均 ~1,000–1,800 tokens）＋ 滾動摘要（~700 tokens）＋ 最近原文（~350 tokens）$\approx$ **2,400–3,200 input tokens**。
   - 單次輸出：全體論點重寫／合併／更新結果 $\approx$ **500–800 output tokens**。
   - 1 小時小計（以 5 次計）：
     - Input：$5 \times (2,400 \text{–} 3,200) = \mathbf{12,000 \text{–} 16,000\text{ tokens}}$
     - Output：$5 \times (500 \text{–} 800) = \mathbf{2,500 \text{–} 4,000\text{ tokens}}$

4. **互動④：三個按鈕（深入／拓展／收斂，主力模型）**
   - 觸發次數：假設 1 小時手動點擊 **6 次**。
   - 單次輸入：~1,500 tokens；單次輸出：~250 tokens。
   - 1 小時小計：Input $= 6 \times 1,500 = \mathbf{9,000\text{ tokens}}$，Output $= 6 \times 250 = \mathbf{1,500\text{ tokens}}$。

### 3.3 合計、Token 算式與 Ollama Cloud 額度說明

- **總呼叫次數**：$288 + 50 + 5 + 6 =$ **349 次／小時**（依無新發言與切換頻率約 **346–350 次／小時**，其中約 83% 為 10 秒輕量檢查）。
- **輕量模型（預設 `deepseek-v4.1-flash`，288 次）**：
  - **Input**：$288 \times (500 \text{–} 600) =$ **`144,000 – 172,800 tokens`**
  - **Output**：$288 \times (60 \text{–} 100) =$ **`17,280 – 28,800 tokens`**
- **主力模型（預設 `deepseek-v4-pro`，50 + 5 + 6 = 61 次）**：
  - **Input**：$(72,500\text{–}92,500) + (12,000\text{–}16,000) + 9,000 =$ **`93,500 – 117,500 tokens`**
  - **Output**：$(15,000\text{–}25,000) + (2,500\text{–}4,000) + 1,500 =$ **`19,000 – 30,500 tokens`**
- **1 小時總 Token 估算結論**：
  - **總 Input**：$(144,000\text{–}172,800) + (93,500\text{–}117,500) =$ **`237,500 – 290,300 tokens / 小時`**
  - **總 Output**：$(17,280\text{–}28,800) + (19,000\text{–}30,500) =$ **`36,280 – 59,300 tokens / 小時`**
- **費用／額度計法（方案 A：直連 Ollama Cloud）**：
  - DeepSeek 雲端於此通道之實際按量單價不明，且 Ollama Cloud 採訂閱制——**走 Ollama Cloud 訂閱額度，計費與週額度上限未驗**。
  - 上述 1 小時呼叫次數（**349 次／小時**）與 Token 量級（Input **`237,500 – 290,300 tokens`**、Output **`36,280 – 59,300 tokens`**）供後續實測訂閱額度消耗與觸發 429 節流邊界時作為基準算式；若未來切換至其他按量計費供應商，則以該供應商官方單價乘以上述 token 算式重算。

---

## 4. 逐字稿變長的給法：滾動摘要＋最近原文（設計要回答 #4）

為避免會議超過 15–30 分鐘後單次請求 token 線性膨脹、導致延遲飆高與費用失控，採用**「滾動摘要（Rolling Summary）＋ 固定時間/Token 滑動視窗（Recent Verbatim Window）」**機制。

### 4.1 視窗大小與給法

- **10 秒離題判斷**：**不帶滾動摘要**，僅帶「當前論點（目的 1 條＋議論條件 5 條）」＋「最近 **30–60 秒**已定稿原文（上限約 300 tokens）」。目標是極低延遲與聚焦當下是否偏題。
- **1 分鐘整理／按鈕互動**：帶「滾動摘要（上限約 800 tokens）」＋「當前論點完整結構」＋「尚未進入摘要的最近原文（約 **2 分鐘**或上限約 600 tokens，以較短者為準）」。
- **切換論點審視**：帶「滾動摘要」＋「**全部論點清單**（只帶各論點的標題、狀態、目的與精簡結論，歷史已關閉論點不帶冗長細節）」＋「最近原文」。

### 4.2 摘要更新時機

設一個游標 `summarizedUpToSeq`（已納入滾動摘要的字幕序號）：
1. **Token / 時間雙閾值觸發**：當 `summarizedUpToSeq` 之後的已定稿原文累積超過 **600 tokens** 或距離上次更新超過 **4 分鐘**時，在該輪「1 分鐘整理」或背景壓縮任務中，將較舊的一半原文（保留最近約 2 分鐘原文作為重疊緩衝）合併進 `rollingSummary`，並推進 `summarizedUpToSeq`。
2. **切換論點時同步壓縮**：當偵測到論點切換並執行全體審視時，將舊論點期間的剩餘未摘要原文一併收斂進 `rollingSummary`。

### 4.3 論點結構的資料模型（JSON 形狀）

```json
{
  "meetingId": "mtg-20261220-001",
  "lang": "ja-JP",
  "preMeetingContext": {
    "purpose": "決定 Q1 產品改版範圍與時程",
    "background": ["使用者回饋設定頁過於複雜", "開發人力為 2 人週"]
  },
  "rollingSummary": {
    "text": "會議前半段確認了改版目標為簡化設定流程，並排除了後端重構...",
    "summarizedUpToSeq": 42,
    "updatedAtMs": 910000
  },
  "activeTopicId": "topic-2",
  "topics": [
    {
      "id": "topic-1",
      "title": "設定頁改版範圍",
      "status": "closed",
      "mergedInto": null,
      "purpose": "界定本期要保留與移除的設定項目",
      "background": ["現行設定有 18 個欄位", "僅 4 個欄位常被調整"],
      "conditions": ["不改動既有儲存格式", "需相容舊版設定匯入"],
      "conclusion": "保留核心 4 項，其餘收進進階折疊區",
      "createdAtMs": 12000,
      "updatedAtMs": 620000
    },
    {
      "id": "topic-2",
      "title": "上線與驗證時程",
      "status": "active",
      "mergedInto": null,
      "purpose": "對齊設計凍結與真機測試時間點",
      "background": ["目標月底前完成", "Windows 與 Mac 皆需實測"],
      "conditions": ["測試需涵蓋麥克風與系統音訊混音", "不影響現有字幕匯出"],
      "conclusion": null,
      "createdAtMs": 625000,
      "updatedAtMs": 960000
    }
  ],
  "proposal": {
    "recommendedAction": "確認兩位成員各自負責的測試平台與截止日。",
    "mode": null,
    "updatedAtMs": 960000
  },
  "offTopicAlert": {
    "isOffTopic": false,
    "reason": "",
    "suggestedLine": "",
    "checkedUpToSeq": 68,
    "updatedAtMs": 965000
  }
}
```

- 欄位限制：每個論點的 `background` 上限 **5 條**、`purpose` 固定 **1 條**、`conditions` 上限 **5 條**，由 Prompt 與前端正規化函式共同保證。
- **論點狀態與合併規則**：
  - `topics[].status` 允許值為 `"active"`、`"closed"`、`"merged"`；未合併時 `mergedInto` 為 `null`。
  - 當「切換論點審視」將論點 A 併入目標論點 B 時，論點 A 不直接刪除，而是設為 `status: "merged"`、`mergedInto: "<B.id>"`。
  - 被併論點 A 的 `background` 與 `conditions` 視關聯性整併進目標論點 B（受 5／1／5 上限裁切）；`purpose` 維持目標論點 B 原有 1 條（固定 1 條不追加，若 A 的目的具補充性則改寫濃縮進 `rollingSummary`），A 的 `conclusion`（若有）與剩餘細節一併收斂進 `rollingSummary`（不覆寫 B 的 `conclusion`）。狀態為 `merged` 的論點保留自己的欄位資料，但不參與 B 的欄位上限裁切；UI 可預設折疊或標示已併入（呈現方式以 C2 `prototype-meeting-C2.html` 為準），離題判斷與後續審視可據此保留完整脈絡。

---

## 5. 會議開始前是否填目的與背景（設計要回答 #5）

- **設計方式**：
  - 在點擊「開始」錄音前，AI 會議支援區提供**預設展開、可留空**的「會議目的（1 條）與背景（選填）」輸入區（具體折疊／收起版面呈現以 C2 `prototype-meeting-C2.html` 為準）。
  - **使用者有填時**：立即作為 `preMeetingContext` 寫入狀態，並在開會第 10 秒起就讓「離題判斷」有明確基準，解決會議剛開始前 1–2 分鐘因缺乏脈絡而無法判斷離題（冷啟動）的問題。
  - **使用者未填（直接開始）時**：不阻擋錄音與會議進行，由第一次「1 分鐘論點整理」根據開場發言自動歸納出 `topic-1` 的目的與背景。
- **狀態**：**已決定（本人已選／PMO 同意）——會前表單預設展開、可留空**。

---

## 6. 語言（設計要回答 #6）

- 語音辨識維持 `DESIGN.md` 規範，僅支援 **日文（`ja-JP`，預設）** 與 **英文（`en-US`）**。
- **AI 輸出語言規則**：
  - **分析與結構化內容**：論點標題、背景（`background`）、目的（`purpose`）、議論條件（`conditions`）、AI 提案（`proposal`）、離題說明（`offTopicAlert.reason`）與三個按鈕（深入／拓展／收斂）的產出，**一律使用繁體中文（台灣用語）**，方便使用者快速掃讀與掌握會議脈絡。
  - **「可以直接說出口的那句（`suggestedLine`）」**：**使用當前會議語言**（`lang === 'ja-JP'` 時輸出自然日文；`lang === 'en-US'` 時輸出自然英文），確保使用者在該語言會議中可以直接照唸導正話題，不需腦內翻譯。
  - 擴充 UI 固定標籤（按鈕名稱、狀態文字等）維持 `DESIGN.md` 的自然日文介面。

---

## 7. 三種節奏排程與「沒有新發言不呼叫」規則

### 7.1 排程與併發控制

1. **游標追蹤（沒有新發言不呼叫）**：
   - 字幕模組為每段**已定稿**發言遞增 `seq`（`interim` 尚未定稿的暫定文字不觸發整理，僅 10 秒離題檢查可視需要讀取最新已定稿＋過長未定稿片段；原則上以「自上次該節奏執行後，是否有新的 `final` 句或字數增量達門檻」為準）。
   - 維護三個獨立游標：`lastOffTopicSeq`、`lastMinuteDigestSeq`、`lastTopicReviewSeq`。
   - 計時器觸發時，若對應游標等於當前最新 `latestFinalSeq`（代表這段期間沒有新發言），**直接跳過本次 API 呼叫**。
2. **暫停（`paused`）與停止（`stopped`）語意**：
   - 沿用 `DESIGN.md §5`：進入 `paused` 時凍結所有 AI 週期計時器，不呼叫 API；`RESUME` 後從凍結狀態恢復排程。
   - 使用者關閉「AI 支援」開關時，立即取消進行中的 `AbortController` 請求並停止所有排程。
3. **話題切換偵測、輸入輸出與執行互斥（Single-flight / 序列化）**：
   - **偵測來源分工**：**由「1 分鐘整理」偵測話題切換**；「10 秒離題檢查」**只管離題判斷**，不負責偵測切換。
   - **切換偵測的輸入與輸出欄位**：
     - 輸入：`rollingSummary` ＋ 當前論點結構 ＋ 最近 2 分鐘原文（即 1 分鐘整理的標準輸入）。
     - 輸出：除更新後論點與 `proposal` 外，固定回傳 `topicSwitch: { detected: boolean, reason: string, suggestedNewTitle: string }`。
   - **切換後的排程順序與鎖定**：
     - 「1 分鐘整理」與「切換論點審視」共用同一支狀態寫入鎖（避免同時覆寫 `topics`）。
     - 當輪「1 分鐘整理」完成並回傳 `topicSwitch.detected === true`、釋放鎖後，**立即排入「切換論點審視」**（不會與正在執行的同一輪整理衝突）。
     - 「切換論點審視」執行期間，若下一輪「1 分鐘整理」計時器剛好到期，則**延後該下一輪整理**直到審視完成，並將 `lastMinuteDigestSeq` 對齊到審視完成時的最新序號。
   - **10 秒離題判斷並行**：只寫入 `offTopicAlert` 欄位，不改動 `topics`，因此可與整理／審視任務並行，但同一時間最多只有 1 個飛行中的離題請求（逾時或前一個未完成則跳過下一輪，避免請求堆積）。
   - **按鈕插隊**：使用者點擊「深入／拓展／收斂」三個按鈕時，優先插隊執行，並鎖定按鈕防連點直到回應或逾時。

---

## 8. 失敗與離線降級

1. **核心原則**：**AI 失敗絕對不可影響本機字幕錄音、計時與 `.txt` 匯出**。任何錯誤發生時，AI 區顯示明確狀態並保留最後一次成功的論點狀態不清空。
2. **常見異常處理**：
   - **金鑰未設定或未授權 `optional_host_permissions`**：尚未從檔案匯入 `<key>` 或使用者拒絕 `https://ollama.com/*` 網域授權時，AI 支援無法啟用，AI 區顯示「API キー未設定／接続権限未許可（請至設定頁匯入設定檔並允許連線）」提示，本機錄音與字幕不受影響。
   - **離線／網路斷線（`navigator.onLine === false` 或網路錯誤）**：AI 狀態顯示「オフラインのため AI 一時停止」，暫停週期呼叫；恢復連線後依設定自動或手動恢復。
   - **CORS 或 Origin 被拒（未驗）**：若實測發現 `https://ollama.com/api` 拒絕 `chrome-extension://<id>` 之請求，AI 狀態顯示「API 接続エラー（CORS／Origin 拒否の可能性）」，停止自動呼叫並保留既有畫面狀態。
   - **API 429 / 5xx / 請求逾時**：
     - **逾時配置**：`AbortController` 單次逾時設定為離題檢查 5 秒；整理、審視、按鈕 15 秒。
     - **退避與冷卻**：採有限退避（例如連續失敗 3 次後拉長間隔或暫停自動呼叫，遇 429 依 `Retry-After` 或指數退避），AI 區顯示「レート制限／一時エラーのため待機中」，保留最後一次成功的論點狀態。
   - **401 / 403（金鑰或權限無效）**：立即停止自動呼叫，**錯誤訊息不得印出或記錄金鑰／請求標頭**；AI 區提示「認証エラー（401/403）：設定ページでキーを確認してください」。
   - **JSON 解析失敗**：記錄錯誤摘要（不含原文敏感細節或金鑰）並丟棄該次髒輸出，維持畫面上的上一版合法狀態；不將無效內容覆寫進 `topics`。

---

## 9. 模組切割（沿用 `DESIGN.md §4` 風格）

延續 `chrome-stt-extension/js/` 無建置工具、原生 ES Modules、純函式優先的風格，建議新增以下模組（皆可用 `node --test` 驗證）：

| 新增模組 | 職責 | `node:test` 可測性 |
|---|---|---|
| `js/ai-state.js` | 定義 `MeetingState` 初始化、論點新增／切換／更新、欄位上限裁切（5/1/5 條）、`offTopicAlert` 與 `proposal` 狀態純函式更新 | **完全純函式**，可直接測狀態轉換與邊界正規化 |
| `js/rolling-summary.js` | 計算未摘要原文視窗、判斷是否達摘要更新閾值（token／時間）、組裝最近原文片段 | **完全純函式**，可直接測滑動視窗與游標推進 |
| `js/ai-prompt.js` | 依節奏（離題／1 分鐘整理／切換審視／三按鈕）與 `lang`（`ja-JP`／`en-US`）組裝 Prompt（分析與提案固定繁體中文台灣用語、`suggestedLine` 跟隨會議語言）與 JSON Schema 指令、解析與驗證模型回傳 JSON | **完全純函式**，可直接測 prompt 組裝與格式錯誤容錯 |
| `js/ai-scheduler.js` | 管理三種節奏計時與「無新發言不呼叫」游標檢查、暫停／恢復與 single-flight 互斥控制（時間與 timer 由外部注入） | **純函式／依賴注入**，可用假時鐘測跳過與退避邏輯 |
| `js/ai-client.js` | 實作方案 A：以 `fetch` 直連 `https://ollama.com/api/chat`（帶 `Authorization: Bearer <key>`），執行 **fail-closed 模型 ID 白名單檢查**（白名單外一律拒絕，嚴禁免費模型；白名單內付費分級未驗，見 §11.3）、`AbortController` timeout 與「正在送出」狀態回呼 | **可注入 mock `fetch`** 測逾時、401/403/429/5xx 降級、CORS 錯誤與白名單檢查 |

---

## 10. 實作拆單建議（PR 切分與層級標註）

依 `AGENTS.md` 工單規則（一個 PR 做得完為 `層級:d`），將擴充端實作拆分為 6 個 **`層級:d`** 子單，依序推進（**不開 `c-helper` 單**；填入腳本為 PMO 於本人機器執行之本機流程，不在本 repo 內、不由隊員碰，**另開一張工單追蹤**，單上註明會碰密碼檔，層級 `d`，狀態由 PMO 定）：

1. **d1（`層級:d`）：AI 會議核心純函式與排程（無 UI 變動）**
   - **範圍**：實作 `ai-state.js`、`rolling-summary.js`、`ai-prompt.js`、`ai-scheduler.js` 與對應 `tests/*.test.js`；不改動現有 `app.html` 與既有錄音流程。
   - **獨立驗收條件**：`node --test` 全數通過（涵蓋狀態轉換／5/1/5 裁切、滑動視窗與游標推進、prompt 組裝與 JSON 容錯、排程跳過與退避），既有錄音與匯出檔案零變動。
2. **d2a（`層級:d`）：`js/ai-client.js`、模型 ID 白名單與單元測試**
   - **範圍**：實作 `js/ai-client.js`（直連 `https://ollama.com/api/chat`，預設模型 `deepseek-v4.1-flash`／`deepseek-v4-pro`，實作 **fail-closed 模型 ID 白名單**——白名單外一律拒絕，白名單內模型之付費分級未驗見 §11.3——`AbortController` timeout 與 401/403/429/5xx／離線／CORS 降級處理）及對應單元測試（mock `fetch`）。
   - **獨立驗收條件**：`node --test` 全數通過（涵蓋 fail-closed 白名單拒絕非白名單模型、逾時與 401/429/離線／CORS 降級）；**驗收前須確認 §11.3 第 3 項「模型付費分級未驗」（確認方式：由本人或 PMO 檢視 Ollama 帳戶用量／帳單頁的實際扣額記錄，不由 AI 讀取帳單或憑證）**。
3. **d2b（`層級:d`）：設定／匯入頁、權限請求、閘門旗標、`manifest.json`、文件修訂與測試更新**
   - **依賴**：可與 `d2a` 並行或接續 `d2a`（`d3a` 依賴 `d2b`）。
   - **範圍**：
     - 實作設定／匯入頁：從本機 JSON 檔匯入 `{ "provider": "ollama-cloud", "apiKey": "<key>", "model": {...} }`、fail-closed 模型 ID 白名單驗證、僅存於 `chrome.storage.local`、長度與末 4 碼遮罩、明文風險與「僅限使用白名單內模型（付費分級未驗）」警語、一鍵清除金鑰按鈕。匯入完成後畫面明確提示「匯入成功，請刪除暫存檔」，要求使用者確認並由使用者手動刪除（**本設計不支援不落地直接寫入**；PMO 腳本寫入 `0600` 暫存檔，Windows 無 `0600` 則改用僅限本人存取之使用者專屬目錄；腳本另開一張 `層級:d` 工單，狀態由 PMO 定）。
     - **授權請求與處理**：設定頁以使用者手勢呼叫 `chrome.permissions.request({ origins: ['https://ollama.com/*'] })`，處理拒絕授權與使用者撤銷權限（檢查 `chrome.permissions.contains`／`onRemoved`），並顯示「未授權」提示。
     - **AI 支援啟用閘門旗標**：於 `chrome.storage.local` 加入啟用閘門旗標 `aiEnabledGate`（預設 `false`＝不可啟用），未通過實測前「資料送出／AI 支援」開關鎖定不可啟用。**通過記錄與翻轉方式**：需本人在 Windows VM 實測 `DESIGN.md §3` 音訊不外傳通過後授權，註記實測結果，再以獨立 PR 將該閘門翻轉為可啟用。
     - 更新 `manifest.json`：`optional_host_permissions` 設為 `["https://ollama.com/*"]`；**新增 `content_security_policy.extension_pages`**，完整字串為 `"script-src 'self'; object-src 'self'; connect-src 'self' https://ollama.com"`。
     - **更新 `DESIGN.md`**：更新 `DESIGN.md` 第 5 行網路原則段與 §1 第 12–13 行的權限／CSP 段並標修訂註記，使與 `manifest.json` 一致。
     - **更新 `README.md` 隱私段落**：先修訂 `README.md` 隱私段落（明確區分音訊留本機、文字僅於 AI 支援開啟時送出），避免 `d2b` 合併後對外文件與程式矛盾。
     - **必改測試 `tests/manifest.test.js`（逐條列出）**：
       - 提醒實作者同步修正 `tests/manifest.test.js:10` 的測試名稱（原 `'manifest is MV3 with only the storage permission and no network access'` 與新增 `optional_host_permissions`／CSP 後的內容矛盾）。
       - `tests/manifest.test.js:14`：改為 `optional_host_permissions` 精確等於 `["https://ollama.com/*"]`（`assert.deepEqual(manifest.optional_host_permissions, ['https://ollama.com/*'])`），並**新增 `content_security_policy.extension_pages` 精確比對斷言**（`assert.equal(manifest.content_security_policy?.extension_pages, "script-src 'self'; object-src 'self'; connect-src 'self' https://ollama.com")`）。
       - `tests/manifest.test.js:30`：允許的遠端 URL 只限 `js/ai-client.js` 內的 `https://ollama.com`（其餘檔案仍全面禁止 `https?://`）。
       - `tests/manifest.test.js:31`：`fetch(` 只允許出現於 `js/ai-client.js`；`XMLHttpRequest`／`WebSocket`／`sendBeacon`／`importScripts` 仍於所有檔案全面禁止，其他檔案仍禁 `fetch(`。
       - **審查要求**：**這些測試改動須在 PR 內逐條說明，PM 核可，不得整段刪除**。
   - **獨立驗收條件**：
     - `node --test` 全數通過（含上述 `tests/manifest.test.js` 新斷言與 CSP 字串精確比對）。
     - 匯入驗證通過，且**匯入成功後畫面提示使用者刪除暫存檔，不保存檔案內容於 `chrome.storage.local` 以外**。
     - **獨立授權驗收**：設定頁以使用者手勢呼叫 `chrome.permissions.request({ origins: ['https://ollama.com/*'] })`，驗證拒絕授權與撤銷權限後皆能正確顯示「未授權」提示且不啟用連線。
     - 驗證 `aiEnabledGate` 預設為 `false` 且未翻轉前無法啟用 AI 支援。
     - **驗收前須確認 §11.3 第 3 項「模型付費分級未驗」**（由本人或 PMO 檢視 Ollama 帳戶用量／帳單頁實際扣額記錄確認，不由 AI 看帳單）。
4. **d3a（`層級:d`）：C2 UI 骨架＋狀態指示＋設定入口（靜態資料）**
   - **前置條件**：依賴 `d2b`，且依賴 `b68-ux` branch 的 `chrome-stt-extension/prototype-meeting-C2.html`（需先合併或取得該檔）。
   - **範圍**：依 `b68-ux` branch 的 [`chrome-stt-extension/prototype-meeting-C2.html`](./prototype-meeting-C2.html)（**C2**）更新 `app.html`／`app.css` 與靜態資料版 `app.js` UI 骨架、AI 傳送狀態指示燈／文字標籤及設定頁入口。**只取 C2 的版面標記與 CSS，不搬 prototype 的 `<script>` 區塊與假資料**。
   - **獨立驗收條件**：`node --test` 通過（含 `app.html` 僅載入本機 script 斷言，無 inline `<script>`）；靜態資料下 C2 版面、狀態指示與設定入口可正確渲染，既有錄音與 `.txt` 匯出流程不受影響。
5. **d3b（`層級:d`）：接排程與 AI client、離題／論點／提案實際顯示**
   - **前置條件**：依賴 `d2a`＋`d3a`。
   - **範圍**：將 `app.js` 接上 `ai-scheduler.js`、`ai-prompt.js`、`ai-state.js`、`rolling-summary.js` 與 `ai-client.js`，實作離題提示、論點結構更新、三按鈕互動與提案實際顯示；並引用 `d2b` 建立之閘門旗標 `aiEnabledGate` 控制「`DESIGN.md §3` 實測通過並翻轉旗標前，AI 支援開關不得啟用」。
   - **獨立驗收條件**：以 mock `fetch`／假時鐘驗證排程觸發、狀態更新與 UI 連動正確；驗證 `aiEnabledGate === false` 時 AI 支援開關不可啟用、唯有 `aiEnabledGate === true` 且已授權／設定金鑰時才可啟用；`node --test` 全數通過。
6. **d3c（`層級:d`）：會前表單、降級提示、`README.md` 其餘段落**
   - **前置條件**：依賴 `d3b`。
   - **範圍**：實作預設展開可留空之會前目的／背景表單、未授權／離線／401／429／CORS／JSON 失敗降級提示 UI，以及 `README.md` 其餘功能與匯入操作說明。
   - **獨立驗收條件**：會前表單留空與填寫兩種路徑皆可正常啟動會議；各類降級狀態皆有對應 UI 提示且不影響本機錄音與 `.txt` 匯出；`README.md` 與實作一致且 `node --test` 全數通過。
- **獨立驗收步驟（非 PR 產出）**：
  - **`DESIGN.md §3` 音訊不外傳實測（Windows VM，須本人授權）**：於本人 Windows VM 實測 `SpeechRecognition` 之 `processLocally`／`available`／`install`／`start(track)` 通過後，記錄實測結果並另提 PR 翻轉 `aiEnabledGate` 閘門旗標。
  - **雙語全流程實機聯調**：`d3c` 合併且閘門通過後，執行雙語（`ja-JP`／`en-US`）真機會議流程與 `https://ollama.com/api/chat` 實機聯調實測（驗證 CORS、模型回應、429 行為與訂閱額度消耗；若實測發現需跨多步修正之問題，另開工單處理）。**本步驟需本人單次授權；使用真實逐字稿前須 PMO 確認**。

---

## 11. 決策彙整（已決定事項＋未驗項目）

### 11.1 待本人選定事項

- **無**（所有設計關鍵決策已於 2026-12-20 由本人裁定完成）。

### 11.2 已決定事項（本人已同意，2026-12-20）

- **AI 來源（已同意，2026-12-20）**：採**方案 A（擴充直連供應商）**，先用 Ollama Cloud（`https://ollama.com/api`），預設模型為 `deepseek-v4.1-flash`（10 秒離題）與 `deepseek-v4-pro`（1 分鐘整理／審視／三按鈕），以 fail-closed 模型 ID 白名單控管；不做 Mac helper、不做 Native Messaging、不經 Gateway、不開 `c-helper`、不做免費模型（免費模型不得進預設白名單，本人已確認走 Ollama Cloud 訂閱，真實資料不走免費模型；白名單內模型付費分級待確認，見 §11.3）。
- **資料送出與網路原則修訂（已同意，2026-12-20）**：同意修訂 [DESIGN.md](./DESIGN.md) 原則為「音訊依 `DESIGN.md §3` 實測結果留本機不外傳（實測通過並透過 PR 翻轉 `aiEnabledGate` 閘門前，AI 支援開關不得啟用）；唯有在 AI 支援開關開啟時，已辨識之逐字稿文字與會議脈絡（滾動摘要、論點結構、開場目的與背景）才會送往白名單內端點（付費分級未驗，見 §11.3）」，並放行 `tests/manifest.test.js` 對應 `optional_host_permissions`（`["https://ollama.com/*"]`）、新增 `content_security_policy.extension_pages`（`"script-src 'self'; object-src 'self'; connect-src 'self' https://ollama.com"`）與 `js/ai-client.js` 範圍內之 `fetch`／`https://ollama.com` 斷言更新（須於 PR 內逐條說明並經 PM 核可）。
- **金鑰管理（已同意，2026-12-20）**：由 PMO 在本人機器上以腳本將值寫成 `0600` 暫存檔（Windows 無 `0600` 則改用僅限本人存取之使用者專屬目錄；腳本不在本 repo、不由隊員或 AI 碰，另開一張 `層級:d` 工單追蹤，狀態由 PMO 定）；**不支援不落地直接寫入**；擴充設定頁提供「從檔案匯入」與一鍵清除，存於 `chrome.storage.local`（已揭露未加密風險；不保存檔案內容於 `chrome.storage.local` 以外）、匯入後畫面提示使用者確認並手動刪除暫存檔、畫面僅顯示長度與末 4 碼遮罩。
- **版面選定（已同意，2026-12-20）**：採用 **C2**（實作依 `b68-ux` branch 的 `chrome-stt-extension/prototype-meeting-C2.html`，只取版面標記與 CSS，不搬 `<script>` 與假資料）。
- **會前表單預設狀態**：**預設展開、可留空**。
- **AI 輸出語言**：論點／背景／目的／條件／提案／離題說明與三按鈕產出用**繁體中文（台灣用語）**；「可以直接說出口的那句（`suggestedLine`）」用**會議語言（日文／英文）**。

### 11.3 未驗項目彙整

以下項目於設計階段尚未實機或外部驗證，實作與驗收時須逐項確認：
1. **端點、Bearer 認證寫法與 CORS／Origin 行為（未驗）**（§1.1、§8）：`POST https://ollama.com/api/chat` 與 `Authorization: Bearer <key>` 寫法（來源：[https://docs.ollama.com/cloud](https://docs.ollama.com/cloud) 、[https://docs.ollama.com/api/authentication](https://docs.ollama.com/api/authentication) ，2026-12-20，**未驗**），以及 Ollama Cloud 對 `chrome-extension://<id>` Origin 之 CORS 回應行為，須實機驗證。
2. **Model 名稱、實際回應與延遲（未驗）**（§1.1、§3.1）：`deepseek-v4.1-flash` 與 `deepseek-v4-pro`（來源：[https://ollama.com/search?c=cloud](https://ollama.com/search?c=cloud) 、[https://docs.ollama.com/cloud](https://docs.ollama.com/cloud) ，2026-12-20，**未驗**）於 `POST https://ollama.com/api/chat` 的實際可用性、端到端延遲（10 秒節奏 `< 1.5–2.0s`、1 分鐘整理 `< 4–6s`）與 JSON 結構化輸出穩定度。
3. **模型付費分級未驗（`d2a`／`d2b` 驗收前須確認項）**（§1.1、§2.1、§3.1）：`deepseek-v4.1-flash` 與 `deepseek-v4-pro` 於官方 library 頁列為雲端型號，是否屬 Ollama Cloud 訂閱付費層尚未逐一驗證；須於 `d2a`／`d2b` 驗收前由**本人或 PMO 檢視 Ollama 帳戶用量／帳單頁的實際扣額記錄確認**（不由 AI 讀取帳單或憑證）。
4. **音訊不外傳依 `DESIGN.md §3` 實測，未驗（閘門翻轉與 `d3b` 驗收項）**（§0.2、§0.3、§10）：`SpeechRecognition` 之 `processLocally`／`available`／`install`／`start(track)` 本機行為尚未實機驗證；**`DESIGN.md §3` 實測通過並透過 PR 翻轉 `aiEnabledGate` 閘門前，AI 支援開關不得啟用**（閘門旗標實作於 `d2b`，`d3b` 驗收引用該旗標）。
5. **429 行為、計費與週額度上限（未驗）**（§3.3、§8）：Ollama Cloud 訂閱制之實際計費規則、週額度上限、以及觸發 429 時的回應標頭（如 `Retry-After`）與節流行為。
6. **單則請求大小與實機雙語流程（未驗）**（§3.2、§10）：單則請求 payload 大小於 `https://ollama.com/api/chat` 的實際表現，以及 `SpeechRecognition` 雙語（`ja-JP`／`en-US`）真機會議全流程整合實測（須本人單次授權、使用真實逐字稿前須 PMO 確認）。

## 附錄 A：拆單裁定（PM，2026-12-20；與 §10 衝突時以本附錄為準）

審查（rev-68-design10）指出的三個拆單問題，由 PM 裁定如下，不再另開設計輪次：

1. **manifest 測試放寬歸 d2a**：`tests/manifest.test.js` 的 `:30`、`:31` 放寬（遠端 URL 與 `fetch(` 只允許 `js/ai-client.js` 內的 `https://ollama.com`；`XMLHttpRequest`／`WebSocket`／`sendBeacon`／`importScripts` 仍全面禁止，其他檔案仍禁 `fetch`）移入 **d2a**，在 d2a 的 PR 內逐條說明、經 PM 核可，d2a 因此可單獨綠燈。`optional_host_permissions` 與 CSP 的 manifest 斷言（`:14` 與 CSP 字串）仍在 d2b。**d2b 依賴 d2a**（不並行）。另：`ai-client.js` 在閘門旗標為 `false` 時拒絕呼叫，列為 d2a 驗收（旗標讀取以參數注入，d2a 內以假旗標測試）。
2. **AI 支援開關歸 d3a**：d3a 建立「AI 支援」開關（預設關、綁 `aiEnabledGate`，閘門為 `false` 時顯示鎖定）。d2b 的驗收只檢查**閘門旗標本身**（預設值與讀取函式），不檢查 UI 開關；開關的鎖定行為在 d3a／d3b 驗收。
3. **d2b 再拆**：**d2b-1**＝設定／匯入頁（檔案匯入、遮罩、一鍵清除）＋閘門旗標儲存與讀取；**d2b-2**＝`manifest.json`（`optional_host_permissions`、CSP）＋權限請求與撤銷處理＋`DESIGN.md`／`README.md` 修訂＋對應 `manifest.test.js` 斷言。d2b-2 依賴 d2b-1。全部維持 `層級:d`。最終依賴順序：d1 → d2a → d2b-1 → d2b-2 → d3a → d3b → d3c。
4. §10 獨立驗收步驟：翻轉 `aiEnabledGate` 的 PR 是 d3b 之後的獨立 PR（需本人在 Windows VM 實測 DESIGN.md §3 後授權），不是驗收步驟本身的產出。
