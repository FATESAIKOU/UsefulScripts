# Chrome 本機語音轉文字擴張：會議支援工具設計（#68）

本文件為 `FATESAIKOU/UsefulScripts#68` 的架構設計文件，說明如何在**修訂 [DESIGN.md](./DESIGN.md) 網路原則**、並保留「音訊本機辨識、零建置、MV3 獨立分頁」的基礎上，將「ローカル文字起こし」擴張為**字幕辨識＋AI 會議支援**（論點管理、背景／目的／議論條件整理、行動提案與離題導正提示）工具。

> **階段說明**：本設計屬於提案階段產出，供架構師核准、非作者審查與本人拍板；**在本人選定決策點前，不改動既有擴充程式碼**。UI 版面由 UI／UX 設計師另行設計中，本文件不寫死版面幾何配置，僅定義功能、互動狀態與資料模型。

---

## 0. 設計範圍與原則調整

1. **字幕辨識維持不變**：沿用 `DESIGN.md` 的三音源（マイク／PCの音声／マイク＋PCの音声）、`SpeechRecognition`（`processLocally = true`，只支援 `ja-JP` 與 `en-US`）、`activeMs` 時間戳與 `.txt` 匯出。
2. **原則修訂（聲音留本機、僅逐字稿文字與會議脈絡可控送出；已定方向）**：
   - 既有原則：「辨識時的音訊與文字絕不外傳，擴充本身不申請任何網路權限」（本人 2026-12-05 同意）。
   - 修訂後原則：**「音訊依 [DESIGN.md §3](./DESIGN.md) `processLocally`／`available`／`install` 實測結果留在本機，不外傳；唯有在 AI 支援開關開啟時，已辨識之逐字稿文字與會議脈絡（滾動摘要、論點結構、開場目的與背景）才會送往經 LLMGateway 選定的付費端點（方案 C）或使用者設定的端點（方案 A）」**（詳見 §11 已決定事項）。
   - **CSP 衝突說明**：[DESIGN.md §1](./DESIGN.md) 曾列可選強化 `content_security_policy.extension_pages` 加 `connect-src 'none'`；若採**方案 A**（擴充直連需發起 `fetch`），則**不可使用 `connect-src 'none'`**，須改為不設該限制或僅允許使用者設定之端點；若採**方案 C**（Native Messaging stdio，不發起 `fetch`），可維持 `connect-src 'none'`。
   - **明確禁止與資料等級**：不使用任何免費模型；不使用個人 Claude 訂閱權限作為 API。會議逐字稿一律視為真實資料：若採本機小程式經 LLMGateway 選管（方案 C），向閘道呼叫 `GET /v1/resolve?data=real` 由 policy 強制排除免費模型；若採擴充直連供應商（方案 A），因無閘道把關，須由擴充 UI 付費模型白名單與設定頁明確警語控管。
3. **開關、狀態指示與 Prototype 參考**：
   - 提供獨立的「AI 支援」開關（預設關閉；開啟時才允許發送文字）。
   - 介面需有明確的傳送狀態指示燈與文字標籤（如 `AI 待機`／`AI 送信中`／`AI 停止中`／`AI エラー`／本機輔助程式未啟動或未安裝提示），讓使用者隨時看得出來文字是否正在外傳。
   - **Prototype 說明**：版面待 UI/UX 設計師的方案，舊樣品在 `b68-meeting-proto` branch（檔案 `chrome-stt-extension/prototype-meeting.html`）僅供功能參考，涵蓋亮／暗主題切換、切換論點、三個按鈕（深入／拓展／收斂）、離題提示與傳送狀態指示。
4. **已知限制（無說話者區分）**：
   - **本機 `SpeechRecognition` 分不出說話者，字幕與逐字稿不標說話者；AI 的論點與提案不得依賴說話者身分；若日後要區分說話者需另設方案**。

---

## 1. AI 從哪裡來（設計要回答 #1）

> **前提釐清（原方案 B 作廢）**：依 LLMGateway 設計事實（LGW PM 依程式與文件回覆，未實機驗證），LLMGateway **不是代轉推論的閘道**，只負責選管、發鑰匙與記冷卻（路由含 `GET /v1/resolve`、`/v1/roles/{role}`、`/v1/subscriptions`、`/v1/usage`、`/v1/availability`、`POST /v1/subscriptions/{id}/cooldown`）。其中 `GET /v1/resolve` 直接回傳 `{schema, env_schema, meta, env}`（`env` 內含可直接呼叫推論的原始憑證值，`meta` 含 `subscription`／`provider`／`model`／`endpoint`／`cooldown`／`usage`），且 Gateway 只綁本機回送位址、**擴充不得直連 Gateway**、憑證值不得進入擴充或網頁可見處。因此原**方案 B（擴充經 LLMGateway 代打 API）不可行，已作廢**。

### 1.1 可行方案比較（方案 A vs 方案 C）

| 比較項目 | 方案 A：擴充直連供應商 | 方案 C：Mac 本機小程式（Native Messaging 唯一通道 + Gateway `resolve`）<br>（PMO 傾向，待本人選） |
|---|---|---|
| **取得方式** | 擴充直接呼叫官方付費 API（使用者自填供應商 `<api-key>`） | 擴充透過 `chrome.runtime.sendNativeMessage`（Native Messaging stdio）呼叫本機 helper；helper 向 Gateway 呼叫 `GET /v1/resolve?data=real` 取付費管（如 `ollama-cloud`）並代發推論 |
| **金鑰與憑證位置** | 擴充 `chrome.storage.local` 存 `<api-key>` | 擴充**不放任何供應商／Gateway 鑰匙，亦無本機共享 token**；helper 每次要用才 `resolve`，上游憑證只放記憶體、不落地、不寫 log／設定檔、不快取、不回傳擴充 |
| **費用與模型控管** | 按供應商帳單實付；**無閘道排除免費模型**，全靠擴充 UI 付費模型白名單＋警語把關 | **走既有訂閱額度**（如 `ollama-cloud`）；`data=real` 由 Gateway policy 強制排除免費管（無候選回 `409 no_candidate`） |
| **延遲** | 最低（直連供應商，無額外跳轉） | 低（本機 stdio IPC `< 5ms`，估計、未量測；總延遲取決於上游推論） |
| **權限最小化** | `optional_host_permissions`（開啟 AI 時請求特定供應商網域；須放寬 `connect-src 'none'`） | **`nativeMessaging` 權限**（不申請任何網路 `host_permissions`；可維持 `connect-src 'none'`） |
| **主要風險與門檻** | 1. API Key 明文存於 Chrome profile<br>2. 無閘道強制排除免費模型<br>3. 直連部分供應商可能有 CORS／`Origin` 限制 | 1. 需本機安裝 helper 與 Native Host manifest（註冊 `allowed_origins`）<br>2. 需先完成 Gateway **Mac 名冊登記**（前置條件）<br>3. 須確認 NM 單則訊息大小上限（未驗） |

### 1.2 方案 C 詳細規格（Native Messaging 唯一通道）

- **通道與啟動模型（無回送埠、無常駐）**：
  - 推論請求與回應**全部經由 Chrome Native Messaging（stdio）傳遞**，**不開 `127.0.0.1:<port>` 回送埠、不使用共享 token、不設 `launchd` 常駐**。
  - **啟動與除錯**：由 Chrome 在擴充呼叫時依 Native Host manifest 自動啟動 helper，無需背景常駐（生命週期行為待實測，**未驗**）。本機除錯不開埠、無 token，（僅開發旗標下）直接以 `stdin` 餵測試訊息給 helper 驗證。
  - **單則訊息大小限制**：須確認 Native Messaging 單則訊息大小上限（據 Chrome 文件，helper → Chrome 單則上限約 1 MB、Chrome → helper 約 4 GB，**未驗**；本設計單次請求與回應僅數 KB，仍須於實作時實測確認）。
- **身分驗證與剩餘風險**：
  - Chrome Native Messaging 只會啟動 manifest 指定的 helper 執行檔，並以 manifest 中的 `allowed_origins` 限定僅此 `<extension-id>` 可連線，排除的是網頁與非 Chrome 啟動的呼叫；**同一 OS 使用者下的其他程序仍可直接執行 helper 或自行依 NM stdio 協定送訊，信任邊界是 OS 使用者帳號，不是擴充**（stdin 除錯模式僅限開發旗標下啟用，release 版移除）。
  - **剩餘風險**：若本機 Native Host manifest 檔案或 helper 執行檔本身遭本機惡意程式竄改，代表本機使用者環境已被攻陷，超出本設計防護範圍；同使用者的惡意程序可直接呼叫 helper 並使用其 Gateway 身分（金鑰存放位置依 Mac 名冊登記流程，尚未定，未驗），同屬此信任邊界下的已知風險。
- **向 Gateway 取管與推論流程**：
  - helper 於每次收到擴充 Native Messaging 請求時，才即時呼叫本機 Gateway `GET /v1/resolve?data=real`（因 `resolve` 憑證無 Gateway 側效期（LGW 回覆，**未驗**），建議不快取、用完即棄）。
  - **分層呼叫待確認（未驗）**：目前 §3 假設區分輕量與主力兩層模型，但 `GET /v1/resolve?data=real` 僅帶 `data=real` 時可能只回傳單一模型；**分層呼叫方式（`resolve` 是否支援角色／模型選擇參數或是否改由 `/v1/roles/{role}` 選管）須查閱 LLMGateway 文件確認（標註：未驗，不編造參數名）**。若確認只能單一模型，則依 §3.3 單一模型重算結果為準。
  - 取得 `{schema, env_schema, meta, env}` 後，於記憶體讀取 `env` 憑證與 `meta.endpoint`／`meta.model`，由 helper 直接向付費供應商（如 `ollama-cloud`）發出推論請求，再將整理後的 JSON 結果經 stdio 回傳擴充。**上游錯誤不得透漏憑證：helper 只回傳固定錯誤碼，不轉送上游回應本文或標頭（推論，未驗上游錯誤格式）**。
  - 若 Gateway 回傳 `409 no_candidate`（無符合 `data=real` 政策之可用付費管），helper 回報對應錯誤碼給擴充顯示降級訊息；`POST /v1/subscriptions/{id}/cooldown` 不對使用者端開放，不由本 helper 主動呼叫。**「helper 在上游回傳 429／額度錯誤時是否需回報 Gateway 冷卻」為待與 LGW 確認的前置問題（未驗）**：若預設不呼叫 cooldown，**Gateway 將不知情（其他呼叫方仍可能取得同一管），只能由 helper／擴充端自行退避**。
- **前置條件（Mac 名冊登記）**：
  - Gateway 認證（`SSHSIG`＋名冊）目前預設 `off`，後續將改為 `enforce`；Mac helper 屬於新呼叫方，**必須先完成 Mac 名冊登記**（誰執行：**本人／PMO**；摘要：Mac 呼叫方須在 Gateway 名冊登記公鑰，細節位於私有流程文件，不於公開倉庫展開）。
- **安裝需求與未啟動／未安裝降級**：
  - **安裝腳本需求**：提供 repo 安裝腳本，負責（1）將 helper 安裝至本機使用者目錄（不含任何寫死機密或主機位址）、（2）寫入 Native Host manifest JSON 至 Chrome 對應路徑並註冊 `allowed_origins`（綁定 `<extension-id>`）；另須完成上述 Mac 名冊登記。
  - **沒啟動／沒安裝時畫面怎麼顯示（NM 連線失敗降級）**：擴充呼叫 `chrome.runtime.sendNativeMessage` 失敗（如 `Specified native messaging host not found`、helper 未安裝或異常退出）時，AI 狀態顯示「ローカル補助アプリ未起動／未導入（本機輔助程式未啟動或未安裝）」與「確認已執行安裝腳本並註冊 Native Host」／重試提示，保留最後一次成功狀態不清空；**本機語音辨識、字幕時間軸與 `.txt` 匯出完全不受影響**。
- **額度消耗量級**：費用走既有訂閱額度（如 `ollama-cloud`），具體方案週額度上限目前**未知**，原規劃以 Gateway `GET /v1/usage` 於會議前後差值量測（1 小時估算為 349 次呼叫、Input 約 237.5k–290.3k tokens、Output 約 36.3k–59.3k tokens，詳見 §3.3；**注意：`/v1/usage` 回傳欄位未驗，且共用訂閱的差值會被他人用量污染，量測需在無其他用量時進行或僅作量級參考**）。
- **已捨棄的回送埠方案與理由**：先前版本曾考慮以 `127.0.0.1:<port>` 回送埠＋記憶體共享 token＋`launchd` 常駐作為方案 C，但存在三項結構性問題：（1）同機程序若搶先占埠，仍可能攔截擴充送往回送埠的 token 與逐字稿；（2）`launchd` 常駐與 Chrome NM 啟動會產生雙實例衝突；（3）終端機除錯模式的 token 處理易增加外洩風險。改採「Native Messaging 唯一通道」後，徹底移除回送埠、共享 token 與 `launchd` 常駐，大幅簡化安全邊界與維運。

### 1.3 權限策略與需本人選的點

- **權限策略（已決定方向）**：未開啟 AI 支援前不發起任何對外連線。若採**方案 C**，僅申請 **`nativeMessaging`** 權限（零網路 `host_permissions`，可維持 `connect-src 'none'`）；若採**方案 A**，採用 **`optional_host_permissions`**（開啟 AI 時僅申請使用者指定之供應商 API 網域）。
- **需要本人選的點（唯一待決項）**：**AI 來源採用 方案 A（擴充直連供應商）或 方案 C（Mac 本機小程式經 Native Messaging 與 Gateway `resolve`）**（PMO 傾向 **方案 C**）。

---

## 2. 金鑰與憑證管理（設計要回答 #2）

本 repo 為**公開倉庫**，絕對禁止任何真實 API Key、憑證值、私人網域、內部位址、內部主機名或機器 IP 進入程式碼、設定檔、文件或測試範例；所有範例一律使用 `<placeholder>`。

各方案憑證存放與隔離邊界見 §1.1 總表，此處補充憑證分類與風險控管：

- **憑證分類與存放規則**：
  1. **上游供應商／Gateway 憑證（`env`、`<api-key>`）**：
     - **方案 C**：由 Mac 本機小程式即時呼叫 `resolve` 取得，**只放小程式記憶體、不落地、不寫 log／設定檔、不快取、不回傳擴充**；Chrome profile 不含任何上游金鑰，亦無本機共享 token。
     - **方案 A**：使用者於設定頁（`type="password"`）手動填入 `<api-key>`，存於 `chrome.storage.local`（未加密，同帳號程序可讀），並提供一鍵清除金鑰按鈕；須仰賴擴充 UI 付費模型白名單＋警語把關。
- **作廢備註**：原方案 B（擴充存 `<gateway-token>` 直連 Gateway）及原方案 C 的回送埠＋共享 token 機制均已作廢移除。

---

## 3. 一小時會議的呼叫次數、Token 與費用估算（設計要回答 #3）

### 3.1 計算假設（明確列出）

- **會議時長**：60 分鐘。
- **有效發言比例**：80%（即 48 分鐘有新發言，12 分鐘因靜音、思考或簡報切換而無新定稿發言——依規則「沒有新發言不呼叫」跳過）。
- **逐字稿產出速率**：約 **150–250 tokens / 分鐘**（對應日文約 200–350 字/分，或英文約 120–180 詞/分）。1 小時總逐字稿約 **9,000–15,000 tokens**。
- **模型分級（皆為付費模型，不用免費模型）**：
  - **輕量模型（Fast / Cheap）**：用於「每 10 秒離題判斷」，選用最便宜且足夠做二元分類＋一句短話術的付費模型（如各家 Mini / Flash / Haiku 等級）。
    - **延遲目標（估計，未量測）**：TTFB < 800 ms、端到端完成 < 1.5–2.0 秒（確保離題提示能在下一輪 10 秒週期前出現，且不阻塞 UI）。
  - **主力模型（Main / Structured）**：用於「每 1 分鐘論點整理」、「切換論點審視」與「三個按鈕（深入／拓展／收斂）」，需具備穩定的 JSON 結構化輸出與多論點摘要能力（如各家 Sonnet / Pro / 主力旗艦級模型）。
    - **延遲目標（估計，未量測）**：1 分鐘整理 < 4–6 秒；切換論點審視 < 6–8 秒；按鈕互動 < 3–5 秒。

### 3.2 各節奏呼叫次數與 Token 算式

1. **節奏 A：每 10 秒離題判斷（輕量模型）**
   - 觸發來源：每 10 秒週期檢查，**只管離題判斷**（不負責偵測論點切換）。
   - 次數計算：最大次數 $60 \times 6 = 360$ 次；扣除無新發言（約 20%）$= 360 \times 0.8 =$ **288 次**（統一以 **288 次**計）。
   - 單次輸入：系統提示（~200 tokens）＋ 當前論點摘要（目的 1 條＋條件 5 條，~180 tokens）＋ 最近 30–60 秒原文（~120–220 tokens）$\approx$ **500–600 input tokens**。
   - 單次輸出：精簡 JSON（`offTopic`, `reason`, `suggestedLine`）$\approx$ **60–100 output tokens**。
   - 1 小時小計（以 288 次計）：
     - Input：$288 \times (500 \text{–} 600) = \mathbf{144,000 \text{–} 172,800\text{ tokens}}$
     - Output：$288 \times (60 \text{–} 100) = \mathbf{17,280 \text{–} 28,800\text{ tokens}}$

2. **節奏 B：每 1 分鐘論點整理（主力模型）**
   - 次數計算：最大次數 60 次；扣除無新發言（約 20%）$= 60 \times 0.8 =$ **48 次**（費用與 token 估算表以 **50 次**作為取整保守上限計，對應扣除比例約 17%）。
   - 單次輸入：系統提示（~300 tokens）＋ 滾動摘要（~500–700 tokens）＋ 當前論點狀態（背景 5／目的 1／條件 5，~350 tokens）＋ 最近 2 分鐘原文（~300–500 tokens）$\approx$ **1,450–1,850 input tokens**。
   - 單次輸出：更新後論點結構＋話題切換旗標（`topicSwitch`）＋ AI 提案 $\approx$ **300–500 output tokens**。
   - 1 小時小計（以 50 次計）：
     - Input：$50 \times (1,450 \text{–} 1,850) = \mathbf{72,500 \text{–} 92,500\text{ tokens}}$
     - Output：$50 \times (300 \text{–} 500) = \mathbf{15,000 \text{–} 25,000\text{ tokens}}$

3. **節奏 C：切換論點審視（主力模型）**
   - 觸發來源與次數：由**節奏 B（1 分鐘整理）**輸出 `topicSwitch.detected = true` 時觸發（見 §7.1）；假設 1 小時切換論點 **4–6 次**（以 **5 次**計）。
   - 單次輸入：系統提示（~350 tokens）＋ 全體論點列表（隨會議增長，平均 ~1,000–1,800 tokens）＋ 滾動摘要（~700 tokens）＋ 最近原文（~350 tokens）$\approx$ **2,400–3,200 input tokens**。
   - 單次輸出：全體論點重寫／合併／更新結果 $\approx$ **500–800 output tokens**。
   - 1 小時小計（以 5 次計）：
     - Input：$5 \times (2,400 \text{–} 3,200) = \mathbf{12,000 \text{–} 16,000\text{ tokens}}$
     - Output：$5 \times (500 \text{–} 800) = \mathbf{2,500 \text{–} 4,000\text{ tokens}}$

4. **互動 D：三個按鈕（深入／拓展／收斂，主力模型）**
   - 觸發次數：假設 1 小時手動點擊 **6 次**。
   - 單次輸入：~1,500 tokens；單次輸出：~250 tokens。
   - 1 小時小計：Input $= 6 \times 1,500 = \mathbf{9,000\text{ tokens}}$，Output $= 6 \times 250 = \mathbf{1,500\text{ tokens}}$。

### 3.3 合計與 Token 算式（單價為假設值，選定模型後以官方價目重算）

- **總呼叫次數**：$288 + 50 + 5 + 6 =$ **349 次／小時**（依無新發言與切換頻率約 **346–350 次／小時**，其中約 83% 為 10 秒輕量檢查）。
- **輕量模型 Token 合計（288 次）**：
  - **Input**：$288 \times (500 \text{–} 600) =$ **`144,000 – 172,800 tokens`**
  - **Output**：$288 \times (60 \text{–} 100) =$ **`17,280 – 28,800 tokens`**
  - 試算參考（假設值，未驗，選定模型後以官方價目重算：Input `$0.10–$1.00 / 1M`、Output `$0.40–$5.00 / 1M`）：
    $(0.144\text{–}0.1728) \times (\$0.10\text{–}\$1.00) + (0.01728\text{–}0.0288) \times (\$0.40\text{–}\$5.00) \approx \$0.021\text{–}\$0.32\text{ USD / 小時}$（僅供試算參考）。
- **主力模型 Token 合計（50 + 5 + 6 = 61 次）**：
  - **Input**：$(72,500\text{–}92,500) + (12,000\text{–}16,000) + 9,000 =$ **`93,500 – 117,500 tokens`**
  - **Output**：$(15,000\text{–}25,000) + (2,500\text{–}4,000) + 1,500 =$ **`19,000 – 30,500 tokens`**
  - 試算參考（假設值，未驗，選定模型後以官方價目重算：Input `$1.00–$5.00 / 1M`、Output `$5.00–$20.00 / 1M`）：
    $(0.0935\text{–}0.1175) \times (\$1.00\text{–}\$5.00) + (0.019\text{–}0.0305) \times (\$5.00\text{–}\$20.00) \approx \$0.19\text{–}\$1.20\text{ USD / 小時}$（僅供試算參考）。
- **1 小時總 Token 估算結論**：
  - **總 Input**：$(144,000\text{–}172,800) + (93,500\text{–}117,500) =$ **`237,500 – 290,300 tokens / 小時`**
  - **總 Output**：$(17,280\text{–}28,800) + (19,000\text{–}30,500) =$ **`36,280 – 59,300 tokens / 小時`**
- **依所選方案的費用／額度計法**：
  - **方案 A（擴充直連按量計費 API）**：依上述假設單價試算，合計約 **`$0.21 – $1.51 USD / 小時`**（輕量 `$0.021–$0.32` ＋ 主力 `$0.19–$1.20`；單價為假設值、未驗，實際費用依選定模型之官方價目與是否命中 Prompt Caching 重算為準）。
  - **方案 C（Mac 本機小程式經 Native Messaging 與 Gateway `data=real` 走既有訂閱額度，如 `ollama-cloud`）**：**無額外按量 API 帳單（邊際現金費用 $0，費用走既有訂閱額度）**，改為消耗訂閱週／日額度。1 小時消耗量級為 **349 次請求、Input `237,500 – 290,300 tokens`、Output `36,280 – 59,300 tokens`**；因具體方案週額度上限目前**未知**，若以 Gateway `GET /v1/usage` 於會議前後差值量測，須注意 **`/v1/usage` 欄位未驗；共用訂閱的差值會被他人用量污染，量測需在無其他用量時做或僅作量級**。
  - **分層前提未驗與單一模型重算（M3）**：方案 C 的輕量／主力兩層分流是否可用，須查閱 Gateway 文件確認（`resolve` 的 `role`／`model` 參數或 `/v1/roles/{role}`，**未驗**）。若確認 Gateway 僅能回傳單一模型（全數 349 次皆用同一模型），總 Token 仍為 **Input `237,500 – 290,300`、Output `36,280 – 59,300`**；若以單一主力模型假設單價（Input `$1.00–$5.00 / 1M`、Output `$5.00–$20.00 / 1M`）重算，按量計費約升為 **`$0.42 – $2.64 USD / 小時`**（方案 C 則全數消耗該單一訂閱模型額度）。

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
  - 被併論點 A 的 `background` 與 `conditions` 視關聯性整併進目標論點 B（受 5／1／5 上限裁切）；`purpose` 維持目標論點 B 原有 1 條（固定 1 條不追加，若 A 的目的具補充性則改寫濃縮進 `rollingSummary`），A 的 `conclusion`（若有）與剩餘細節一併收斂進 `rollingSummary`（不覆寫 B 的 `conclusion`）。狀態為 `merged` 的論點保留自己的欄位資料，但不參與 B 的欄位上限裁切；UI 可預設折疊或標示已併入（呈現方式由 UI／UX 設計師定案），離題判斷與後續審視可據此保留完整脈絡。

---

## 5. 會議開始前是否填目的與背景（設計要回答 #5）

> **註明**：因 `FATESAIKOU/MyPMO#799` 為私人倉庫無法讀取，本設計依指示將此項目當作**「可選的開場表單（Optional Pre-meeting Form）」**處理。

- **設計方式**：
  - 在點擊「開始」錄音前，AI 會議支援區提供**預設展開、可留空**的「會議目的（1 條）與背景（選填）」輸入區（具體折疊／收起版面呈現由 UI／UX 設計師定案）。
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

1. **核心原則**：**AI 失敗絕對不可影響本機字幕錄音、計時與 `.txt` 匯出**。
2. **常見異常處理**：
   - **本機小程式未啟動／未安裝（方案 C，Native Messaging 連線失敗）**：擴充呼叫 `chrome.runtime.sendNativeMessage` 失敗（如 host not found 或 helper 異常退出）時，AI 狀態顯示「ローカル補助アプリ未起動／未導入（本機輔助程式未啟動或未安裝）」，暫停自動呼叫並提供重試按鈕與**「確認已執行安裝腳本並註冊 Native Host」**提示；保留最後一次成功的論點狀態不清空。
   - **Gateway 無可用付費管（方案 C，`409 no_candidate`）**：小程式回報無符合 `data=real` 政策之可用訂閱管，AI 面板提示暫無可用付費額度／冷卻中，停止自動輪詢並保留既有畫面狀態。
   - **離線／網路斷線（`navigator.onLine === false` 或網路錯誤）**：AI 狀態顯示「オフラインのため AI 一時停止」，暫停週期呼叫；恢復連線後依設定自動或手動恢復。
   - **API 429 / 5xx / 請求逾時**：
     - **雙跳逾時配置（L4）**：擴充端單次 timeout 為 10 秒檢查 `5s`、整理／審視／按鈕 `15s`；**helper 內部各段 timeout 總和必須小於擴充端**（10 秒檢查：`resolve <= 1s` ＋ 上游推論 `<= 3.5s`，總和 `4.5s < 5s`；整理／審視／按鈕：`resolve <= 1s` ＋ 上游推論 `<= 13s`，總和 `14s < 15s`），避免擴充已放棄而 helper 仍在背景消耗額度。此預算**不含 helper 冷啟動時間（未驗）**；若實測冷啟動過長，需放寬擴充端 timeout。
     - **退避與冷卻（M4）**：採有限退避（例如連續失敗 3 次後拉長間隔或暫停自動呼叫），保留最後一次成功的論點狀態在畫面上，不清空既有資料。方案 C 預設不呼叫 Gateway `cooldown`（待與 LGW 確認，未驗），故上游 429 時由 helper／擴充端自行退避。
   - **401 / 403（金鑰或權限無效）**：立即停止自動呼叫，**helper 只回傳固定錯誤碼，不轉送上游回應本文或標頭**（防憑證資訊外洩）；擴充端提示檢查本機 Gateway／Mac 名冊設定（方案 C）或檢查設定頁金鑰／端點（方案 A）。
   - **JSON 解析失敗**：記錄錯誤並丟棄該次髒輸出，維持畫面上的上一版合法狀態；不將無效內容覆寫進 `topics`。

---

## 9. 模組切割（沿用 `DESIGN.md §4` 風格）

延續 `chrome-stt-extension/js/` 無建置工具、原生 ES Modules、純函式優先的風格，建議新增以下模組（皆可用 `node --test` 驗證）：

| 新增模組 | 職責 | `node:test` 可測性 |
|---|---|---|
| `js/ai-state.js` | 定義 `MeetingState` 初始化、論點新增／切換／更新、欄位上限裁切（5/1/5 條）、`offTopicAlert` 與 `proposal` 狀態純函式更新 | **完全純函式**，可直接測狀態轉換與邊界正規化 |
| `js/rolling-summary.js` | 計算未摘要原文視窗、判斷是否達摘要更新閾值（token／時間）、組裝最近原文片段 | **完全純函式**，可直接測滑動視窗與游標推進 |
| `js/ai-prompt.js` | 依節奏（離題／1 分鐘整理／切換審視／三按鈕）與 `lang`（`ja-JP`／`en-US`）組裝 Prompt（分析與提案固定繁體中文台灣用語、`suggestedLine` 跟隨會議語言）與 JSON Schema 指令、解析與驗證模型回傳 JSON | **完全純函式**，可直接測 prompt 組裝與格式錯誤容錯 |
| `js/ai-scheduler.js` | 管理三種節奏計時與「無新發言不呼叫」游標檢查、暫停／恢復與 single-flight 互斥控制（時間與 timer 由外部注入） | **純函式／依賴注入**，可用假時鐘測跳過與退避邏輯 |
| `js/ai-client.js` | 依選定方案封裝呼叫：方案 C 透過 `chrome.runtime.sendNativeMessage` 呼叫本機 helper（金鑰邊界見 §1.1–§2，不開回送埠、不發起 `fetch`）；方案 A 以 `fetch` 連供應商付費端點並執行付費模型白名單檢查。統一處理 timeout、`AbortController` 與「正在送出」狀態回呼 | **可注入 mock `sendNativeMessage`／`fetch`** 測逾時、401/409/429 降級與直連白名單檢查 |

- **Native Messaging 契約（方案 C，供 `d2` 以 mock 驗證，並供 `c-helper` 於 #68 結束後實作）**：
  - **Host 名稱**：`com.usefulscripts.chrome_stt_helper`（Native Host manifest 置於 Chrome `NativeMessagingHosts` 目錄，`allowed_origins` 限定 `chrome-extension://<extension-id>/`）。
  - **請求 JSON（擴充 → helper）**：`{ "action": "infer", "requestId": "<uuid>", "role": "fast" | "main"（`role` 對應 Gateway 的分層方式待確認，未驗，見 §1.2），"timeoutMs": 3500 | 13000, "messages": [...] }`（另支援 `{ "action": "ping" }` 健康檢查）。
  - **回應 JSON（helper → 擴充）**：成功回 `{ "ok": true, "requestId": "<uuid>", "data": <structured-json> }`；失敗回 `{ "ok": false, "requestId": "<uuid>", "errorCode": "NO_CANDIDATE" | "UPSTREAM_401" | "UPSTREAM_429" | "UPSTREAM_5XX" | "TIMEOUT" | "INTERNAL_ERROR" }`（絕不回傳上游回應本文、標頭或憑證）。

> 若本人選定**方案 C**，除上述擴充模組外，另需於專案新增獨立的 **Mac 本機小程式模組**（經 Chrome Native Messaging stdio 由 `allowed_origins` 限定擴充呼叫、支援本機 stdin 測試訊息除錯（僅開發旗標下，release 移除）、每次請求呼叫 `GET /v1/resolve?data=real` 並僅於記憶體持有憑證轉發推論、僅回固定錯誤碼、附 Native Host manifest 安裝腳本）。

---

## 10. 實作拆單建議（PR 切分與層級標註）

待本人拍板 §11 唯一待決項後，依 `AGENTS.md` 工單規則（一個 PR 做得完為 `層級:d`、好幾步才為 `層級:c`），建議將擴充端拆分為 3 個 **`層級:d`** 子單，並將方案 C 的 Mac 本機小程式獨立成 1 張 **`層級:c`** 子單：

1. **d1（`層級:d`）：AI 會議核心純函式與排程（無 UI 變動）**
   - 實作 `ai-state.js`、`rolling-summary.js`、`ai-prompt.js`、`ai-scheduler.js` 與對應 `tests/*.test.js`（`node --test` 全數通過）。
   - 不改動現有 `app.html` 與既有錄音流程；單一 PR 可完成，故標 `層級:d`。
2. **c-helper（`層級:c`，僅方案 C 需開）：Mac 本機小程式（獨立執行單元）**
   - **為何不是 `b` 與 `層級:c` 理由**：本專案已有 `chrome-stt-extension` 功能組，本小程式僅為該功能組的本機推論輔助擴張（非獨立新設功能組）；因包含多步實作：（a）Native Messaging stdio 骨架與本機 `stdin` 測試除錯模式；（b）`GET /v1/resolve?data=real` 整合、分層確認、內部 timeout 與固定錯誤碼回傳；（c）NM manifest（含 `allowed_origins`）與安裝腳本（前置需先完成 Mac 名冊登記），非單一 PR 可一次收尾，故判 `層級:c`（**註記：最終層級由 PMO 判定**）。
   - **PMO 排程註記**：依 `AGENTS.md` 規定，本專案同時進行中的 `b`、`c` 合計最多 1 張（目前已存在 `#68` 這張 `b`）；因此本張 `層級:c` 實作工單**須待 `#68` 結束後再開工，或由 PMO 另行排程／議定**。
3. **d2（`層級:d`）：擴充端 AI Client、權限、CSP 與測試更新**
   - 實作 `ai-client.js`、`manifest.json` 權限／CSP 調整與失敗降級邏輯；單一 PR 可完成，故標 `層級:d`。
   - **與 `c-helper` 並行約定**：`d2` 單獨開工，以 mock `sendNativeMessage` 依 §9 契約驗證，不需等 `c-helper`；`c-helper` 因受 b／c 同時一張的限制，於 `#68` 結束後另開（不與 `d2` 並行）；實機聯調在 `c-helper` 合併後的獨立驗收步驟進行。
   - **依本人選定方案對應實作**：
     - 若選**方案 C**：權限清單補上 **`nativeMessaging`**（不申請任何網路 `host_permissions`，維持 `connect-src 'none'`），金鑰邊界依 §1.1–§2。
     - 若選**方案 A**：申請 `optional_host_permissions`、移除衝突之 `connect-src 'none'`，並實作 `chrome.storage.local` 金鑰設定頁（`<placeholder>` 欄位、一鍵清除金鑰）、付費模型 UI 白名單與設定頁明確警語。
   - **必改測試**：依選定方案更新 `tests/manifest.test.js`（方案 C 測 `nativeMessaging`、無網路 `host_permissions`；方案 A 測 `optional_host_permissions` 與 `fetch(` 斷言），並以單元測試驗證對應方案之安全把關（NM 契約／錯誤碼處理或直連白名單）。
4. **d3（`層級:d`）：會議支援 UI 整合與 README 更新**
   - 依 UI／UX 設計師定案版面更新 `app.html`／`app.css`／`app.js`（字幕辨識、AI 論點／背景目的條件／三按鈕／離題提示／預設展開可留空之會前表單／傳送狀態指示與「確認已執行安裝腳本並註冊 Native Host」降級提示），並更新 `README.md`；單一 PR 可完成，故標 `層級:d`。
- **獨立驗收步驟（非 PR 產出）**：d3（及方案 C 之 c-helper）合併後，另行執行雙語（`ja-JP`／`en-US`）真機會議流程與 NM 實機聯調實測（若採方案 C，於會議前後以 `GET /v1/usage` 觀察額度差值——**註：`/v1/usage` 欄位未驗；共用訂閱的差值會被他人用量污染，量測需在無其他用量時做或僅作量級**；若實測發現需跨多步修正之問題，另開工單處理）。

---

## 11. 決策彙整（待本人選定 1 題＋已決定事項）

### 11.1 待本人選定事項（僅 1 題）

1. **AI 來源（方案 A vs 方案 C）**（規格與憑證邊界見 §1.1–§2）：
   - **方案 C（Mac 本機小程式經 Native Messaging 唯一通道與 Gateway `resolve`，PMO 傾向）**：無回送埠、無共享 token、無 `launchd` 常駐；Chrome 在需要時依 manifest 以 stdio 啟動 helper，擴充僅申請 `nativeMessaging` 權限（零網路 `host_permissions`、不存供應商／Gateway 金鑰），走既有訂閱額度（`data=real` 強制排除免費管）；前置需由本人／PMO 完成 Mac 名冊登記（見 §1.2）。
   - **方案 A（擴充直連供應商）**：零本機安裝，但 API Key 明文存於 `chrome.storage.local`、按量計費，且無閘道排除免費模型，全靠擴充 UI 白名單＋警語把關。

### 11.2 已決定事項（本人已選／PMO 同意）

- **網路原則修訂**：同意修訂 [DESIGN.md](./DESIGN.md) 原則為「音訊留本機不外傳；唯有在 AI 支援開關開啟時，已辨識之逐字稿文字與會議脈絡（滾動摘要、論點結構、開場目的與背景）才會送往經 LLMGateway 選定的付費端點（方案 C）或使用者設定的端點（方案 A）」，並放行 `tests/manifest.test.js` 對應權限與 `fetch` 斷言更新。
- **網路權限策略**：未開 AI 時不發起任何對外連線；方案 C 僅申請 **`nativeMessaging`**（零網路 `host_permissions`，維持 `connect-src 'none'`），方案 A 採 **`optional_host_permissions`**。
- **會前表單預設狀態**：**預設展開、可留空**。
- **AI 輸出語言**：論點／背景／目的／條件／提案／離題說明與三按鈕產出用**繁體中文（台灣用語）**；「可以直接說出口的那句（`suggestedLine`）」用**會議語言（日文／英文）**。

### 11.3 未驗項目彙整

以下項目於設計階段尚未實機驗證，實作與驗收時須逐項確認：
1. **Native Messaging 行為與單則訊息大小上限**（§1.2）：Chrome 依 manifest 啟動 helper 之生命週期、本機 `stdin` 除錯模式，以及單則訊息上限（據文件 helper → Chrome 約 1 MB、Chrome → helper 約 4 GB，**未驗**）。
2. **Gateway API 契約、憑證效期與錯誤處理**（§1、§1.2、§3.3、§8）：`GET /v1/resolve?data=real`、`resolve` 憑證無 Gateway 側效期（LGW 回覆，**未驗**）、輕量／主力分層呼叫方式（`resolve` 參數或 `/v1/roles/{role}`，**未驗**）、上游 429 是否需回報 `POST /v1/subscriptions/{id}/cooldown`（**未驗**）、`/v1/usage` 回傳欄位與共用訂閱差值污染（**未驗**），以及上游錯誤格式不轉送之假設（**推論，未驗**）。
3. **延遲目標與費用試算單價**（§1.1、§3.1、§3.3）：NM stdio IPC `< 5ms` 估計、輕量／主力模型端到端延遲目標，以及按量計費試算單價（假設值，**未驗**）。
4. **本機語音辨識實測前提**（§0.2、§10）：`SpeechRecognition` `processLocally`／`available`／`install` 沿用 [DESIGN.md §3](./DESIGN.md) 規範；雙語（`ja-JP`／`en-US`）真機會議全流程與 NM 實機聯調待 §10 獨立驗收步驟實測。
