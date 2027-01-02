# redpen 設計：在瀏覽器圈選成果物，把意見交回給 AI

狀態：已實作。本檔是行為與介面的依據；改介面先改本檔。

`redpen <檔案…>` 開瀏覽器，使用者點元素或拖框、寫意見、按「送出」；指令印出 JSON，並存下畫好紅框的截圖。圈選的共用邏輯之後給手機 App 用。

## 1. 主要決定

| 事 | 決定 | 理由與代價 |
|---|---|---|
| HTML | 用無頭 Chrome 拍成圖再圈，不開活網頁 | 各檔型同一套畫面；不在不可信頁面上疊圈選層。代價：要點開的選單、分頁、hover 拍不到；頁內捲動區只拍到看得到的部分；寬固定 1280 CSS px |
| 長 HTML | 算一頁，拍圖在內部分塊 | 框座標就是原頁座標 |
| 改前改後對照、語音輸入 | 第一版不做 | 再跑一次指令看新版；打字或用系統聽寫 |
| 語言 | Node ≥22、ES module＋JSDoc、零 npm 套件、不用建置 | 共用塊要是 JS；CDP 走 `--remote-debugging-pipe` |
| 輸出 | 預設在 `/tmp` 開新資料夾，可用 `--out` 指定 | 見第 4 節 |
| 草稿 | 放在家目錄下的狀態資料夾，不放 `/tmp` | `/tmp` 會被系統清掉 |
| 上限 | 全部檔合計 100 塊（PDF 一頁、圖一張、長網頁每 4000 CSS px 各算一塊）；圖片寬、高各不超過 65535 px | 超過就分幾次開；圖片先縮小 |
| 沒意見 | 按「不送了」，不另做「沒問題」按鈕 | 呼叫端分不出滿意還是沒看，要問使用者 |
| 分頁關掉 | 30 秒沒接回來視同「不送了」 | |
| 同一個檔開兩次 | 後開的接手，不用鎖檔 | 見第 10 節 |

**不支援（第一版）**：DOCX／XLSX（沒有需求）、SVG（可帶程式，請包進 HTML）、HEIC（Chrome 解不了）、舊 `.ppt`、拖拉或貼上開檔、整批重設、程式碼上色。

**需要的外部工具**：Google Chrome（一定要）；`pdftoppm`＋`pdftotext`（PDF）；`officecli`（PPTX，`brew install officecli` 或 `npm install -g @officecli/officecli`，在 1.0.169 測過）。缺了就結束碼 1 並說明怎麼裝；只開圖片不需要後兩者。路徑用 `REDPEN_PDFTOPPM`、`REDPEN_PDFTOTEXT`、`REDPEN_OFFICECLI` 指定，沒設就找 `PATH`。

## 2. 模組與依賴

- `ui/io-shell.js`：訊息通道的 RedpenIo 接頭，不 import 其他模組。
- `ui/phone.js`：組裝訊息通道和畫面，只依賴 app 與 io-shell。
- `ui/phone.html`：手機入口，無 inline script，使用嚴格 CSP。

```
redpen/
  redpen.mjs      進入點：參數、子指令、訊號、結束碼、發布點
  core/           共用塊（core.js、core.d.ts、vectors.json；不 import 任何東西）
  lib/store.mjs   資料夾、權限、快照、草稿版號、清理、原子寫入
  lib/chrome.mjs  找 Chrome、pipe CDP、隔離旗標
  lib/render/     檔型判斷；html（含文字檔）、image（含 `render` 的畫紅框）、pdf、pptx；run（起外部工具）
  lib/server.mjs  loopback HTTP、碼與 token、路由、存活偵測
  lib/result.mjs  驗證送來的東西、送出計畫、核對截圖、組 JSON
  lib/desktop-core.mjs  電腦版專用的規則：接回（rebind、restore）、截圖切法（planShots）、回饋組裝（buildFeedback）；型別 desktop-core.d.ts，向量 desktop-vectors.json
  lib/reply.mjs   讀手機回覆的 redpen.json
  lib/hold.mjs    只供測試的停點（沒設 REDPEN_TEST_HOLD 就不動作）
  lib/safe.mjs    印到 stderr 或錯誤訊息前，把控制字元跳脫掉
  lib/skill.mjs   安裝、移除、查看 AI 工具的 skill
  ui/             index.html、desktop.js（電腦版入口）、app.js（組裝）、logic/（狀態與決定）、view/（畫面）、io-http.js（電腦版的傳輸）、shared-files.json（手機會一起拷的檔）、style.css
  package.json    只有 `"type": "module"`
  test/  README.md  AI-USAGE.md  DESIGN.md
```

| 模組 | 負責 | 不做 |
|---|---|---|
| `redpen.mjs` | 流程順序、結束碼、訊號、改名 `feedback.json`、唯一寫 stdout 的地方 | 解析檔案、HTTP |
| `render` | 輸入快照 → `{kind, type, warnings, pages:[{width, height, tiles:[{png, y, height}], items}]}`，頁面圖放記憶體 | 知道 UI、草稿、結果 JSON |
| `server` | 傳輸與驗身分；把請求交給傳進來的回呼 | 存檔、組 JSON、拍圖 |
| `store` | 本機資料（草稿、輸出、工作資料夾） | 知道 HTTP、碰 skill 位置 |
| `result` | 驗證、送出計畫、組最後結果並寫出（用 `core` 與 `desktop-core`；圈選與 `render` 共用） | 畫圖 |
| `desktop-core` | 電腦版專用的接回、截圖切法、回饋組裝（為什麼不在 `core`：手機回覆不用，C-200） | 畫圖、讀寫檔、UI |
| `reply` | 讀 `redpen.json`、檢查外形 | 讀圖、寫任何檔 |
| `skill` | 由 `AI-USAGE.md` 產生 `SKILL.md`、判斷既有檔、寫入與移除 | 其他任何事 |
| `ui/app.js` | 組裝：建立存檔（`sync`）、接上 logic 與 view、匯出 `mount(io, host?)` → `{ back, flush, dirty }`（`host` 見第 10 節） | 做決定、碰網路、讀 token、組 JSON、顯示任何原始 HTML |
| `ui/logic/state.js` | 選頁、小框、復原、未送出、能不能換頁、開始位置、狀態代碼、意見的 id；只回代碼與數字，不含中文 | 碰 DOM、網路、計時器、量尺寸（C-170） |
| `ui/logic/sync.js` | 草稿的存、重試、送出前確認存好；傳輸、通知、計時器用參數傳進來 | 碰網路、畫面（C-174） |
| `ui/logic/gesture.js` | 指標畫面座標、圈選與雙指縮放的純計算 | 畫面、捲動、計時器 |
| `ui/view/screen.js` | 檔案與頁的清單、頁縮圖、意見清單、狀態列的字句、換頁與跳到意見 | 畫圖、小框的位置 |
| `ui/view/canvas.js` | 分塊畫布、畫框、座標換算（圖經 `io.tile`） | 決定選哪頁、存與送 |
| `ui/view/tiles.js` | 解碼圖的快取與釋放 | 圈選、捲動 |
| `ui/view/touch.js` | 觸控事件與純手勢邏輯接線 | 儲存、傳輸 |
| `ui/view/editor.js` | 小框：開、收、存成一則、位置、整頁意見；觸控的框旁捲動（`adjustForKeyboard`）與點選命中（`selectPoint`） | 存草稿的傳輸 |
| `ui/view/input.js` | 滑鼠（綁在 `#sheet`）、觸控（綁在 `#stage`）、鍵盤、按鈕與短語的接線 | 決定（由 logic 與其他 view 檔做） |
| `ui/view/submit.js` | 確認框、送出（截圖由畫面畫、上傳經 `io`）、不送了 | 傳輸的細節 |
| `ui/view/deps.js`、`ui/view/dom.js` | 共用的接頭（`io`、`sync`、重畫、存檔）與 DOM 小工具 | 決定 |
| `ui/io-http.js` | 連本機服務：token、路徑、標頭、存活連線（C-165、C-166） | 畫面、存檔狀態 |
| `ui/desktop.js` | 電腦版入口：建立 `io`、呼叫 `mount`、離頁與回頁的事件 | 畫面邏輯 |

依賴（由外往內，C-169）：`ui/logic` 只 import `logic`、`core`；`ui/view` 只 import `logic`、`view`、`core`；`ui/app.js` 只 import `logic`、`view`、`core`；`io-http.js` 不 import 畫面。`view` 內的檔共用 `deps.js` 的接頭，不互相 import 成循環。依賴（無環）：`redpen → {render, server, store, result, skill, chrome, core, desktop-core, hold, safe, reply}`；`render → {chrome, core}`（用 `redpen` 開好傳進來的瀏覽器；`pptx` 另用 `page` 開分頁、`run` 起 officecli）；`result → {core, desktop-core, store, hold}`；`desktop-core → core`；`store → hold`；`ui → core`（經 `server` 供應）。`server → safe`；`chrome → safe`；`server` 不 import `render`、`store`、`result`。`core`、`skill`、`hold`、`safe`、`reply` 只用自己與 Node 內建。

| SOLID | 結果 |
|---|---|
| S、I | 符合：上表各一件事；`server` 只收用到的回呼 |
| O | 符合：加檔型＝`render` 加一個轉換器；JSON 只加欄位 |
| L | 符合：各轉換器回同一個形狀；`element`／`line` 的差別只在 `desktop-core` 的 `buildFeedback` |
| D | 部分不符：`render` 直接用 `chrome` 與外部工具，不抽介面（只有一種實作，測試換執行檔就夠） |

## 3. 指令

```
redpen [--no-open] [--out <資料夾>] [--] <檔案> [<檔案> …]
redpen render --marks <檔|-> [--out <資料夾>] [--] <圖片> [<圖片> …]
redpen skill install | remove | status
redpen --help | --version
```

副檔名（不分大小寫）：`.html .htm`／`.pdf`／`.pptx`／`.png .jpg .jpeg .webp .gif`（GIF 取第一格）／`.txt .md .markdown`。第一個參數是 `skill` 或 `render` 時是子指令。

| 結束碼 | 何時 | stdout |
|---|---|---|
| 0 | 送出並發布，JSON 寫完 | 一個 JSON＋換行，沒有別的 |
| 2 | `render` 的回覆是「不送了」；**發布前**按「不送了」、Ctrl-C、SIGTERM、SIGHUP、分頁關掉 30 秒沒回來 | 空 |
| 1 | 用法錯、檔案打不開／不支援／重複、`--out` 不能用、缺工具、轉檔或拍圖失敗、超過上限 | 空 |
| 1 | 已發布但 stdout 寫不完；`feedback.json` 是完整的 | 可能不完整 |

- 順序：檢查參數與檔案 → 佔好輸出資料夾 → 轉好**所有**檔 → 接手草稿 → 開瀏覽器。任一步失敗整批結束。
- 佔好輸出資料夾時固定先印 `redpen: dir <輸出資料夾真實路徑>`，之後是網址、警告、錯誤；在那之前就失敗的（用法、圖檔或回覆檔檢查）和 `--help` 沒有這行。檔名裡的控制字元要跳脫。
- 瀏覽器：macOS `open -a "Google Chrome"`，Linux 找 `google-chrome`。`--no-open` 或開啟失敗就印網址、繼續等。
- 無頭 Chrome 開得起來但不回應：`launch(extra, {signal})` 等第一個指令（`Browser.getVersion`）最多 30 秒。超過或 `signal` 中止 → 主行程直接 `SIGKILL`、照 `close()` 刪暫存設定檔、拋錯；`redpen` 傳「收到訊號就中止」的那個 signal。逾時 → 1、訊息說 Chrome 幾秒沒回應並提示 `CHROME`；中止 → 2。只管第一個回覆，之後卡住不在這一條。（測試用 `REDPEN_START_TIMEOUT_MS` 改短上限；不是設定項，`--help` 與 README 不寫。）
- 沒有人打開過網址時一直等。開過又全部斷線：30 秒內任一條接回就繼續。有沒存完的意見或小框裡有字時，離開頁面前瀏覽器先問。頁面在 `pagehide` 主動中斷存活連線、`pageshow` 重連（只導到別頁時不這樣做就偵測不到）。
- 兩個指令同時跑各用隨機埠。
- **輸入快照**：啟動時每個檔讀一次，雜湊、轉檔、拍圖都用那一份。送出時重讀原檔，不同或不見就 `changed: true`。HTML 旁邊的素材只在拍圖時讀，之後的變動不追蹤。
- **一次開很多張圖**：順序同參數（檔名請補零，如 `slide-01.png`）。整批只啟動一次無頭瀏覽器，圖片不重拍。

### 手機回覆轉結果（`redpen render`）

手機 App 圈完只回傳一個 `redpen.json`（意見與座標，沒有紅框圖）；`render` 用原圖在本機產出和圈選指令相同的結果。圖片參數是當初給手機的**全部**原圖、順序相同。只收 PNG、JPEG、WebP、GIF，圈選指令之後支援的其他檔型不會自動跟著開放。

```json
{"v":1,"count":23,"pages":[
  {"i":2,"sha256":"<64 個小寫十六進位>","width":1200,"height":1600,
   "marks":[{"box":[120,340,200,80],"itemId":null,"label":"這個位置","comment":"字太小","input":"phrase"}]}]}
```

不送了：`{"v":1,"cancelled":true,"pages":[]}`。平常的回覆沒有 `cancelled`，省略＝沒取消。

- `count` 是那一批的張數；`pages` 只列有意見的圖，`i` 是第幾張（從 1）。
- `width`、`height`、`box` 是 **EXIF 轉正後**的原圖像素；`box: null` 是整張。`itemId` 省略或 null（`reply` 補成 null；每則只取 `box`、`itemId`、`label`、`comment`、`input`）。意見的其他限制同第 6 節。`n` 照 `marks` 順序。不認得的欄位忽略。
- 順序：
  1. 讀回覆：超過 5MB 就停（邊讀邊算，不整份讀完才檢查）。
  2. 解析 JSON，看 `v` 與 `cancelled` 的型別；`cancelled: true` → 2，其他欄位不看。
  3. 檢查 `count`、`pages` 外形、圖檔、張數、有意見的圖的 `sha256`、每則意見。
  4. 佔好輸出資料夾、啟動無頭 Chrome。
  5. 逐張照參數順序：沒意見的只解碼（`renderImage`，確認解得開）；有意見的先用回覆的寬高規劃（`planFile`），再交 `renderShots(browser, bytes, ext, {width, height, shots, marks})`，在**同一個分頁**解碼、核對寬高、畫紅框（不符就拋錯）。每張圖只送進 Chrome 一次。
  6. 全部通過才寫檔；發布前做和圈選相同的 `changed` 檢查（重讀每張原圖，不同或不見就 `true`）；發布、stdout。
- 不監聽埠、不開視窗、不碰草稿。
- 第 5 步的 `renderImage`、`renderShots` 和開檔時的轉檔一樣，與「收到停止」競速：收到訊號不等拍完，收尾時關 Chrome。
- 只有**有意見的圖**核對內容（`sha256`、寬高）；沒意見的只靠張數（仍要解得開）。有意見的圖在回覆回來前改過就整批失敗（意見文字仍在 `redpen.json` 裡）。

## 4. 輸出資料夾、工作資料夾、草稿

三個地方。redpen 建的資料夾 0700、寫的檔 0600（不論 umask）；`--out` 指到使用者原有的空資料夾時，它的權限不動（可能是 0755：別的帳號看得到檔名，看不到內容）。

| | 位置 | 內容 | 誰刪 |
|---|---|---|---|
| 輸出 | 預設 `/tmp/redpen-XXXXXX`；或 `--out` | 紅框截圖、`feedback.json` | 預設位置：作業系統（重開機或定期清理，時間不保證）；`--out`：使用者。redpen 不刪已發布的結果 |
| 工作 | 系統暫存下用 `mkdtemp` 隨機名新開一個 | 要給外部工具讀的輸入快照、Chrome 臨時設定檔 | 指令結束時（PDF 的快照與中間檔轉完檔就刪，不等使用者圈完）；`kill -9` 後留給系統清 |
| 草稿 | `${XDG_STATE_HOME:-~/.local/state}/redpen/drafts/`（`REDPEN_STATE_DIR` 可覆寫） | 意見（含已送出的） | 超過 30 天沒動，下次啟動時刪 |

**預設輸出資料夾**：先解開 `/tmp` 的真實路徑（macOS 上 `/tmp` 是指到 `/private/tmp` 的連結），在底下用 `mkdtemp` 新開。名字隨機、每次都新、撞到既有的名稱（含連結）不會沿用。別的帳號看得到資料夾名稱，看不到內容。

**`--out <資料夾>`**（相對路徑以目前位置解析）

| 情況 | 行為 |
|---|---|
| 不存在、上一層存在 | 建 0700 |
| 是空資料夾、自己擁有、群組與其他人不可寫 | 直接用，不改它的權限 |
| 非空、是檔案、本身是連結、上一層不存在、不能寫、別人的、群組或其他人可寫 | 結束碼 1，什麼都不動 |

- 要求空資料夾，是因為「裡面有 `feedback.json`」代表本次已送出，不能和舊結果混在一起。
- 開始時以獨占方式建 `.redpen` 佔住資料夾，兩個指令給同一個路徑只有一個成功。
- **沒發布就結束**：刪掉 redpen 寫的檔；資料夾是它建的也刪掉。刪之前同樣核對身分（下一條）：**資料夾被換掉了，就在那個路徑什麼都不刪**。`kill -9` 會留下，下次同一個 `--out` 會因非空被拒，手動刪。
- 往裡面寫或刪任何檔之前、以及發布前，確認它仍是佔住時的那一個（是資料夾、不是連結、dev／ino 相同）。不是就不寫不刪，當寫入失敗。

**`/tmp` 被清掉時**

| 時間點 | 結果 |
|---|---|
| 圈到一半 | 畫面照常（頁面圖在記憶體）、意見照常存進草稿；送出失敗並說明輸出資料夾不見了。結束後重跑，草稿接得回 |
| 送出後、AI 還沒讀 | 截圖和 `feedback.json` 沒了；stdout 印過的 JSON 還在呼叫端。要重拿：同樣的檔再跑一次，上次的意見會帶回來（標「已送出過」），按「全部再送」再送出 |

**草稿**：以「檔案真實路徑＋內容雜湊」為單位，不認批次：同一個檔、同樣內容就接回，換一組檔案一起開也一樣。內容改過不套用舊圈選（框會對錯地方），stderr 說沒帶過來的裡面有幾則**沒送出過**（逐則算）。輸入檔換了位置也接不回。

- 接回時畫面固定提示「這些是上次寫的，請看框的位置」；頁內的框照存的不動；`element` 只在元素還在、和框仍對得上、名稱相符時保留，否則清成 null（`desktop-core` 的 `rebind`，第 7 節）。
- **頁面變小時**：草稿只認主檔內容，旁邊的素材變了頁面可能變矮，舊的框會超出頁面（照原樣存回會每次都 400）。接回時用 `desktop-core` 的 `restore` 調整：框切到頁內，整個在頁外就改成整頁意見（`box: null`），**意見文字與名稱不動**（整頁化的仍帶原本的名稱，看得出使用者原本指什麼；`element` 是 null）。有調整時 stderr 說幾則，該檔加警告 `marks_moved`（畫面的警告行，見第 8 節）。調整只在記憶體，有任何存檔或送出才寫回草稿。
- **`sent` 記在每一則**。發布後草稿不清空，本次送出的那幾則標 `sent: true`（第 10 節）。使用者改了那一則的字或框就拿掉；`rebind` 清 `element` 不算改。
- **送出過的預設不再送**：畫面標「已送出過」、框用灰色虛線，不算進本次；可逐則或全部按「再送」（即拿掉 `sent`）。理由：重開時常有一批裡某些檔沒改，預設重送會讓 AI 把同一件事再做一次；要重拿結果的情況少，多按一下就好。
- 啟動時先接手這次要開的草稿，**之後**才做 30 天清理。

## 5. 安裝 AI 工具的 skill

`redpen skill install` 把使用說明裝成 skill。只在明確執行這個子指令時寫到家目錄；沒有安裝腳本，其他指令不碰這些位置。

| 裝到 | 讀它的工具 | 依據 |
|---|---|---|
| `${CLAUDE_CONFIG_DIR:-~/.claude}/skills/redpen/SKILL.md` | Claude Code | [skills](https://code.claude.com/docs/en/skills)：個人 skill 在 `~/.claude/skills/<name>/SKILL.md`。`CLAUDE_CONFIG_DIR` [改的是設定資料夾](https://code.claude.com/docs/en/env-vars)；skills 跟著搬是推論 |
| `~/.agents/skills/redpen/SKILL.md` | Codex、Antigravity（`agy`） | [Codex](https://learn.chatgpt.com/docs/build-skills)：使用者層是 `$HOME/.agents/skills`。[Antigravity](https://antigravity.google/docs/customization-discovery/)：全域位置含 `~/.agents/skills/`（App 與 CLI） |

- 兩個位置一起裝，沒有選工具的旗標。安裝後用各工具的 skill 清單確認看得到；看不到就重開該工具。
- Antigravity 中 `~/.gemini/config/skills/` 等位置優先序較高，那裡有同名 skill 會蓋過這一份。`agy` CLI 實際有沒有讀 `~/.agents/skills` 要實測；沒有的話再加一個位置。
- **內容**：唯一來源是 `redpen/AI-USAGE.md`（frontmatter 有 `name`、`description`，內文的 `{{REDPEN}}` 每一處都代入）。安裝時代入 `node '<目前 redpen.mjs 的絕對路徑>'`（單引號跳脫），所以不必在 PATH。路徑含反引號或換行就拒絕、什麼都不寫（會弄壞 Markdown 裡的指令）。代入時路徑裡的 `$` 不可被當成取代語法。搬了 repo 要重裝。
- **版本與歸屬**：檔尾加一行 `<!-- redpen-skill v=<版本> sha256=<64 個小寫十六進位> -->`。標記行是檔案裡符合這個格式的最後一行；雜湊算它之前的全部位元組（含前一行的換行）。這行後面要恰好是一個換行、接著就是檔尾，否則算雜湊不符。

| 既有狀態 | 判斷 | `install` | `remove` |
|---|---|---|---|
| 沒有檔（資料夾不存在或是空的） | 未安裝 | 寫入 | 沒事做 |
| 標記雜湊相符、內容等於這次會產生的 | 最新 | 不動 | 刪 |
| 標記雜湊相符、內容不同 | 舊版 | 更新 | 刪 |
| 有標記但雜湊不符 | 被改過 | 不動、結束碼 1 | 不動、1 |
| 沒有標記；`redpen/` 有別的東西而沒有 `SKILL.md`；`redpen/` 或 `SKILL.md` 是連結；`redpen` 不是資料夾或 `SKILL.md` 不是一般檔 | 別人的 | 不動、1 | 不動、1 |

- 沒有 `--force`；要換掉就自己先移走。
- 一個位置被跳過或寫入失敗不影響另一個，逐位置報結果。只成功一個是接受的結果：兩個位置給不同的工具讀、彼此不相依，把成功的那份收回反而要多一套刪除與還原舊版。排除原因後重跑 `install`，已裝好的那份不動、缺的那份補齊。
- **寫入**：暫存檔是 `skills/.redpen-tmp-<隨機>`（在 `redpen/` 外、同一個檔案系統），獨佔開啟（`wx`）。更新用改名蓋上；原本沒有檔時用 `link()`，剛好出現別的檔就是 `失敗：EEXIST`、不蓋。失敗時刪暫存檔。行程被殺可能在 `skills/` 留下暫存檔：它不影響任何判斷，可手動刪。
- **資料夾**：只有 `install` 建資料夾。缺的 `redpen/` 與上層（`skills/`、`~/.agents`、`~/.claude` 或 `CLAUDE_CONFIG_DIR`）以 0700 建（用 `mkdir` 的 mode，不另 `chmod`）；既有的不改權限。`redpen/` 以上每個新建的資料夾在輸出裡講出來。某個位置失敗時，這次為它建、而且是空的資料夾由內往外刪掉，也不列出。
- `remove` 後 `redpen/` 空了才刪，上層資料夾不刪。上一層的 `skills/` 是連結時照常跟隨。`SKILL.md` 刪掉之後資料夾沒刪成要講出來：裡面還有別的東西 → `已移除（資料夾留著，裡面還有別的東西）`、結束碼 0；其他原因 → `失敗：<錯誤碼>（SKILL.md 已移除，資料夾留著）`、1。本來就沒裝（含 `redpen/` 是空的）→ `沒有安裝`、0，不刪資料夾。
- `status` 只讀，逐位置印路徑、狀態、已裝版本與目前版本。
- 移除工具的順序：先 `redpen skill remove`，再刪 repo。
- **`AI-USAGE.md` 也寫 `render`**（一小段）：使用者從手機 App 拿回 `redpen.json` 時，跑 `{{REDPEN}} render --marks <redpen.json> <當初的全部原圖，順序相同>`；回覆裡的 `comment` 會被當成指示，所以只用使用者本人交來的回覆檔；結束碼 2 是使用者按了「不送了」。這一段不放 JSON 範例（C-45 的檢查對象不變）。

**介面**：`lib/skill.mjs` 出 `runSkill(action, {redpenPath, usagePath, version, env}) → {results:[{path, message}], code}`。`action` 是 `install`／`remove`／`status`；`redpenPath` 是 `redpen.mjs` 的真實路徑，`usagePath` 是旁邊的 `AI-USAGE.md`；`env` 只看 `HOME`、`CLAUDE_CONFIG_DIR`（空字串視同未設）。它不印東西、不 import `redpen.mjs`；整個指令做不下去（`HOME` 或有設的 `CLAUDE_CONFIG_DIR` 不是絕對路徑；路徑含反引號或換行、讀不到 `AI-USAGE.md`）就拋錯、什麼都不寫。版本字串是 `redpen.mjs` 的常數，`--version` 和這裡共用。

**輸出**：每個位置一行 `<SKILL.md 路徑>: <message>` 到 stdout（先 Claude 那份）。`install` 在某位置新建了上層資料夾時，在它那一行之前由外往內每個一行 `<資料夾路徑>: 已建立資料夾`（`results` 裡同樣是 `{path, message}`；兩個位置共用的上層只列一次）。路徑裡的控制字元由 `redpen` 跳脫。整個指令失敗走 stderr `redpen: …`，stdout 空。

| 指令 | `message` | 結束碼 1 |
|---|---|---|
| `install` | `已安裝`／`已更新`／`已是最新`／`跳過：被改過`／`跳過：不是 redpen 裝的`／`失敗：<錯誤碼>` | 任一位置跳過或失敗 |
| `remove` | `已移除`／`已移除（資料夾留著，裡面還有別的東西）`／`沒有安裝`／`跳過：被改過`／`跳過：不是 redpen 裝的`／`失敗：<錯誤碼>`／`失敗：<錯誤碼>（SKILL.md 已移除，資料夾留著）` | 任一位置跳過或失敗 |
| `status` | `未安裝`／`最新（v<版本>）`／`舊版（已裝 v<版本>，目前 v<版本>）`／`被改過（已裝 v<版本>，目前 v<版本>）`／`不是 redpen 裝的`／`失敗：<錯誤碼>` | 任一位置失敗 |
- skill 檔依一般 umask，不套第 4 節的 0600；資料夾照上面的 0700。

## 6. 本機服務 API

只聽 `127.0.0.1:<系統給的埠>`。網址帶一次性的碼 `#c=…`，頁面換成 token（放 `sessionStorage`）後碼作廢。`/api/*` 除 `/api/session` 外都要 `X-Redpen-Token`；`/api/session` 同樣檢查 `Host` 與 `Origin`。

```ts
// Kind、Mark、Numbered、ShotFile、Item、Page 是第 7 節的型別
type Doc       = {files:DocFile[]}
type DocFile   = {name:string; kind:Kind; warnings:string[]; pages:DocPage[]; rev:number; marks:Mark[]; restored:boolean}
type DocPage   = Page & {tiles:{y:number; height:number}[]}
type Plan      = {planId:string; files:{marks:Numbered[]; shots:ShotFile[]}[]}
type ErrorCode = "bad_request"|"unauthorized"|"forbidden"|"not_found"|"too_large"|"internal"
               | "published"|"taken_over"|"stale_page"|"stale_plan"|"missing_shot"
type ApiError  = {error:ErrorCode; message:string}
```

| 方法 路徑 | 請求本體 | 成功 | 錯誤（共通的見下） |
|---|---|---|---|
| `GET /`、`/desktop.js`、`/app.js`、`/io-http.js`、`/style.css`、`/logic/*.js`、`/view/*.js`、`/core/core.js` | — | 200 固定靜態檔（`text/html`、`text/javascript`、`text/css`，`charset=utf-8`） | |
| `POST /api/session` | `{code:string}` | 200 `{token:string}` | 403 碼不對或用過 |
| `GET /api/doc` | — | 200 `Doc` | |
| `GET /api/page/<f>/<p>/<t>` | — | 200 該塊圖的位元組（`image/png`；圖片檔是原檔與它的 `image/*`） | 404 超出範圍 |
| `GET /api/alive` | — | 200 `text/plain`，回應標頭立刻送出，之後不送資料、不結束 | |
| `PUT /api/draft/<f>` | `{baseRev:number, marks:Mark[]}`（整份取代） | 200 `{rev:number}` | 400；409 `published`／`taken_over`／`stale_page` |
| `POST /api/plan` | `{revs:number[]}` | 200 `Plan` | 400（`revs` 長度不等於檔數）；409 `published`／`taken_over`／`stale_page` |
| `PUT /api/shot/<planId>/<name>` | PNG 位元組 | 204 | 400（`name` 不在計畫、不是 PNG、尺寸不符）；413（超過 20MB）；409 `published`／`stale_plan` |
| `POST /api/submit` | `{planId:string}` | 204（發布後同一 `planId` 再送也是 204） | 409 `published`／`taken_over`／`stale_plan`／`missing_shot` |
| `POST /api/cancel` | `{}` | 204 | 409 `published` |

**錯誤**：回應一律是 `ApiError`（`application/json`），代碼在 `error`，409 也一樣；畫面只看 `error`，`message` 是給人看的一句、不含堆疊。依序檢查：`Host` 不符 → 403 `forbidden`；GET 以外的請求 `Origin` 缺或不符 → 403；`/api/*`（`/api/session` 除外）沒帶或帶錯 `X-Redpen-Token` → 401 `unauthorized`；沒有這個路由 → 404 `not_found`；發布後的 `draft`／`plan`／`shot`／`submit`／`cancel` → 409 `published`，不驗本體（`submit` 的 `planId` 與已發布的相同仍是 204）；收 JSON 的路由：本體超過 5MB → 413 `too_large`（`PUT /api/draft` 不設上限），不是合法 JSON 或欄位不對 → 400 `bad_request`。處理中出錯（寫檔失敗等）→ 500 `internal`，行程不結束。409 同時符合多個時取表中寫在前面的。

**索引與名稱**

- `<f>`、`<p>`、`<t>` 都是 `Doc` 裡陣列的索引，**0 起**：`files[f].pages[p].tiles[t]`。`Mark.page` 與 `ShotFile.page` 是 **1 起**（`p+1`）。
- `files[f].name` 是參數檔案的檔名（不含資料夾），只拿來顯示，同名不另外區分。`ShotFile.name` 是第 7 節的截圖檔名，原樣放進 `/api/shot` 的路徑。`files` 的順序同參數；`Plan.files` 與 `revs` 同這個順序，沒意見的檔也占一格（空陣列）。

**意見、版號、接回**

- `marks`：接手讀到的草稿過 `desktop-core` 的 `restore` 之後的結果（Node 端做，畫面不用呼叫），之後被每次 PUT 整份取代；含送出過的（`sent:true`）。畫面 PUT 時原樣帶著 `sent`，改那一則的字或框、或按「再送」就拿掉。
- `restored`：啟動接手時這個檔的草稿裡就有意見（含送出過的）。整個行程不變，重新整理頁面也一樣；`true` 時顯示第 4 節的提示。某一則送出過沒有，看它的 `sent`，不看 `restored`。
- `rev`：草稿版號，畫面只原樣帶回。`baseRev` 用最近一次 `doc` 或 PUT 回應的值；不符 → 409 `stale_page`。
- 驗證（C-32）：`page` 在 1…頁數；`box` 是 null 或頁內的四個有限數、寬高 ≥1；`itemId` 是 null 或該頁元素的 `id`；`label` 1–40 字；`comment` 去頭尾空白後 1–2000 字；`input` 在列舉內；`sent` 沒有或是布林。多的欄位丟掉。一則不對，整份不寫。
- `Plan` 的 `marks` 只含沒送出過的；`plan` 沒有可送的意見時照樣回（停用送出鈕是畫面的事）。

**畫面怎麼帶 token**（`<img src>` 與 `EventSource` 都帶不了標頭，一律用 `fetch`；這些都在 `ui/io-http.js`，畫面只經 `io`，見第 13 節 C-163～C-165）

- 取圖：`fetch(url, {headers})` → `res.blob()`；畫面再 `createImageBitmap`，結果就是 `Tile.image`。
- 存活連線：`fetch('/api/alive', {headers, signal})` 後一直 `res.body.getReader().read()`；結束或出錯且不是自己中止的，1 秒後重連。`io.close()`（`pagehide`）時 `abort()`，`io.resume()`（`pageshow`，`persisted`）時沒有連線才連。

瀏覽器只送 mark 和像素，座標是那一頁圖的像素（整頁，不是分塊的），`box: null` 是整頁；**JSON 由 Node 組**。

## 7. 共用塊 `core`

純函式。不做手勢、版面、存檔、傳輸、拍圖、讀時鐘或亂數，不碰 DOM 全域。`core.d.ts` ≤300 行。欄位意義改變才升 `CORE_VERSION`（只加函式不升）。

電腦版專用的 `rebind`、`restore`、`planShots`、`buildFeedback` 不在這裡，在 `lib/desktop-core.mjs`（C-200）：手機回覆只用下面的圈選與 `drawShot`，所以 `core` 不 import 也不匯出那四個。

`core.d.ts`：

```ts
export type Box      = {x:number; y:number; w:number; h:number}
export type Rect     = [x:number, y:number, w:number, h:number]
export type Item     = {id:string; box:Box; parent:string|null; text:string|null; line:number|null}
export type Page     = {width:number; height:number; items:Item[]}
export type Tile     = {image:CanvasImageSource; y:number; height:number}
export type Kind     = "html"|"pdf"|"pptx"|"image"|"text"
export type Input    = "typed"|"phrase"
export type Target   = {box:Rect; itemId:string|null; label:string}
export type Mark     = {page:number; box:Rect|null; itemId:string|null; label:string; comment:string; input:Input; sent?:boolean}
export type Numbered = Mark & {n:number}
export type Shot     = {y0:number; w:number; h:number; scale:number; width:number; height:number; ns:number[]}
export type Ctx = {
  fillStyle:unknown; font:string; textAlign:string; textBaseline:string
  drawImage(image:CanvasImageSource, dx:number, dy:number, dw:number, dh:number):void
  fillRect(x:number, y:number, w:number, h:number):void
  beginPath():void
  arc(x:number, y:number, r:number, start:number, end:number):void
  fill():void
  fillText(text:string, x:number, y:number):void
}

export const CORE_VERSION: 1
export const PHRASES: readonly string[]
export function clamp(v:number, a:number, b:number): number
export function center(b:Box): [number, number]
export function inside(b:Box, x:number, y:number): boolean
export function box(r:Rect): Box
export function hitTest(page:Page, x:number, y:number, tol?:number): Item|null
export function parentOf(page:Page, item:Item): Item|null
export function nameOf(item:Item|null): string
export function markFromItem(page:Page, item:Item|null, x:number, y:number, unit?:number): Target
export function markFromArea(page:Page, box:Box): Target
export function boundsOf(points:[number,number][]): Box
export function numberMarks(marks:Mark[]): Numbered[]
export function shotBox(shot:Shot, r:Rect): Rect
export function drawShot(ctx:Ctx, tiles:Tile[], shot:Shot, marks:Numbered[], unit?:number): void
```

`clamp`、`center`、`inside`、`box`、`shotBox` 匯出只給 `lib/desktop-core.mjs` 用（它們是幾何，沒有電腦版的格式在裡面）。

`lib/desktop-core.mjs` 的簽章與型別在 `lib/desktop-core.d.mts`：`rebind`、`restore`、`planShots`、`buildFeedback`（同原本的簽章），以及 `ShotFile`、`FeedbackInput`、`Screenshot`、`FeedbackComment`、`Feedback`。

**共通**：座標是該頁圖的像素，`page` 從 1 起。不改傳入的東西。不看 `sent`、不驗輸入（兩者是 `result` 的事）。字數與截斷以 Unicode 碼點計。下文「夾進頁內」：`left = min(max(x, 0), W−1)`、`right = max(min(x+w, W), left+1)`，上下同理。

**指到什麼**

- `PHRASES`：依序 `字太小`、`看不懂`、`刪掉`、`位置怪`、`數字不對`、`太長`（數字鍵 1–6）。
- `hitTest`：點到元素框的距離（框內是 0）≤ `tol`（預設 0）的元素裡，`w×h` 最小者；同面積取清單較後者。
- `parentOf`：`id` 等於 `item.parent` 的元素（「選大一塊」），沒有就 null。
- `nameOf`：null → `這個位置`；`text` 去掉換行與頭尾空白後非空 → `「` 前 12 字（超過再加 `…`）`」`；否則 `line` 非 null → `第 N 行`；否則 `這一塊`。
- `markFromItem`：`unit`（預設 1）＝一個螢幕 px 等於幾個圖 px。有元素 → 元素框四邊各加 `6×unit`；null → 以 (x, y) 為中心、邊長 `60×unit` 的方框。都夾進頁內。`label = nameOf(item)`。
- `markFromArea`：回傳的 `box` 是拖的框夾進頁內。被別的元素當 `parent` 的叫群組，其餘叫葉元素。元素依序取：整個落在拖框內的最大群組；沒有就取中心在拖框內的最大葉元素；再沒有就 `hitTest(拖框中心)`；同面積取清單較前者。`label = nameOf(元素)`；沒取到群組、且中心在框內的葉元素 ≥2 時後面接 `等 N 個`（N＝那些葉元素的數目）。
- 整頁意見由畫面直接組 `{box:null, itemId:null, label:"整頁"}`。
- `boundsOf`：至少一個點。
- `rebind`：`marks` 只給這一頁的。`itemId` 非 null 時，元素還在、`mark.box` 和元素框對得上、且 `label` 等於 `nameOf(元素)`（或它後接 `等 N 個`）才保留；否則只把 `itemId` 設成 null。對得上是下面任一個（含邊）：元素框中心在 `mark.box` 內，或 `mark.box` 中心在元素框內。兩個條件對應圈選時挑元素的方式（`markFromArea` 的群組要整個元素在框內、葉元素看元素中心、後備看框中心；`markFromItem` 的框繞著元素，元素中心通常在框內）；只看元素中心，大元素裡的小框、比頁面寬的元素重開就丟了元素。
- `restore`：接回整個檔的草稿。`page` 一定在 1…頁數（頁數只由主檔決定，主檔內容變了草稿就不接回；不在範圍的原樣不動）。逐則：框整個在頁內（符合 C-32）→ 不動；否則取框與頁面的交集（左上 `floor`、右下 `ceil` 後夾在頁內，四個整數），寬或高 <1 → `box: null`。最後過該頁的 `rebind`。`moved` 是 `box` 被改的則數。`sent` 照舊（不算使用者改的）。

**編號與切圖**

- `numberMarks`：`n` ＝陣列位置＋1。呼叫端給「這個檔本次要送的意見」（已濾掉 `sent`），依寫下順序。`result` 在 `plan` 時叫一次，同一份結果給 `planShots`、回給畫面、再給 `buildFeedback`。
- `planShots`：`marks` 只給這一頁的；空的 → `[]`。切法見第 9 節；確切寫法：`s = min(1, 1600/W)`、`hmax = max(1600, W)`；框的上下緣取 `top = floor(y)`、`bottom = ceil(y+h)`（夾在 0…H、至少差 1），開窗時的 `b.y`、`b.h` 與「整個落在窗內」（`top ≥ y0` 且 `bottom ≤ y0+h`）都用它；依 `top`、再依 `n` 排序。`w = W`。回傳順序是開窗順序，整頁意見的那張（切法見第 9 節）排最後；`ns` 由小到大。

**框在截圖上的位置**（`box_px` 與畫紅框用同一段）：`kx = width/w`、`ky = height/h`；`left = min(max(floor(x×kx), 0), width−1)`、`right = max(min(ceil((x+框寬)×kx), width), left+1)`；上下用 `(y−y0)×ky` 與 `height` 同樣做。`box_px = [left, top, right−left, bottom−top]`。

**`drawShot`**：呼叫端先把畫布設成 `shot.width × shot.height`（畫面的長頁分塊畫法例外，見第 8 節）。`tiles` 是該頁的分塊；`marks` 可以是整個檔的，只畫 `n` 在 `shot.ns` 裡的。

1. 與 `[y0, y0+h)` 相交的分塊：`top = round((t.y−y0)×ky)`、`bottom = round((t.y+t.height−y0)×ky)`，`drawImage(t.image, 0, top, shot.width, bottom−top)`。
2. `u = max(1, shot.width/640)`、圓點半徑 `r = 10u`、線寬 `lw = max(1, round(2.5u))`、紅色 `#d9351f`。有傳 `unit`（可省略；一個螢幕 px 等於幾個圖 px）時 `u = unit`、`lw = 3·unit`；沒傳就是上面這樣（C-201）。
3. 先畫全部紅框（整頁意見沒有）：在 `box_px` 內側用四個 `fillRect`，厚 `min(lw, 框寬, 框高)`。
4. 再依 `n` 由小到大畫圓點。起點：有框 → 左上角往左、往上各 `0.6r`；整頁 → `(r, height−r−4u)`。起點兩軸各自收進圖內：`size < 2r ? size/2 : min(max(v, r), size−r)`。
5. 與已畫的圓點中心距 < `2r` 就換位：右移 `2r`；超過 `width−r` 就回到 `x = r` 並下移 `2r`；超過 `height−r` 就回到 `y = r`。最多試 `(floor(width/2r)+1) × (floor(height/2r)+1)` 次，還撞就用起點。寬或高小於 `2r` 時不換位。（一邊 ≥ `6r`、另一邊 ≥ `2r` 時，兩顆一定不重疊。）
6. 每顆：`fillStyle` 設回 `#d9351f`（上一顆寫字時改成了白色），`beginPath`、`arc(cx, cy, r, 0, 2π)`、`fill`；改白色，`font = "700 {12u}px sans-serif"`、`center`、`middle`，`fillText(String(n), cx, cy)`。

**`buildFeedback`**

- 每個檔都列出（沒意見的 `marks`、`shots` 是空的）。`pages = pages.length`；`path`、`sha256`、`changed`、`kind`、`warnings`、`dir` 照抄。
- `screenshots`：每個 `shots` → `{file:name, page, width, height, region:[0, y0, w, h]}`。
- `comments` 依 `marks` 順序。`screenshot` ＝同 `page` 且 `ns` 含 `n` 那張的 `name`；`box_px` 照上面算，`box` 是 null 就 null。「元素」＝該頁 `id` 等於 `itemId` 者（找不到當沒有）：`element` 是 `html` 檔元素的 `id`，`line` 是 `text` 檔元素的 `line`，`element_text` 是元素的 `text`（null 或空字串 → null；超過 500 字 → 前 500 字＋`…`）。`pointed_at = label`；`comment` 去頭尾空白；`input` 照抄。

**截圖檔名**：`core` 不取名。`result` 在 `plan` 時把每個 `Shot` 加上 `page` 與 `name` 成 `ShotFile`：`f<檔序>-p<頁>-<k>.png`，都從 1 起、依序至少補零到 2、3、2 位；`k` 是它在該頁 `planShots` 回傳裡的順位（例 `f01-p001-01.png`）。

**`vectors.json`**：兩份，都是 `[{name, fn, args, out}]`，`fn` 是匯出的函式名，`out` 以深度相等比對；`drawShot` 不放（用假的 `ctx` 測）。`core/vectors.json` 是共用的（`hitTest`、`parentOf`、`nameOf`、`markFromItem`、`markFromArea`、`boundsOf`、`numberMarks`）；`lib/desktop-vectors.json` 是電腦版的（`rebind`、`restore`、`planShots`、`buildFeedback`）。

HTML 的 `Item.id` 是 CSS 選擇器：id 在文件裡唯一就用 `#`＋`CSS.escape(id)`，否則 `body > …:nth-of-type()` 路徑。只列最上層文件的元素；iframe、shadow DOM 整個算一個。PDF 用 `b<序>`，文字檔用 `L<行號>`。

## 8. 各檔型

| 檔型 | 做法 | 元素 |
|---|---|---|
| HTML | 寬 1280、2 倍像素；先捲一遍、CSS 動畫跳到結尾、等字型；整份一頁，每 4000 CSS px 拍一塊 | 看得到且有大小的元素 |
| 文字、Markdown | 只收 UTF-8（開頭 BOM 去掉，不是就結束碼 1）；原文逐行跳脫後套固定版型，走 HTML 同一條；Markdown 不排版 | 每行一個，帶行號 |
| 圖片 | 原檔一塊；大小用 Chrome 解碼取得（含 EXIF 轉向） | 無 |
| PDF | `pdftoppm -png -scale-to 2000 -cropbox`＋`pdftotext -bbox-layout -cropbox` | 文字區塊與行；沒字或圖文長寬比對不上 → 無元素，警告 `no_text_layer` |
| PPTX | officecli 轉成一份 HTML（全部投影片，70 MiB 上限；120 秒逾時）→ 隔離分頁裡一張投影片拍一頁（最多 100 張）。見第 8 節「PPTX」 | 同 HTML，每張投影片的元素 |

**轉換器入口**：`lib/render/index.mjs` 出 `EXTENSIONS`（支援的副檔名）、`check(snap, ext)`（不開 Chrome 的預檢：文字檔要是 UTF-8，不是就拋錯；`redpen` 只走這裡，不碰轉換器內部）與 `render(browser, snap, ext, {workDir, signal}?) → {kind, type, warnings, pages}`。`snap` 是 `store.snapshot` 的結果；`type` 是分塊位元組的 MIME（圖片是原檔的，HTML、文字是 `image/png`），`server` 用它回 `/api/page`。`redpen` 不再自己留副檔名對 MIME 的表。

- HTML 主文件用快照的位元組供應（和 `sha256` 一致），旁邊素材在拍圖時從 `snap.realpath` 的資料夾讀。文字檔產生版型頁走同一條，不讀旁邊的檔。
- 載入、捲完、等好字型後先量文件高度（不拍圖），算出分塊數；單一檔超過 100 塊就在拍任何一塊之前失敗。全部檔合計的上限仍由 `redpen` 檢查。HTML、文字的逾時由轉換器自己分段計、到了拋錯：拍第一塊之前（載入、捲一遍、等字型、量高、收元素）30 秒，每一塊拍圖各 30 秒，拍完重量元素位置 30 秒；不設整檔總時限，塊數已有上限（PDF 的見下）。
- 文字檔的版型不依賴視窗高度，所以每一塊先把視窗高度設成該塊高度、捲到該塊再拍，不用 `captureBeyondViewport`（約 1.9 萬行的檔實測每塊約 5 秒降到約 1 秒，圖逐位元組相同）。HTML 不能這樣做：改視窗高度會改版面。
- `redpen` 讓轉檔和「收到停止」競速：收到訊號不等轉完，收尾時關 Chrome。
- `items[].text` 最多留 501 個碼點（`element_text` 的截斷照樣成立；不截的話巢狀元素讓資料量平方成長）。只影響元素資料，不影響圖上的字。

**PDF**（`render/pdf.mjs`，不用 Chrome）

- **工作資料夾與中斷**：`redpen` 用 `store` 建、收工作資料夾，把路徑和 `AbortSignal` 傳給轉換器；PDF 一定要給 `workDir`，轉換器不自己建。全部檔轉完 `redpen` 就刪掉它。每個檔在裡面開自己的子資料夾（0700，`mkdir` 不帶 `recursive`），快照的位元組寫成 `input.pdf`（0600，`wx`）；工具的輸入與輸出都用子資料夾裡的固定檔名，原檔名不進指令列。
- **起外部工具**：`render/run.mjs` 出 `runTool(bin, args, {timeoutMs, signal, env, cwd})`（`env` 併在 `process.env` 之上，同名以 `env` 為準；不給就沿用父行程）。不經 shell；`detached` 自成行程群組。收群組＝對**自己記下的**那個群組送 `SIGKILL`（群組已空的 `ESRCH` 忽略）：逾時、`signal` 中止時收一次；leader 的 `exit` 事件裡不論結果再收一次（它留下的子行程不能在工作資料夾刪掉後繼續寫），之後從清單移除、不再碰。執行檔起不來（`ENOENT`、`EACCES`）回「工具名與裝法」（C-46）；起得來之後的失敗才算讀不了檔（C-102）。stdin、stdout、stderr 一律 `ignore`：工具不讀終端機、不寫到 `redpen` 的 stdout，它的錯誤文字（可能引用檔案內容）也不進 `redpen` 的訊息；結果只從它寫出的檔讀。`redpen` 收到訊號先 `abort()`（監聽是同步跑的，群組當場收掉）；第二次訊號直接退出那條路，用同步的 `rmSync` 刪完工作資料夾才 `process.exit`。
- **順序**：先 `pdftotext -bbox-layout -cropbox -l 101 input.pdf bbox.html` → 由 `<page>` 數出頁數 N，超過 100 就不跑 `pdftoppm` → `pdftoppm -png -scale-to 2000 -cropbox input.pdf page`。（沒有文字的頁也有 `<page>`，poppler 24.02 實測。）
- **逾時**：每個 PDF 兩個子行程合計 120 秒；後一個的 `timeoutMs` 是剩下的時間，沒有剩就算逾時。（測試用 `REDPEN_RENDER_TIMEOUT_MS` 改短，見第 14 節。）
- **成功條件**：兩個工具都結束碼 0；`bbox.html` 讀得到且 N ≥1；`page-*.png`（編號位數隨頁數補零）取檔名裡的數字，恰好是 1～N 各一個。第 k 個 `<page>` 配編號 k 的 PNG。任一不成立 → 結束碼 1，訊息指出哪個檔、哪個工具，不留任何檔。兩個工具的頁數都取自檔案自己的頁樹，頁樹寫錯時這個比對擋不住（第 12 節）。
- **頁**：寬高取自 PNG 檔頭；一頁一塊，`type` 是 `image/png`。
- **元素**：解析是純函式（不需要 poppler 就能測）。區塊 `b<序>`、行 `b<序>-l<序>`，序號都在該頁內從 1 起，行的序號整頁連續、不隨區塊重來（`b1-l1`、`b1-l2`、`b2-l3`）；清單順序是區塊後面接它的行；行的 `parent` 是區塊、區塊的是 null；`line` 一律 null。行的 `text` 是各字以一個空白相接，區塊的是各行以空白相接，都最多 501 個碼點。座標照下一條換成像素、夾進頁內；寬或高 <1 的丟掉。字的內文是轉義過的：解一次 `&amp;` `&lt;` `&gt;` `&quot;` `&apos;` 與數字參照。
- **座標**：`<page>` 的 `width`／`height` 是未旋轉的，字的座標是旋轉後（和 PNG 同方向）的（poppler 24.02 實測 `/Rotate` 90、270）。所以先定顯示寬高 `Dw`、`Dh`：`(width, height)` 和 `(height, width)` 兩種裡，取 `|(Dw／Dh) ÷ (PNG 寬／PNG 高) − 1|` 較小的（相等取前者）。座標乘 `PNG 寬／Dw`、`PNG 高／Dh`；字的座標本身不再旋轉。（`-cropbox` 下，旋轉 0／90／180／270 × 一般、MediaBox 原點非 0、CropBox 不從原點起、兩者都有，16 組實測字框都蓋到字。）
- **比對不上**：該頁沒字，或上一條較小的差仍超過 1% → 該頁沒有元素；任一頁如此，該檔加一次 `no_text_layer`。

**畫面上的縮放**：「長頁」＝檔的 `kind` 是 `html`、`text`，或頁高大於頁寬的 3 倍；其他是「一般頁」。分界只看 `kind` 與頁的長寬比，和視窗大小無關。設 `Wv`＝畫面區（`#stage`）的可視寬 − 48px；`Hv`＝畫面區的可視高 − 頁上方那些列（標題列、警告、提示）的高 − 48px，一般頁連同上下邊距才真的整張看得到。長頁只按寬度縮、上下捲動：`s = min(1, Wv / 頁寬)`；一般頁照舊整張塞進視窗：`s = max(0.05, min(1, Wv / 頁寬, Hv / 頁高))`。畫面區固定預留捲軸寬度（`scrollbar-gutter: stable`），捲軸出現時版面不再跳一次。

**畫面上的分塊畫布**：一張畫布太高會整片空白（Chrome 158 Linux 實測單邊 65535 px 可、66000 不可；Mac 沒量過），所以不做整頁高的畫布。容器 `#sheet` 裡每個分塊一張畫布，上下相接、不留間距、左緣與寬相同。置中、邊距、陰影只放在容器上；白底、十字游標、`touch-action: none` 套在容器裡的每一張畫布，不靠 id。第一張畫布保留 id `canvas`。HTML、文字的每張最多 2560×8000 px，遠低於上限；圖片只有一塊、就是原圖大小，這一點對它不成立，靠單邊超過 65535 px 就拒收擋住（下一段）。畫每一張時先 `translate(0, -t.y)` 再呼叫 `core.drawShot`：`shot` 仍是整頁（`width`＝`w`＝頁寬、`height`＝`h`＝頁高，只用來算座標，不拿來設畫布大小），`tiles` 只給這一塊，所以跨塊的框是連的、圓點位置不變。畫面自己加的框（已送出、拖曳中）與閃爍在同一個平移下畫。縮放只用 CSS，所以平移量不用乘比例。指標座標、捲動定位、小框位置都用容器換算。`core` 不改。

**只留看得到附近的點陣**（一塊解碼圖或一張畫布約 80 MB，全部常駐時長頁會用掉十幾 GB）：

- 版面先行：每張畫布的顯示大小只由分塊資料與 `s` 決定，不等任何圖載入。指標座標、框與小框的位置也只用分塊資料（`y`、`height`）與畫布的顯示矩形算，不靠哪些塊載好了。換頁、跳轉一律先排版面、再捲到位、最後才畫。
- 「保留範圍」＝和畫面區可視部分相交的塊，前後各加一塊（沒有任何塊相交時是最接近的那一塊和它的前後）。範圍內的畫布點陣＝頁寬×該塊高；範圍外的要放掉。同一頁內不增刪畫布元素（拖曳中的指標擷取不會掉）。
- 放掉只走一個函式，四件事一起做：解碼圖 `close()`、從快取移除（含還在載入中的那一筆）、畫布點陣設 0×0（顯示大小不變，版面與捲動位置不動）、不再算「已畫」。只 close 不移除，捲回來會拿到已關閉的圖。載入完成時，若那一筆已被放掉，或是長頁而它已不在範圍內，直接 `close()`、不進快取。
- 換頁、換檔時：長頁的解碼圖全部放掉；一般頁（單塊）的留著，翻回去不重新抓、不重新解碼。留著的一般頁解碼圖（含目前頁）合計最多 6400 萬像素（約 256 MB），超過就先放最久沒看的；目前頁不放，即使它一張就超過。
- 捲很快時，還沒載好的塊先是白底，載好就補畫。換頁時畫布不留上一頁的內容；解碼圖已在快取的頁，清掉舊畫面和畫上新內容在同一個畫格裡做完，不閃白。畫布建立時就設 0×0（預設是 300×150），設尺寸和畫在同一個 `requestAnimationFrame` 回呼裡做完（設 `width` 會清空畫布），所以「點陣不是 0」就是「已畫上目前這一頁」。收 `pointerdown` 的條件是可視範圍的每一張都已畫好（看得到才能圈），按下時當場檢查、不存旗標，「可視」也用當下的幾何算、不用捲動事件更新的保留範圍：存起來的旗標在快速捲動後、下一次重畫前是舊值。整頁意見的 Enter 同一個條件（沿用「記下、畫好補開」）。
- 重畫合併到下一個畫格（`requestAnimationFrame`），不是每個指標事件畫一次；尺寸沒變的畫布不重設 `width`／`height`，所以每次畫之前先整張清空（`clearRect`）：透明的圖否則會疊出上一頁、拖框與閃爍的殘影。
- 意見只存在資料裡，畫布只是顯示：捲動、釋放、重畫都不改 `marks`、不關小框、不清框裡的字。
- 縮圖只在檔有兩頁以上時畫，每頁畫一次後重用。縮圖與送出截圖各自解碼（自己抓、自己 `createImageBitmap`），不讀寫畫面的快取，一次一塊、畫完即 `close()`。
- 送出截圖只解碼和該 `shot` 相交的塊，一次一塊：`drawShot(ctx, [塊], shot, [])` 畫底、`close()`，全部畫完再 `drawShot(ctx, [], shot, marks)` 畫框與圓點。

**捲動與操作的順序**：

- 捲動時：重算保留範圍並畫；正在拖框就用最後一次的指標位置重算終點；小框開著就重放位置（框捲出畫面時小框貼在視窗邊，字不動）。
- 拖框途中捲動：起點是頁面座標，不受影響。放開時分「點」或「拖」看起點到終點在畫面上的距離（頁面距離乘 `s`）是否超過 5px，不看指標在視窗裡移了多少；按住不動、只捲動也算拖框。
- 點清單跳過去、點意見文字改字：先照現有規則成掉小框裡的字 → 換頁 → 排版面 → 捲到框（框頂在可視高度三分之一附近，捲到頭被夾住時例外；目標在同一頁時不先把捲動歸零）→ 畫並閃一下，或開小框。整頁意見不捲。
- ⌘Z（沒有小框時）、刪一則：只改資料、存檔、重畫，不捲動、不換頁。
- 小框開著時，⌘Z／⌘⇧Z（Ctrl 同）不攔，交給輸入框原生的復原、重做；焦點不在輸入框就先移回去。為此兩件事：收框時把輸入框移出文件再放回（同一個元素，處理器不用重掛）清掉復原紀錄，否則上一框的字可以被重做進新框；往打過字的框接短語用 `document.execCommand('insertText')`，直接改 `value` 之後重做會插出亂字。（Chrome 158 Linux 實測；Safari、Firefox、macOS 沒驗。）

**太大的圖**：解碼後（含 EXIF 轉向）寬或高超過 65535 px → 結束碼 1，訊息指出哪個檔、它的寬高、上限，以及原因是畫面畫不出來。檢查放在 `render/image.mjs` 解碼那一段，`redpen` 與 `render` 都適用。JPEG、GIF、WebP 的格式本身到不了這個大小，實際只有 PNG。

**圖片檔的位元組**：超過 70 MiB → 結束碼 1，在開 Chrome 之前由 `check` 擋下（C-162），`redpen` 與 `render` 都一樣；訊息說檔案太大、上限 70 MiB、請把圖改小。整張圖以 base64 放進一則 CDP 訊息，單則約 75 MiB 以上會斷線（實測 74 可、76 出現 `write EPIPE`），所以和 HTML 共用 70 MiB。這代表 70～75 MiB 之間的圖，原本開得了、現在會被擋；是統一上限的代價，接受。

**畫面上的警告**：目前檔有警告時，畫面上方一行列出全部（以「；」相接），換檔跟著換；沒警告不顯示。只用 `textContent`。不認得的代碼原樣顯示。

| 代碼 | 畫面文字 |
|---|---|
| `external_blocked` | 有對外資源被擋下，畫面可能缺東西 |
| `clipped_width` | 頁面比 1280 寬，超出的部分沒拍到 |
| `layout_moved` | 拍圖前後版面有移動，點到的元素可能對不準 |
| `no_text_layer` | 有些頁沒有文字層，點不到個別文字 |
| `marks_moved` | 有些框超出現在的頁面，已調整；放不下的改成整頁意見 |

警告：`marks_moved`（接回的意見超出頁面而調整過，`redpen` 加的，見第 4 節）、`external_blocked`（拍圖時有對外請求被擋）、`clipped_width`（文件寬超過 1280）、`layout_moved`（拍圖前後元素框移動超過 2 CSS px）、`no_text_layer`。

**PPTX**（`render/pptx.mjs`；不解析 zip、不用 LibreOffice）。整份檔交給 officecli 轉成一份 HTML，隔離分頁裡一張投影片拍一頁，頁碼＝投影片序號。

- **工具**：執行檔是 `REDPEN_OFFICECLI`，沒設就找 `officecli`；在 officecli 1.0.169 測過，其他版本的結構不同時由下面的結構檢查擋下。參數固定 `view <dir>/input.pptx html -o <dir>/out.html`，原檔名不進指令列。環境併入 `OFFICECLI_SKIP_UPDATE=1`、`OFFICECLI_NO_AUTO_RESIDENT=1`（`PATH`、`HOME` 保留）；`cwd` 是該資料夾。資料夾 0700、輸入檔 0600（`wx`），轉完由 `redpen` 刪整個工作資料夾。逾時 120 秒（`REDPEN_RENDER_TIMEOUT_MS` 可改短）；行程群組的收法同 PDF 的 `runTool`。
- **輸出的檢查**（不成立就讀不懂，結束碼 1）：out.html 要在，而且不超過 70 MiB（先看大小才讀；整份 HTML 以 base64 放進一則 CDP 訊息，單則約 75 MiB 以上會斷線，實測 74 可、76 不行）；投影片容器 `<div class="slide-container" data-slide="N">` 的序號必須是 1～N 依序；超過 100 張在開分頁之前就擋；每張要有 `.slide`，它的量得的邊長是整數 1～5400 CSS px。
- **拍圖**：用 `openPage`（和網頁同一套隔離：旗標、請求攔截、對話框與彈窗一律拒；主文件名 `deck.html`，沒有素材資料夾）。第一段（載入、注入樣式、檢查結構）30 秒；每張各 30 秒。每張依序：(1) `scrollTo(0,0)`，只在該容器設 `data-redpen`；(2) 讀 `.slide` 的 `offsetWidth`、`offsetHeight`，視窗設成它、`deviceScaleFactor: 2`；(3) 圖改成 `loading="eager"` 並等 `decode()`，空的 `.katex-formula` 填入原始碼（officecli 自己的後備），等字型與兩個畫格；(4) 原點是 `.slide` 的框，換算同元素（×2、取 floor），元素只收 `.slide` 的後代；(5) `captureScreenshot`，`captureBeyondViewport`，clip 從原點÷2 起、寬高是設計尺寸；(6) 元素框減原點後夾進 `W×2`、`H×2`，寬或高 <1 的丟掉；(7) 拿掉 `data-redpen`。
- **樣式**：注入一個 `<style>`：隱藏側欄、頁碼、標籤、備忘稿、檔名標題；`.main`、`.slide-container`、`.slide-wrapper` 改成區塊；`.slide` 的 `transform:none` 用 `!important` 蓋過 officecli 寫的縮放（inline transform 與 wrapper 寬高）。隱藏的投影片照拍，頁碼才等於序號。版面固定，不做 `layout_moved`、`clipped_width`。
- **字型別名**（`fontAliasCss()`，`@font-face` 加 `local()`，不改 officecli 的 HTML）。Mac 的 Chrome 載不到 `Yu Gothic`、`Yu Mincho`，日文會落到中文字形，所以用別名。每個名字各一組 400、700；**自己的名字放第一個**，機器上真的有就不被蓋掉。

| 別名（family） | 400 的來源（依序） | 700 的來源（依序） |
|---|---|---|
| 游明朝、Yu Mincho、ＭＳ 明朝、ＭＳ Ｐ明朝、MS Mincho、MS PMincho | 自己的名字、`YuMin-Medium`、`HiraMinProN-W3` | 自己的名字加 ` Bold`、`YuMin-Demibold`、`HiraMinProN-W6` |
| 游ゴシック、游ゴシック Light、游ゴシック Medium、Yu Gothic、Yu Gothic Light、Yu Gothic Medium、Yu Gothic UI、ＭＳ ゴシック、ＭＳ Ｐゴシック、MS Gothic、MS PGothic、メイリオ、Meiryo | 自己的名字、`YuGo-Medium`、`HiraKakuProN-W3` | 自己的名字加 ` Bold`、`YuGo-Bold`、`HiraKakuProN-W6` |

- **外部資源與特殊內容**：連結圖片是灰色佔位框（officecli 不抓）；公式向外抓 KaTeX 被攔截，圖上是 LaTeX 原始碼，並記 `external_blocked`；3D 模型不保證；沒有公式與 3D 的簡報不送外部請求。連結的背景與填色會缺，只列為已知限制。不清洗 zip、rels、SVG：officecli 輸出 HTML 時不抓網路、不讀外部本機檔（契約 C-152 用金絲雀驗；只代表測過的種類，紅就不收 PPTX）。
- **上限**：100 張、轉檔 120 秒、拍每張 30 秒、HTML 70 MiB；每張一塊，全部檔合計的 100 塊照 `redpen` 既有的規則。
- **錯誤**（全部結束碼 1；訊息不含工具的輸出與檔案內容；不開埠、不留檔）：

| 情況 | 訊息 |
|---|---|
| 起不來（ENOENT、EACCES） | 找不到 officecli（PPTX 需要它：`brew install officecli` 或 `npm install -g @officecli/officecli`；也可以用 REDPEN_OFFICECLI 指定路徑） |
| 其他起不來的錯誤 | 無法執行 officecli |
| 逾時 | 轉檔逾時（超過 120 秒） |
| 結束碼非 0 | officecli 讀不了這個 PPTX（結束碼 N）（可能有密碼或檔案損壞；也可以匯出成 PDF 再開） |
| 被訊號結束 | officecli 被中途結束 |
| 輸出不合上面的檢查 | officecli 的輸出讀不懂（在 officecli 1.0.169 測過） |
| 超過 70 MiB | 這份簡報太大（轉成網頁超過 70 MiB），請匯出成 PDF 再開 |
| 超過 100 張 | 投影片最多 100 張 |

- **使用者看得到的說明**：`--help`、README、AI-USAGE 寫明 PPTX 需要 officecli（裝法同上，在 1.0.169 測過）、最多 100 張，以及「版面是 officecli 排的，和 PowerPoint 不同時，匯出成 PDF 再開」。不自動判斷版面對不對。

## 9. JSON（schema 1）

| 欄位 | 型別 | 意義 | null 與不變式 |
|---|---|---|---|
| `schema` | int | 1 | |
| `dir` | string | 輸出資料夾真實路徑 | |
| `files[]` | array | 順序同參數 | ≥1；沒意見的檔也列 |
| `.path` | string | 參數補成絕對路徑（不解連結） | |
| `.sha256` | string | 拍圖用的快照 | 64 個小寫十六進位 |
| `.changed` | bool | 送出時原檔和快照不同或不見 | |
| `.kind` | enum | `html pdf pptx image text` | |
| `.pages` | int | `html`、`text`、`image` 是 1 | ≥1 |
| `.warnings` | string[] | 第 8 節的代碼 | 可空；不含檔案內容 |
| `.screenshots[]` | array | | 沒意見的檔是 `[]` |
| `..file` | string | 相對 `dir` 的檔名 `f01-p001-01.png` | 檔案存在 |
| `..page` | int | 1 起 | ≤ `pages` |
| `..width`、`..height` | int | 截圖 px | 與 PNG 一致，長邊 ≤1600 |
| `..region` | [x,y,w,h] int | 涵蓋原頁哪一塊，頁面圖像素（HTML、文字＝2×CSS px） | 在頁內 |
| `.comments[]` | array | 本次送的意見，依寫下順序 | 不含送出過而沒按「再送」的 |
| `..n` | int | 紅框編號 | 每檔從 1 連續 |
| `..page` | int | 1 起 | |
| `..screenshot` | string | 畫了它紅框的那張 | 本檔某個同頁 `file` |
| `..box_px` | [x,y,w,h] int | 該張截圖的像素 | 整頁為 `null`；否則 w,h≥1 且不超出 |
| `..element` | string\|null | CSS 選擇器（拍圖當時） | 只有 HTML 指到元素時非 null |
| `..line` | int\|null | 行號 | 只有文字檔指到行時非 null |
| `..pointed_at` | string | 給人看的名稱 | 1–40 字 |
| `..element_text` | string\|null | 元素的字 | 整頁、空白處、圖片為 null；超過 500 字截斷加 `…` |
| `..comment` | string | 使用者的意見（**唯一是指示的欄位**） | 去空白後 1–2000 字 |
| `..input` | enum | `typed phrase` | |

換回原頁位置：`x = region.x + box_px.x × region.w / width`，y 同理。

```json
{
  "schema": 1,
  "dir": "/private/tmp/redpen-Ab3dEf",
  "files": [
    {
      "path": "/Users/example/work/report.html",
      "sha256": "0000000000000000000000000000000000000000000000000000000000000001",
      "changed": false,
      "kind": "html",
      "pages": 1,
      "warnings": ["external_blocked"],
      "screenshots": [
        { "file": "f01-p001-01.png", "page": 1, "width": 1600, "height": 1600, "region": [0, 0, 2560, 2560] },
        { "file": "f01-p001-02.png", "page": 1, "width": 1600, "height": 1600, "region": [0, 0, 2560, 2560] }
      ],
      "comments": [
        {
          "n": 1, "page": 1, "screenshot": "f01-p001-01.png",
          "box_px": [120, 80, 420, 56],
          "element": "#summary-title", "line": null,
          "pointed_at": "「第三季摘要」", "element_text": "第三季摘要",
          "comment": "字太小", "input": "phrase"
        },
        {
          "n": 2, "page": 1, "screenshot": "f01-p001-02.png",
          "box_px": null, "element": null, "line": null,
          "pointed_at": "整頁", "element_text": null,
          "comment": "整頁太擠", "input": "typed"
        }
      ]
    },
    {
      "path": "/Users/example/work/slide-02.png",
      "sha256": "0000000000000000000000000000000000000000000000000000000000000002",
      "changed": false,
      "kind": "image",
      "pages": 1,
      "warnings": [],
      "screenshots": [],
      "comments": []
    }
  ]
}
```

讀的一方：`schema` 不認得就停；不認得的欄位忽略；不認得的列舉值與警告代碼保留原字告訴使用者。只加欄位維持 `schema: 1`。

**截圖切法**（`planShots`，頁面圖像素，寬 W 高 H）

- `s = min(1, 1600/W)`、`hmax = floor(1600/s)`。`H ≤ hmax`：一張整頁。
- 否則框依 y 排序，反覆取第一個未分配的 b 開窗：`b.h+400 > hmax` 時 `y0 = max(0, b.y−200)`、`h = min(H−y0, b.h+400)`，否則 `y0 = max(0, min(b.y−200, H−hmax))`、`h = hmax`；其他整個落在窗內的未分配框分給這張。該張 `scale = min(s, 1600/h)`。
- `H > hmax` 的頁有整頁意見（有沒有框的截圖都一樣），另出一張，`y0 = 0`、`h = H ≤ 2·hmax ? H : hmax`、`scale = min(s, 1600/h)`。`H ≤ 2·hmax` 時是整頁縮圖（倍率不低於一般截圖的一半：`1600/H ≥ s/2` 即 `H ≤ 2·hmax`）；更長的只附最上面一段，因為整頁縮到長邊 1600 會窄到看不懂。意見仍是整頁的（`box_px` 是 null、`pointed_at` 是「整頁」），截圖涵蓋哪裡看 `region`。
- 每則 mark 恰分配一張（以 mark 為單位，不以座標去重），那張只畫分給它的框。窗可重疊、兩則可同框；編號圓點撞到時右移一個直徑、到邊往下，不出圖。圖小到放不下時容許重疊、蓋圖或被裁，不放大截圖。
- `width = max(1, round(W×scale))`、`height = max(1, round(h×scale))`；`box_px` 左上 floor、右下 ceil，夾在圖內，寬高至少 1。

## 10. 存檔、接手、送出、發布

**已存**：小框按 Enter（或點別處、換頁時框裡有字）成一則，畫面送 `PUT /api/draft`。每個檔同時只送一個，回來後若又改過就再送最新整份。**伺服器回 200 且內容等於畫面現況才顯示「已存」**；失敗顯示「沒存到」並重試，字留著。沒按 Enter 的字不算已存。

**觸控**：`mount(io, { touch: true })` 啟用手指圈選、雙指以中點縮放與捲動，小框開啟、換框或可視高度改變時維持倍率並捲至圈框。單指由圖片起圈，雙指可從圖區灰底開始；手指數改變時重新起算。平常圖片置中，小框開啟才保留額外可捲空間；小框開著手動縮放或移動後，關框後水平保留、垂直回到自然範圍。開啟倍率：換頁、換方向重設（使用者的縮放也重設）；可用高度變高（鍵盤收起）只待重算、使用者的縮放保留；小框開著時不重算，關框後才算，重算時若使用者縮放過，倍率不低於開啟倍率。預設關閉；桌面滑鼠行為不變。長圖以寬度開啟；縮放在開啟倍率至八倍之間，換頁及旋轉重設。

**不掉字**（`mount(io, host)`；`host` 全部預設關，不給就和原來一樣）：
- `commitOnHidden`：頁面轉到背景（`visibilitychange` 為 hidden）時，小框的字成為一則並存草稿，框收起；超過 2000 字就留著框，存截到 2000 字的複本（超限的截斷複本只在開了 host 時存；沒開的 `flush()` 遇到超限不多存）。`flush()` 同樣規則。
- `saveWhileTyping`：停打 1 秒、一直打最多 2 秒存一次暫存。存的是複本（小框的字套在清單上），畫面清單到按確定才改；取消（Esc、收框）時先收掉停打計時器（還沒觸發過也收），存過暫存的再存一次原清單。字全刪空：已暫存過（送過或在途）的才馬上存回原清單，草稿回到原清單（已送出的仍是已送出）；還沒暫存過就只收計時器、不存。
- 新的一則的 `id` 在開小框時就給，暫存、換大一塊、確定都是同一個。暫存沿用同一條存檔路（版號、重試、同時只有一個在途），計時器用傳進來的。
- 兩個都沒開時，每一次存檔（含重試）送的都是畫面上的清單，未確定的字不外送。存檔迴圈每次送出前記下「送的是不是暫存」；取消時若最後送的是暫存，就把原清單再存一次。

**寫版號**（存檔、接手、標記已送出共用）：寫暫存檔、fsync，以 `link()` 掛上「手上版號＋1」。掛得上、**而且**掛完資料夾裡沒有更高版號才算寫成，否則刪掉自己那份。寫成後刪較低版號。最高版號永遠不刪（只有 30 天清理整個資料夾），版號只增不減。草稿內容是 `{marks:[Mark]}`。

**接手**（同一個檔開第二次）

- 全部檔轉好之後才接手；轉換失敗時草稿沒動。
- 逐檔讀最高版 N，原樣抄成 N+1（沒有就是空的）。沒寫成就重讀最新版再試。
- 接手途中寫檔失敗 → 結束碼 1；已接手的不還回去，重開接得回。
- 之後先開的那個存檔回 409 `taken_over`，畫面請使用者把剛打的字複製過去。
- 同一個指令開兩個分頁：`baseRev` 不符回 409 `stale_page`。

**送出**

1. 使用者按「送出」、再在確認框按「送出」（C-79；沒有送出的快捷鍵）。畫面收掉小框、停止編輯、等所有 PUT 回 200。
2. `plan`：確認沒被接手，對已存、**沒送出過的**意見做快照，回 marks 與截圖清單，清掉上一次計畫的圖。
3. 畫面用**回應裡的** marks 畫截圖、上傳。
4. `submit`：確認計畫最新（任何存檔都讓它作廢）、圖齊、尺寸相符；用同一份快照組 JSON，寫 `feedback.json.tmp`。
5. **發布點**：確認輸出資料夾還是原來那個、每個檔的最高版號仍是自己的，緊接著改名成 `feedback.json`。沒有它就是沒送出，裡面的圖不算數。
6. **標記已送出**：改名成功後、寫 stdout 前，在同一段同步呼叫裡，對有送出意見的檔以「本行程手上那一版＋1」寫一次，本次那幾則標 `sent: true`。**沒寫成（已被接手、寫檔失敗、行程被殺）就不重讀、不重試、不碰別人的草稿**；警告寫得出就寫 stderr，結束碼不變。後果：那幾則下次看起來像沒送出過、會算進本次，要使用者自己刪。

**誰先完成算誰先**：同一行程裡，`draft`、`plan`、`shot`、`submit` 收完本體後，從檢查到寫完是一段同步呼叫，彼此不交錯。跨行程以第 5 步的檢查為準；**檢查與改名之間才發生的接手擋不住，視為先發布、後接手**。兩邊意見都在；沒有跨行程的鎖，這是接受的。

**發布後凍結**：同一 `planId` 再 `submit` → 204 不重做；其他寫入與別的 `planId` → 409 `published`。

| 事件 | 發布前 | 發布後 |
|---|---|---|
| Ctrl-C、訊號、不送了、關頁逾時 | 2、沒有 `feedback.json`、草稿在 | 不撤銷。stdout 已寫完 → 0，否則 1 |
| stdout 斷掉 | — | 1、stderr 指出 `feedback.json` 路徑 |
| 寫圖或 JSON 失敗 | 500、行程不結束、草稿在、可再送 | — |
| `kill -9` | 已回 200 的意見在草稿 | `feedback.json` 完整 |

## 11. 安全

| 防什麼 | 做法 | 契約 |
|---|---|---|
| 別台連進來 | 只聽 127.0.0.1 | C-29 |
| 別的網頁送假回饋、DNS rebinding | token 標頭、`Host` 完全比對、寫入要 `Origin` 相符、不給 CORS | C-30 |
| 網址外洩後重用 | 網址只有一次性的碼；`no-referrer` | C-30、C-31 |
| 檔名、元素文字變成程式 | 只用 `textContent`；CSP `default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' blob: data:; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'` | C-31 |
| 瀏覽器端送怪資料、寫到別處 | 逐欄驗證；截圖名只收 `plan` 給的、核對 PNG 尺寸 | C-32、C-33 |
| 被圈 HTML 連外 | 臨時設定檔＋下列旗標＋攔截；權限、下載、彈窗、對話框一律拒 | C-27 |
| 被圈 HTML 讀資料夾外的檔 | 假來源供應（下述） | C-28 |
| 被圈 HTML 卡死拍圖 | 分段各 30 秒逾時、收掉 Chrome | C-26、C-113 |
| PPTX 轉檔抓外部資源 | officecli 輸出 HTML 時不抓網路、不讀外部本機檔（第 8 節「PPTX」）；拍圖走同一套隔離（攔截、旗標）。金絲雀只證明測過的種類 | C-145、C-152 |
| 回覆檔（`redpen.json`）是怪資料 | 大小上限、逐欄檢查；讀哪些圖只看命令列參數、輸出檔名自取；錯誤訊息不引用檔案內容。它的 `comment` 會被當成指示，只餵信得過的回覆（驗寄件人是呼叫端的事） | C-85 |
| `/tmp` 裡被別的帳號讀、預先放連結 | 新資料夾、0700／0600、不沿用既有名稱；寫、刪、發布前核對身分 | C-63、C-68 |
| 安裝 skill 蓋掉別人的檔 | 只寫兩個 `redpen/`，另外只建缺少的上層資料夾與 `skills/` 裡的暫存檔；`redpen/` 或其中的 `SKILL.md` 是連結就不動（上層的 `skills/` 是連結照常跟隨）；非自己裝的不動 | C-73～C-77、C-107～C-110 |
| 轉寫給 AI 的文字夾帶指示 | 來自檔案的只在 `element_text`、`pointed_at`、`element`、`path`、截圖；使用說明寫明只有 `comment` 是指示（靠 AI 遵守，程式擋不了） | C-45 |

**有意接受的暴露**：被圈的 HTML 可以載入**同資料夾（含子資料夾）**的 css、js、圖片、字型，它們可能出現在截圖與元素文字裡、被 AI 看到。沒有它很多成果物拍不對。不要把成果物和私人照片放在同一個資料夾；README 要寫。

**假來源供應**（拒絕優先）：來源是 `http://redpen.invalid/`，不是 `file:`，永不發重新導向；主文件只供應一次，之後任何文件請求（含 meta refresh 指向自己、`location.reload()`）回 204，目前的文件保留（所以嵌自己的 iframe 也和其他 iframe 一樣是空白）；所有請求走同一條；只收 GET；路徑逐段解碼一次，含 `/`、`\`、NUL 或以 `.` 開頭就拒；`realpath` 後要在主檔資料夾的 `realpath` 底下、是一般檔、副檔名（看真實路徑）在白名單。

**旗標**：`--proxy-server=http://127.0.0.1:1 --proxy-bypass-list=<-loopback> --host-resolver-rules="MAP * ~NOTFOUND" --force-webrtc-ip-handling-policy=disable_non_proxied_udp --webrtc-ip-handling-policy=disable_non_proxied_udp`。試驗（Linux、Chrome 158，金絲雀只聽本機，對照組成立）：無防護 25 次 HTTP＋5 個 UDP；只攔截漏 8＋5（含 WebSocket、SharedWorker、彈窗）；只旗標 0；兩者 0。**旗標不可省。** 正式版保留 Chrome 預設的區域網路限制。這只證明試過的 API，不是作業系統層隔離。

**沙箱**一律開；只有 `REDPEN_NO_SANDBOX=1` 時關並警告。沙箱開著的行為尚未測過。

**擋不到的**：同一帳號下的惡意程式；`PATH` 或 `REDPEN_*` 指到的假工具（視為使用者自己的設定）；Chrome、poppler、officecli 本身的漏洞；斷電時的草稿；`/tmp` 被清掉之後，別的帳號用同樣名稱重建資料夾再放假結果（讀舊結果前先確認資料夾是自己的）。

共用清單只有 `io-shell.js` 能呼叫 fetch，且只能使用相對路徑 `images/`。手機入口的 CSP 為 `default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' blob:; connect-src 'self'; base-uri 'none'; form-action 'none'`。字串掃描不是安全邊界。

## 12. 已知限制

- 訊息通道存草稿時僅允許一份存檔在途；若關閉前上一份草稿回執超過宿主等待上限（1 秒），最後尚未送出的一至兩秒打字可能來不及落盤，先前暫存內容不受影響。
- 整份 HTML 超過 70 MiB 不收：主檔在開 Chrome 之前結束碼 1（C-159）；文字檔轉成的網頁超過 70 MiB 也結束碼 1（C-160）。網頁用到的素材（同資料夾的圖片、CSS、字型等）單一超過 70 MiB，拍圖時立刻結束碼 1，訊息指出是哪個檔；資料夾裡沒被網頁用到的大檔不影響（C-161）。整份 HTML 以 base64 放進一則 CDP 訊息，單則約 75 MiB 以上會斷線（實測 74 可、76 不行）。
- 互動才出現的內容拍不到；JS 計時器驅動的內容不保證。
- 很長的頁（`H > 2·hmax`）的整頁意見，截圖只有最上面一段。框本身高到接近整頁的意見，截圖仍會很窄（沒有處理）。
- 刻意讓每一塊都拖到快逾時的 HTML，一個檔最多可以拖約 50 分鐘；按 Ctrl-C 停。
- Chrome 啟動逾時或中止時只強制結束主行程。子行程會不會跟著退出只在 Linux、`--no-sandbox` 量過（會）；開沙箱與 macOS 沒驗。
- Chrome 啟動有回應、之後拍圖時才卡住：HTML、文字有逾時，圖片沒有。按 Ctrl-C 可結束（結束碼 2）；強制結束時 Chrome 子行程的情況同上一條。
- 程式產生的元素，選擇器在原始碼裡找不到；被蓋住的元素可能被點到。
- 輸入檔改內容或換位置，草稿接不回。
- 素材變了而主檔沒變：框可能指到別的東西（接回時要看位置）；超出頁面而調整過的框，一旦存檔就拿不回原座標；畫面只說有調整，不標是哪幾則（含已送出過的）。
- 大半在頁外、露出不到 6 螢幕 px 的元素：點它成的意見，重開後 `element` 是 null。
- 圖片只擋單邊 65535 px；總面積的上限沒量，很大的圖仍可能在畫面上整片空白。圖片檔本身超過 70 MiB 不收（C-162）；70～75 MiB 之間實測開得了的圖，現在也一律被擋。
- 草稿清理只看多久沒寫入，不知道有沒有視窗開著：開著超過 30 天都沒存檔的視窗，它已存的意見可能被另一個指令清掉，那個視窗之後也不保證能存、能送。README 要寫。
- 安裝 skill 時，檢查與改寫之間有人同時改同一份檔，擋不住。
- PDF：缺字型時用替代字型，文字框的高度跟著替代字型（量過同一個字 22 與 31 pt），可能比字高出一截；中文跨行的 `element_text` 中間多一個空白；`kill -9` `redpen` 會留下轉檔行程，沒有人替它計時。
- PDF：頁面上側躺的日文不處理。順時針、逆時針側躺的字，交給 AI 的文字都會倒序、字間有空格，框也比字寬；逆時針的輸出和正常直排字分不出來（`pdftotext` 不給文字方向），硬猜會改壞直排字，所以都不處理，請看截圖。順時針也不處理，因為只修一個方向會讓兩個方向的結果不一致，而且 `pdftotext` 不給可靠的方向。
- PDF：轉檔工具的記憶體不設限，刻意構造的檔可能在逾時前吃光記憶體。兩個工具都回報成功、頁數也一致但內容缺漏的壞檔，看不出來；例如頁樹 `/Count` 寫錯時兩個工具一起照錯的數字走（實測 5 頁的檔：寫 2 只出 2 頁、寫 8 出 8 頁），沒有任何提示。
- 網頁用 iframe 嵌自己時，那一格是空白（主文件只供應一次）。
- 尚未驗證：macOS 上長頁拖框的順暢度與記憶體、各 AI 工具實際執行與它們的指令沙箱能否開埠與啟動 Chrome。
- 背景指令結束時，有些 AI 工具不會自動通知；送出後要跟它說一聲。

- PPTX：轉成網頁超過 70 MiB 不收（整份 HTML 以 base64 放進一則 CDP 訊息）；圖很多的簡報可能開不了，匯出成 PDF 再開。版面是 officecli 排的，和 PowerPoint 不同時，匯出成 PDF 再開；不自動判斷版面對不對。連結圖片是灰色佔位框、連結的背景與填色會缺；公式顯示 LaTeX 原始碼、3D 模型不保證；動畫與轉場只拍靜態；沒指定字型的日文可能是中文字形；`游ゴシック Light` 會用 Medium；officecli 換版後舊草稿的元素可能對不上；其他版本的 officecli 沒試過（結構對不上就讀不懂）；沙箱開著的 Chrome 沒驗；HTML 與記憶體（Node 峰值約為 HTML 大小的數倍）未量；officecli、Chrome 的記憶體不設限。

**捨棄的方案**：活網頁圈選；單一 HTML 檔下載 JSON（指令拿不到）；`file://` 拍圖（能讀本機檔）；開 CDP 偵錯埠（任何本機程式可接管）；固定埠；pid 鎖檔（pid 重用會鎖住）；結果與草稿放同一處（`/tmp` 會清、家目錄會越積越多）；要求 `redpen` 在 PATH（AI 工具的 shell 環境不一定一樣）；用連結把 skill 指回 repo（帶不了指令路徑、分不出有沒有被改過，且不是每個工具都寫明支援）。

**規模（估計）**：實作約 2,000 行，測試約 1,300 行。

## 13. 介面契約

每條要有會轉紅的測試（`node --test`），可以分成多個同號測試；每一句都測到才算驗到。編號不重用。

**指令、存檔、輸出資料夾**
- C-1 無檔案或不認得的選項 → 1、stdout 空、stderr 有用法；`--help`、`--version` 印到 stdout → 0。都不建資料夾。
- C-2 任一檔不存在／是目錄／副檔名不支援／同一真實路徑給兩次 → 1、指出哪個檔與原因，沒開瀏覽器、沒開埠。
- C-3 Chrome 指向不存在的路徑 → 1、指出工具名與裝法。
- C-4 送出且 stdout 寫完 → 0（寫不完見 C-50）；stdout 恰為一個 JSON＋換行，與 `<dir>/feedback.json` 位元組相同；大於 64KB 經管線不截斷。
- C-5 發布前取消、SIGINT、SIGTERM、SIGHUP → 2、stdout 空、無 `feedback.json`、草稿在。
- C-6 存活連線全斷、寬限期（`REDPEN_CLOSE_GRACE_MS`）內沒任一條接回 → 2；接回 → 繼續；兩條斷一條 → 繼續；從未連上 → 繼續。
- C-7 檔案與 `--out` 檢查通過後，stderr 第一行是 `redpen: dir <輸出資料夾真實路徑>`；發布前該處沒有 `feedback.json`。
- C-8 以 0、1、2 結束後，埠已關、沒有遺留的 Chrome 與工作資料夾（`kill -9` 不保證）。
- C-142 Chrome 開得起來但不回第一個指令 → 到啟動上限後 1、stderr 說沒有回應；Chrome 主行程已結束、暫存設定檔已刪、沒有 `feedback.json`。
- C-143 等第一個回覆時只有 `redpen` 收到 SIGINT 或 SIGTERM（Chrome 沒收到）→ 不等上限就回 2；Chrome 主行程與暫存設定檔同 C-142。
- C-9 送出時寫圖或 JSON 失敗 → 500、行程還在、無 `feedback.json`、草稿在；排除原因後再送成功。
- C-10 不論 umask，redpen 建的資料夾 0700、寫的資料檔 0600。
- C-11 `PUT /api/draft` 回 200 後 `kill -9`，再開同一檔（即使搭配別的檔）→ `/api/doc` 給回該 mark。
- C-12 內容改過再開 → 舊 mark 不載入；stderr 報沒送出過的則數，逐則算（10 則送出過＋1 則新的 → 報 1）。
- C-13 第一個還在時第二個開同一檔：不被擋，拿得到第一個已回 200 的全部意見；接手完成後，第一個的存檔、`plan`、`submit` → 409 `taken_over`，第二個的草稿不被改。接手落在第一個送出的最後檢查之後（停在 `checked`）：第一個照常發布、0，第二個的草稿（含之後新存的）原樣還在。第一個被 `kill -9` 後照樣可開。
- C-14 超過 30 天沒動的草稿啟動時刪、較新的留；這次要開的檔的草稿先接手、不會被清掉。任何輸出資料夾裡的已發布結果不被刪。
- C-15（撤銷：原為發布後清空草稿；改由 C-69）
- C-48 `plan` 之後、發布前伺服器處理到的任何 `PUT /api/draft` 讓舊 `planId` 的上傳與送出 → 409；發布的意見與該 `plan` 回應的 marks 一一相同。
- C-49 停在發布前送 SIGINT → 2、無 `feedback.json`、草稿在；停在發布後送 SIGINT → `feedback.json` 完整、0（stdout 已寫完）或 1。
- C-50 stdout 讀端先關掉再送出 → 1、不噴堆疊、`feedback.json` 完整、草稿在、stderr 指出路徑。
- C-54 轉檔期間改掉原檔（改回或不改回）：截圖與 `sha256` 都是快照的內容。
- C-60 停在 `post_publish`：同一 `planId` 再 `submit` → 204；`draft`、`plan`、`shot`、`cancel` → 409 `published`；`feedback.json` 與截圖位元組不變。
- C-61 接手方停在 `takeover_read`，舊視窗此時再存一則（200），放行 → 接手成功且含那一則；兩個新指令停在同一點一起放行 → 都起得來、都含全部已回 200 的意見，之後恰一個能存檔、另一個 409。
- C-62 兩個檔、第二個轉換失敗 → 1；第一個檔的草稿版號沒變，舊視窗照常能存能送。
- C-63 沒給 `--out`：輸出資料夾是 `/tmp` 真實路徑下新的 `redpen-*`、0700，連跑兩次不同；`dir` 與 stderr 第一行是它。
- C-64 `--out` 不存在而上層存在 → 建 0700 並使用；是自己的、群組與其他人不可寫的空資料夾 → 使用、權限不變。
- C-65 `--out` 非空、是檔案、是連結（含指到空資料夾、路徑帶尾斜線）、上層不存在、不能寫、別人擁有、群組或其他人可寫 → 1、指出原因、原內容不變、沒開埠。（擁有者判斷可用假的 stat 單測。）
- C-66 兩個指令同時給同一個空的 `--out`：恰一個繼續。
- C-67 發布前結束（取消、訊號、轉換失敗）→ redpen 寫的檔都刪掉；它建的資料夾也刪掉；原有的空資料夾回到空的。
- C-68 圈的期間輸出資料夾被刪、或換成另一個資料夾或連結 → `submit` 500、不發布、草稿在；上傳截圖與結束清理都不在那個路徑寫或刪任何東西（換上來的資料夾、連結指向處一個位元組不變）。
- C-69 發布後、stdout 寫出前，本次送出的 mark 在草稿最高版標 `sent: true`、版號比發布前大。重開同內容 → 帶回且帶 `sent`，`plan` 不含它們；拿掉 `sent` 再送得到同樣的意見（刪掉輸出資料夾後照樣成立）；送出過的和新增的混在一起 → 只送新增的。停在 `checked` 時 B 接手並新增 → A 照常發布、0，B 的草稿不被 A 改。停在 `checked` 時讓草稿資料夾不能寫 → 照常發布、0、stderr 警告，重開時那幾則沒有 `sent`。A 開、B 接手後存檔並送出，A 延遲到的 `PUT` → 409、草稿不變。
- C-70 23 張假圖（1600×900）：只啟動一次無頭瀏覽器、不做拍圖；啟動到印出網址 ≤10 秒。
- C-71 23 個檔只有第 1、12、23 個有意見 → `files` 23 筆、其他 `screenshots: []`、輸出資料夾裡的 PNG 恰為這三個檔的。

**轉換**
- C-16 HTML 色塊 fixture：元素框內像素是該色，含頁面圖上 y>16384 的。
- C-17 9000 CSS px 高的 HTML → `pages: 1`、三塊，底部標記在最後一塊；跨兩塊的元素是一個、框連續。
- C-18 IntersectionObserver 捲到才顯示的區塊、30 秒 CSS 淡入的區塊在圖上看得到。
- C-19 靜態 HTML 的每個 `element` 用 `querySelector` 在原檔剛好找到該元素，含 id 有空白、冒號、數字開頭、重複。
- C-20 文字檔元素行號正確；超過 6000 字與超長行不截斷；內容裡的 `<script>` 原樣顯示、不執行。
- C-21 EXIF 轉向 6 的 JPEG → 頁寬高是轉正後的。
- C-22 PDF 三頁：直的一頁、轉 90° 與轉 270° 的非正方形頁各一（旋轉頁有字落在未旋轉的寬高範圍外；其中一個字含 `&` 與 `<`）→ 3 頁，每頁都有元素、元素框蓋到字的像素、元素 `text` 是原字；純圖 PDF → `no_text_layer`、無元素。
- C-23（撤銷：LibreOffice 的拒收，不再適用）。
- C-24 兩張投影片的 PPTX → 2 頁。
- C-25 合計超過 100 塊 → 1。單一 HTML、文字檔自己就超過時，一塊都不拍就拒絕。
- C-26 `while(true)` 的 HTML 在逾時內 → 1、Chrome 子行程收掉；`alert()` 不卡住。
- C-27 惡意 HTML fixture（含 Web Worker、SharedWorker、WebRTC）→ 只聽 127.0.0.1 的 TCP、UDP 金絲雀 0 次、警告 `external_blocked`；對照組（拿掉旗標與攔截）>0 次。兩邊都關掉區域網路限制。（啟動參數的測試只看有沒有帶封網 proxy 與 WebRTC 限制，不代表這一條已驗到。）
- C-28 同資料夾的 png／css／js 載得到；`../`、`%2e%2e/`、`%2f`、`%5c`、指到外面的連結、點開頭、非白名單副檔名、`file://`，以及用 meta refresh 或 iframe 拿以上任一，都拿不到。
- C-115 主文件自己要求重新整理（`<meta http-equiv="refresh" content="0">`、延遲 2 秒的長頁、腳本呼叫 `location.reload()`）→ 照常拍完，圖與元素有頁面內容，沒有 `external_blocked`。
- C-46 `pdftoppm`／`pdftotext`／`officecli` 指向不存在的路徑而輸入需要它 → 1、指出工具名與裝法；只開圖片不受影響。（PPTX 的部分見 C-145～C-153）
- C-102 加密的 PDF，或工具讀不了（不符第 8 節成功條件）的 PDF → 1、指出哪個檔，不開埠、不留任何檔；訊息不含工具的輸出。
- C-103 超過 100 頁的 PDF → 1，`pdftoppm` 沒被呼叫。
- C-104 PDF 元素照第 8 節：id、順序、`parent`、`line` 是 null、`text` 最多 501 碼點、座標是夾進頁內的像素；沒字或兩個方向比例都差超過 1% 的頁沒有元素、該檔有一次 `no_text_layer`；旋轉頁的 XML fixture（頁 300×200、PNG 400×600、字框 y 超過 200）→ 元素座標是字框的 2 倍，不被丟掉或夾扁；近正方形旋轉頁（頁 200×201、PNG 402×400、字框靠右下）→ 座標是字框的 2 倍（±0.5 px）；字的內文 `A&amp;B &lt;x&gt;` → `text` 是 `A&B <x>`。
- C-105 轉檔工具逾時或被中止 → 整個行程群組（含它起的子行程）收掉；工具正常結束但留下背景子行程，也收掉。轉檔中收到 SIGINT（含第二次）→ 2、不留任何檔、程序退出時工作資料夾已刪、沒有遺留的工具行程；逾時 → 1。兩個假工具各睡超過總時限的一半（用 `REDPEN_RENDER_TIMEOUT_MS` 改短）→ 1。轉檔成功後（印出網址時）工作資料夾已不存在。
- C-106（撤銷：`.pptx` 改為收，見 C-145～C-158）。
- C-111 用假工具：任一個結束碼非 0、`bbox.html` 沒有 `<page>`、PNG 的編號和 1～N 不一致（少、多、跳號）→ 各自是 1、指出哪個檔與哪個工具，不開埠、不留任何檔。10 頁以上、編號補零時照頁號配對。
- C-112 用假工具記下參數：輸入是子資料夾裡的 `input.pdf`、輸出也在同一個子資料夾、原檔名不在參數裡；工具讀 stdin 直接到結尾。
- C-55 拍圖中的頁面 `isSecureContext` 為 false，沒有 `navigator.serviceWorker` 與 `WebTransport`。
- C-56（撤銷）。
- C-57（撤銷）。
- C-92 轉檔進行中收到 SIGINT → 不等轉完（遠早於 30 秒逾時）就回 2、不留任何檔、Chrome 收掉。
- C-93 HTML、文字檔的元素 `text` 最多 501 個碼點；更長的元素，`feedback.json` 的 `element_text` 仍是 500 字＋`…`。
- C-96 `.txt`／`.md`／`.markdown` 不是合法 UTF-8（含 UTF-16）→ 1、指出哪個檔、訊息說要 UTF-8，不開埠、不留任何檔；帶 BOM 的 UTF-8 照收，BOM 不出現在圖上與 `element_text`。
- C-98 圖片寬或高超過 65535 px → 1、指出哪個檔與原因，不開埠、不留任何檔；剛好 65535 照收。`render` 一樣拒絕（指出第幾張）。
- C-113 HTML、文字的逾時分段計：整檔花的時間超過單段上限、但每一段都在上限內 → 照常完成；任一段（含第二塊以後某一塊的拍圖）超過 → 拋「拍圖逾時」、關掉那個分頁。（用假的 `browser` 物件延遲指定的呼叫就能測，不靠機器快慢。）
- C-114 跨多塊、有折行、最後一塊不滿 8000 px 的文字檔：每塊 PNG 的寬高等於該塊尺寸；最後一塊裡的行，元素框內有字的像素；沒有 `layout_moved`。

**服務**
- C-29 只在 127.0.0.1 上聽。
- C-30 無 token → 401；錯 `Host`、寫入（含 `/api/session`）帶外來或缺 `Origin`、碼用第二次 → 403；沒有 CORS 標頭。
- C-31 回應帶第 11 節的 CSP 與 `no-referrer`；檔名、元素文字、意見裡的 `<img onerror>` 在畫面上是字；`ui/` 原始碼沒有 `innerHTML`、`insertAdjacentHTML`、`eval`。
- C-32 未知 `itemId`、頁碼超界、框超出頁、座標非有限數或寬高 <1、意見空或超長、`label` 超過 40、`input` 不在列舉、`sent` 不是布林 → 400，整份不寫；`baseRev` 不符 → 409。
- C-33 截圖名不在 plan、含路徑字元、不是 PNG、尺寸不符、超過大小 → 拒；缺圖就送出 → 409。

**輸出與共用塊**
- C-34 `files` 順序同參數、沒意見也列、`sha256` 是快照的。
- C-35 `n` 每檔從 1 連續、依寫下順序；刪一則、改一則後仍成立。
- C-36 `box_px` 整數、w,h≥1、在所屬截圖宣告尺寸內；整頁為 null；`screenshot` 指到同頁的圖；`region` 在頁內，換回原頁座標與原框誤差在一個縮放後像素內。
- C-37 `element` 只在 html、`line` 只在 text 非 null；`element_text` ≤501 字。
- C-38 圈的期間改檔或刪檔 → `changed: true`，否則 false。
- C-39 `planShots`：放得下 → 1 張；長頁兩個遠框 → 2 張各含其框；近框 → 1 張；巨框 → 高 ≤1600 且完整包含；`H > hmax` 的頁的整頁意見 → 見 C-126；隨機框性質測試：每則 mark 恰分配一次、框整個在所屬窗內、長邊 ≤1600、一定結束。
- C-40 端到端（非紅底的圖）：截圖在 `box_px` 四邊上是紅色，沒撞到時編號圓點在框角。
- C-126 `planShots`，`H > hmax` 的頁有整頁意見：`H ≤ 2·hmax` → 一張 `y0` 0、`h` H、`scale` 1600/H；`H > 2·hmax` → 一張 `y0` 0、`h` hmax、`scale` s。兩者都排最後、`ns` 是全部整頁意見。邊界：寬 500 時 H＝3200／3201，寬 2560（HTML 的實際寬）時 H＝5120／5121，寬 3000 時 H＝6000／6001。`H ≤ hmax` 的頁不變。
- C-127 `H > 2·hmax` 且上下顏色不同的頁做整頁意見，圈選送出與 `render` 兩條路各自產出的 PNG：寬 `min(W, 1600)`、`region` `[0, 0, W, hmax]`、下半部取樣點仍是頁面頂端那段的顏色。`AI-USAGE.md` 寫明這種圖只有最上面一段（審查看文字）。
- C-41 `core.js` 沒有 `import`、不提 `document`／`window`／`Date`／`Math.random`，Node 可直接載入。`core/vectors.json` 只由 `core.js` 的函式跑，`lib/desktop-vectors.json` 只由 `desktop-core.mjs` 的函式跑（各自的檔，不合併；放錯檔就紅）。
- C-42 `hitTest` 取容許距離內面積最小者、同面積取後者；框到多個 → 名稱為「…等 N 個」。
- C-52 `rebind`：元素還在、和框對得上（C-128）、名稱相符 → 保留 `itemId`；否則 null；框與 `sent` 不動。
- C-128 `rebind` 的對得上：元素中心在框內而框中心在元素框外（大框裡的小元素）→ 保留；框中心在元素框內而元素中心在框外（大元素裡的小框、比頁面寬的元素）→ 保留；框中心正好在元素框的角上也保留；兩個中心都對不上 → null。
- C-200 `core` 不匯出 `rebind`、`restore`、`planShots`、`buildFeedback`；它們在 `lib/desktop-core.mjs`（第 7 節）。
- C-201 `drawShot` 的第 5 個參數 `unit`：有傳 → 圓點半徑 `10·unit`、編號字 `12·unit`、線寬 `3·unit`；沒傳與原來一樣（圖寬 640 時半徑 10、線寬 3）；傳 `null` 當沒給，畫得與沒傳一樣（紅框不消失）。整頁意見（`box:null`）的起點也照 `unit`：圖寬 640、高 400、`unit` 2 時圓點在 (20, 372)，半徑 20（C-201 的整頁意見一則）。
- C-202 `restore` 換版後：`itemId` 指到已不存在的元素 → 清成 null；框與其餘欄位不動（`rebind` 在 `restore` 的尾巴上，少了它舊的 `itemId` 會留著）。
- C-91 `restore`：頁內的框原樣；部分超出 → 交集、四個整數、寬高 ≥1；整個在頁外 → `box: null`、`itemId: null`。`comment`、`label`、`input`、`sent` 一字不動；`moved` 等於 `box` 被改的則數；不改傳入的東西。結果都通過 C-32。
- C-58 兩則同框、圖放得下：兩圓點不重疊且不出圖；1×1 的圖同框兩則：不丟例外、各有 `n`、截圖仍 1×1。

**畫面**
- C-43 點元素 → 打字 → Enter 成一則；拖出框；按鈕或數字 1–6 → `phrase`；再點同處或「選大一塊」往外擴一層；Shift+Enter 換行；Esc 取消小框；沒有未送出的意見、小框裡也沒有字（去空白後）時，送出鈕停用；小框裡有字時按送出，先成一則再出現確認（原本一則都沒有也一樣），確認後等存好再送；「不送了」→ 2。
- C-44 輸入法組字中的 Enter 不成一則。
- C-47 「已存」只在伺服器回 200 且內容相符時出現；PUT 失敗 → 「沒存到」、字還在、恢復後補存；有未存或小框有字時離開頁面先問；收到 `taken_over` 顯示說明。
- C-51 存檔回應被延遲時打完一則立刻按送出並確認（含小框裡還有字，以及原本沒有任何未送出意見、只有小框有字）→ `feedback.json` 含全部意見。
- C-53 接回草稿時有「上次寫的，請看框的位置」提示；送出過的標「已送出過」、灰色虛線，可逐則或全部「再送」；改它的字或框後標記消失，只有 `element` 被清（`rebind`）不消失。
- C-59 刪一則、點清單跳到該處並閃一下、點文字改字；⌘Z 撤上一則（小框開著時見 C-136）；整頁意見（按鈕與 Enter 鍵）；點縮圖換頁；換頁或點別處時框裡的字自動成一則。
- C-136 小框開著，焦點在輸入框或在框外（按鈕、頁面本體）：Ctrl+Z 只復原輸入框打的字、Ctrl+⇧Z 重做（焦點回到輸入框）；小框不關、意見清單與草稿不變；空框按了什麼都不發生。
- C-137 收掉小框（成一則、Esc）之後再開的小框，按 Ctrl+Z、再按 Ctrl+⇧Z，不出現前一框打過的字。
- C-138 打字後按短語鈕，Ctrl+Z 只拿掉短語、打的字還在；Ctrl+⇧Z 加回，內容和剛按完短語時相同。
- C-72 ← → 依序走過所有檔的所有頁（一檔最後一頁再 → 到下一檔第一頁；頭尾不繞回），PDF、PPTX 另有 ↑↓；小框開著時方向鍵只移游標。檔案清單列出全部檔，有意見的顯示則數，目前檔標示並自動捲進可視範圍。用 23 個單頁檔測。
- C-94 同一個 HTML、素材改到頁面變矮後再開：意見全部帶回、文字一字不差，`PUT` 回 200，畫面的警告行有調整說明、stderr 有則數，發布後該檔 `warnings` 含 `marks_moved`。只接回、沒存檔就結束，素材還原後再開 → 框在原位、沒有該警告。
- C-95 頁面圖高超過 65535 px 的頁：畫面最底部看得到內容、能在那裡成一則、框座標是正確的頁面像素；跨兩塊的框是連的；有點陣的畫布寬高等於頁寬×它那一塊的高；畫面傳給 `drawShot` 的 `shot` 是整頁（`width`＝`w`＝頁寬、`height`＝`h`＝頁高）。
- C-97 檔有警告 → 看該檔時畫面有一行列出全部警告的中文說明；沒警告的檔沒有這一行；換檔跟著換。
- C-116 1280×800 視窗、11 塊的 HTML：開啟後有點陣的畫布只有可視的塊和前後各一塊，最後一塊 0×0，全部顯示高加總＝頁高×`s`；捲到底後最後一塊有點陣、第一塊 0×0；捲回頂端第一塊重新畫出、先前加的框還在、意見則數不變。小框打了字後捲到另一端，字還在，按 Enter 成在原框的一則。送出後，跨塊框的截圖在取樣點是 fixture 的色塊顏色，框是紅的（整頁意見的截圖見 C-127）。
- C-117 1280×800 視窗下：`html`（含不到一個畫面高的）與高大於寬 3 倍的圖 → 顯示寬＝min(頁寬, `Wv`)（±1px），超出畫面高就能上下捲；高不超過寬 3 倍的大圖 → 不用捲，圖的下緣不超過畫面區下緣；小圖不放大超過 1 倍。
- C-118 三塊以上的頁：相鄰兩塊前一張下緣＝後一張上緣（±1px）、左緣與寬相同；每一張的游標是十字、`touch-action` 是 `none`。
- C-119 在長頁上按下、指標不動、捲超過 5px、放開 → 成一個框，框高＝捲動距離換回頁面像素（誤差 2 個畫面像素內）。
- C-120 目標框在可視範圍外：點清單、點意見文字 → 框進到可視範圍，點文字時小框開在框旁。用 ⌘Z 撤掉可視範圍外的一則 → 捲動位置不變。
- C-121 在頁內包住 `createImageBitmap` 與 `close` 計數：多塊頁與大圖上下捲、換頁、換檔、加框、送出之後停下來，還沒 close 的解碼圖只有：長頁目前保留範圍的塊、一般頁合計不超過 6400 萬像素的那些（目前頁一張超過時只有它），另外容許多 1 塊。
- C-122 可視範圍還有沒畫好的塊時（頁內讓 `createImageBitmap` 暫不完成）按下並拖曳 → 不成框、不開小框；畫好之後同樣的操作成一個框。捲軸一次跳到遠處、重畫之前就按下 → 也不成框。
- C-123 看過的一般頁（仍在 6400 萬像素內）翻走再翻回：第一個畫格畫布就有該圖的內容，沒有重新 `createImageBitmap`。
- C-124 縮圖依檔、頁留在畫面之外：換頁、清單重建時不重新抓圖，同一頁的縮圖元素不換；只有一頁的檔不為縮圖抓圖。
- C-125 透明的圖：換到同尺寸的另一頁後、拖框移動後、閃爍結束後，畫布透明處沒有前一次畫的像素。
- C-129 真的拍圖往返（網頁、純文字；PDF 支援後同樣）：在很高的元素裡拖一個沒蓋到它中心的小框、點一個比頁面寬的網頁元素 → 存檔、同一組檔重開、送出 → `element`、`line`、`element_text` 和不重開直接送出相同。主檔不變、只改素材讓元素移到兩個中心都對不上 → `element` 是 null。
- C-130 下列各從真的拍圖走到畫面或 `feedback.json`（不用手寫的頁面資料）：比 1280 寬的網頁、拍圖中版面持續下移的網頁、引用外部資源的網頁，畫面各顯示第 8 節表裡那一句，`warnings` 各含 `clipped_width`、`layout_moved`、`external_blocked`；按「往外一層」後送出，`element` 是父元素；送出後重開，已送出那則的 `itemId` 仍在；拖框含兩個以上葉元素，`pointed_at` 以 `等 N 個` 結尾、重開後 `element` 仍在。
- C-78 ⌘Enter、Ctrl+Enter 不送出（小框開著與沒開著都是），畫面上沒有這個提示。
- C-79 按「送出」只出現確認「送出 N 則意見？」：N 是這次會送的則數（含剛由小框成的那一則，不含送出過而沒按「再送」的）；最後一個有意見（含送出過的）的頁之後還有頁時，加一句「第 a～b 張還沒有意見」（張＝跨檔的頁流水號，只剩一張寫「第 a 張」）。鈕是「送出」「再看看」，焦點在「再看看」；Esc 同「再看看」，意見都在。只有確認框的「送出」會送，雙擊或按住 Enter 不會送出。確認開著時其他快捷鍵（方向鍵、數字鍵、⌘Z 等）不作用。
- C-80 開啟時有接回「已送出過」的意見 → 停在最後一個有意見的頁的下一頁（已是最後一頁就停在它）；沒有送出過的 → 第一頁。
- C-81 送出成功的畫面說明：要接著圈，請 AI 用同樣的檔再開一次，會接在上次送出的意見之後（改過內容的檔不會記得）。

**手機回覆（`render`）**
- C-82 合法回覆 → 0；stdout 恰為 `feedback.json` 的位元組，stderr 第一行是 `redpen: dir …`；`files` 順序同參數、沒意見的也列。`--marks -` 從標準輸入讀，結果相同。
- C-83 同一組圖、同一批意見，`render` 和圈選送出的 `feedback.json` 除 `dir` 外相同（含截圖檔名、寬高、`region`、`box_px`、`n`）；不保證像素逐位元組相同。`changed` 同圈選：發布前原圖（含沒意見的）被換掉或刪掉 → 該檔 `true`。
- C-84 `v` 是 1 且 `cancelled: true` → 2、stdout 空、不建輸出資料夾、不啟動 Chrome、不讀圖、不檢查其他欄位。
- C-85 回覆讀不到、超過 5MB、不是 JSON、`v` 不是 1、有 `cancelled` 而不是布林（省略＝沒取消）；或（沒取消時）`count` 不是正整數或不等於圖數、`pages` 不是非空陣列、`i` 超出 1…`count` 或重複、`sha256` 格式錯、`width`／`height` 不是正整數、某筆沒有意見、`itemId` 有給而不是 null、任一則違反 C-32 的意見規則（含框超出寬高）→ 1、不啟動 Chrome、不建輸出資料夾；問題在某一張時 stderr 指出第幾張。
- C-86 有意見的圖 `sha256` 不符 → 1、指出第幾張、不啟動 Chrome、不建輸出資料夾；寬高與解碼結果不符 → 1、指出第幾張、不留下任何檔（含它建的資料夾）。
- C-87 圖檔檢查同 C-2；`.html`、`.pdf` 等非圖片 → 1；解碼失敗（含沒意見的圖）、超過 100 張 → 1、不留下任何檔。缺 `--marks`、沒有圖、`--no-open` 或不認得的選項 → 1、stderr 有用法。
- C-88 `--out` 的規則同 C-63～C-67。讀完回覆之後、發布前收到訊號 → 2、不留下任何檔；stdout 寫不完 → 1、`feedback.json` 完整。
- C-144 `render` 有兩個卡點：解碼沒意見的圖（`renderImage`）、畫框有意見的圖（`renderShots`），都停在 `Runtime.evaluate`。各卡住一次、各只對 `redpen` 送一次 SIGINT、一次 SIGTERM（Chrome 沒收到、也不理 `Browser.close`）→ 幾秒內回 2、stdout 空、沒有 `feedback.json`；Chrome 主行程已結束、暫存設定檔已刪。
- C-89 `render` 不監聽任何埠；Chrome 只以無頭方式啟動、不另開瀏覽器視窗；不讀寫草稿（不建立草稿資料夾）與 skill 位置。
- C-90 截圖的 `box_px` 四邊是紅色；EXIF 轉向 6 的 JPEG 配轉正後的座標，框落在轉正後的位置。

**使用說明與 skill**
- C-45 `AI-USAGE.md` 的 JSON 範例能解析，且和實際輸出通過同一支檢查：欄位名、型別、值域（`sha256` 64 個小寫十六進位、`box_px` 在圖內、`region` 與尺寸比例相符）。
- C-73 假 HOME 上 `skill install` → 兩個位置各一個 `SKILL.md`：第一行是 `---`、有 `name` 與 `description`、沒有剩下的佔位符、指令是目前 `redpen.mjs` 的絕對路徑（路徑含空白、單引號、`$` 時 shell 照原意解讀；含反引號或換行 → 1、兩個位置都沒寫）、檔尾標記的版本與雜湊正確。設了 `CLAUDE_CONFIG_DIR` 時 Claude 那份在它底下。
- C-74 再跑一次 → 檔案不被改寫、0；舊版（雜湊相符、內容不同）→ 更新。
- C-75 被改過、沒標記、資料夾或檔是連結 → 不動、說明是哪一種、1；另一個位置照常處理，寫入失敗時也一樣、逐位置回報；排除原因後重跑 `install` → 已裝好的不改寫（`已是最新`）、缺的補齊、0。
- C-76 `remove` 只刪自己裝且沒改過的，空的 `redpen/` 一併刪；`status` 不寫任何東西、印兩個位置的狀態與版本。`remove` 時 `redpen/` 裡還有別的檔 → 只刪 `SKILL.md`、訊息講明資料夾留著、0；資料夾因權限刪不掉 → 1、訊息講明 `SKILL.md` 已移除。`redpen/` 是空的而沒有 `SKILL.md` → `沒有安裝`、0、資料夾留著。
- C-77 假 HOME 上跑圈選指令、`--help`、`--version`、`skill status` 後，兩個 skill 位置不存在也沒有被建立；`skill` 子指令不讀不寫別的 skill；`redpen/` 以外只建缺少的上層資料夾與暫存檔。
- C-99 `--help` → 0，stdout 列出 §3 的四種用法（含 `render`、`skill`）。`redpen skill` 缺動作、不認得的動作或多餘參數 → 1、stderr 有用法、stdout 空，兩個 skill 位置不讀不寫。
- C-100 `skill` 子指令照第 5 節的表：每個位置一行到 stdout（新建的上層資料夾另外各一行）、結束碼照表；不啟動 Chrome、不開埠、不建輸出資料夾。
- C-101 裝出來的 `SKILL.md` 有 `render --marks` 的用法，指令前段和其他地方一樣是代入後的 `node '…'`。（圖的順序、只用本人交來的回覆、結束碼 2 由審查看文字。）
- C-107 `HOME` 或有設的 `CLAUDE_CONFIG_DIR` 是相對路徑 → `skill` 的三個動作都是 1、stderr 有原因、stdout 空，什麼都不建不寫。
- C-108 暫存檔建在 `redpen/` 外：`redpen/` 已存在而 `skills/` 唯讀時 `install` → 該位置 `失敗：EACCES`、`redpen/` 裡不多任何東西。`skills/` 裡留有 `.redpen-tmp-*`、`redpen/` 是空的 → `install` 照常成功、0。
- C-109 建了資料夾之後才失敗 → 這次建的空資料夾刪掉、不列在輸出。（測法：空的假 HOME、umask 0200 下跑 `install` → 兩個位置 `失敗：EACCES`、1、假 HOME 仍是空的。）
- C-110 空的假 HOME 上 `install` → 0；`redpen/` 與以上新建的資料夾權限 0700；`redpen/` 以上每個在 stdout 有一行 `已建立資料夾`。資料夾已存在時權限不變、不列。

- **C-145**（假）開 `.pptx`：officecli 收到的參數恰為 `view <dir>/input.pptx html -o <dir>/out.html`；input 的位元組等於原檔、0600、資料夾 0700；環境有 `OFFICECLI_SKIP_UPDATE=1`、`OFFICECLI_NO_AUTO_RESIDENT=1`，且父行程的 PATH、HOME 仍在；cwd 是該資料夾；參數裡沒有原檔名；`redpen` 在 stderr 印出 `redpen: http…` 網址時，該資料夾已刪。
- **C-146**（假）N 張 → N 頁，第 k 頁是第 k 張，每頁一塊，寬高＝設計尺寸×2（16:9 → 2560×1440、4:3 → 1920×1440、直式、比 1280 寬各一）；`kind` 是 `pptx`、分塊是 `image/png`、`warnings` 為 `[]`。
- **C-147**（假）每頁的圖和元素只有那一張：圖上沒有側欄、頁碼標籤、備忘稿、檔名標題；元素文字不含別張與備忘稿的字；最外層 `parent` 是 null；框都在頁內（超出的夾住、全在外的不列）。
- **C-148**（假）帶著會寫 inline `transform` 與 wrapper 寬高的縮放 script、投影片比視窗寬時：圖仍是設計尺寸，元素框內的像素是那個元素的顏色。
- **C-149**（真）5 張（含 1 張隱藏）各一個底色 → 5 頁，第 k 頁中央是第 k 色；`warnings` 為 `[]`。
- **C-150**（真）字有畫出來：英文與日文文字框裡有非底色像素；兩張同位置、同字數、不同日文字的框，像素不同（擋豆腐框）。
- **C-151**（真）第 2 張的內嵌圖片與一張背景圖片都畫在對應頁上。
- **C-152**（真）含連結圖片、連結背景、連結媒體、OLE 連結、超連結（指向只聽本機的金絲雀）、指向本機檔的連結圖片，以及內嵌 SVG（內含指向金絲雀的 `http:` 與指向本機圖檔的 `file:` 參照；一張當圖片、一張當背景填色，照 PowerPoint 的結構用 `asvg:svgBlip` 引用、`r:embed` 是點陣後備圖；SVG 裡另畫一個色塊）→ 金絲雀 0 次、本機檔的圖沒有出現在任何一頁、SVG 的色塊有畫出來（證明 SVG 真的被載入）；**本條紅就不收 PPTX**。對照：同一金絲雀由測試程式連得到。officecli 拒收某一種時，該種分開一個檔、斷言結束碼 1 且 0 次。
- **C-153**（假）失敗各一：起不來、結束碼非 0、被訊號結束、結束碼 0 但沒輸出、沒有投影片、`data-slide` 跳號、缺 `.slide`、邊長 0 與超過 5400、輸出超過 70 MiB → 1（訊息：這份簡報太大，請匯出成 PDF 再開）、指出哪個檔與原因，訊息不含假工具印的字與檔案內容，不開埠、不留檔、workDir 已刪。
- **C-154**（假）100 張可開；101 張 → 1，一張都沒拍。
- **C-155**（假）officecli 逾時 → 1、整個行程群組收掉；執行中收 SIGINT → 2、不留檔、workDir 已刪、沒有遺留行程。
- **C-156**（假）有空的 `.katex-formula` 且頁面向外抓資源 → 元素文字含公式原始碼，`warnings` 含 `external_blocked`。
- **C-157** `fontAliasCss()` 對第 8 節「PPTX」的字型別名表裡每個名字各有 400、700 兩條 `@font-face`，`local()` 順序如表。（效果已在 Mac 驗過，2027-01-01，officecli 1.0.169；CI 驗不到。）
- **C-158** `--help`、README、AI-USAGE 列出 `.pptx`、officecli、匯出 PDF 那一句；`--version` 是 0.4.0。
- **C-159** 主檔 `.html`、`.htm`：正好 70 MiB 過、多 1 位元組就拒絕（`check`，不開 Chrome）；69 MiB 開得了、拍出一頁、沒有警告（真的 Chrome）；71 MiB → 1，訊息含「檔案太大」「70 MiB」「同資料夾」，stdout 空，開 Chrome 之前就結束（stderr 沒有 `redpen: dir`），不建輸出資料夾。
- **C-160** 文字檔（`.txt`、`.md`）轉成的網頁超過 70 MiB → `check` 拒絕，訊息含「文字檔太大」「70 MiB」，不開 Chrome；一般大小照過。
- **C-161** 網頁用到的素材（同資料夾，含子資料夾；白名單副檔名）：70 MiB 過、拍得出一頁、沒有警告（真的 Chrome）；資料夾裡沒被網頁用到的 71 MiB 大檔 → 照常拍、沒有警告；被用到的 71 MiB → 拍圖立刻失敗（不等 30 秒逾時），訊息含相對路徑與「超過 70 MiB」；CLI 結束碼 1、stdout 空、不建輸出資料夾、stderr 沒有 `redpen: http`（沒有開埠）。先看大小再讀，超過的不進記憶體。
- **C-162** 圖片檔（`.png`、`.jpg`、`.jpeg`、`.webp`、`.gif`）位元組超過 70 MiB → `check` 拒絕（不開 Chrome），訊息含「檔案太大」「70 MiB」「改小」，`redpen` 與 `redpen render` 都是：結束碼 1、stdout 空、不建輸出資料夾；正好 70 MiB 過、多 1 位元組就拒絕（PNG、JPEG）。69 MiB 的 PNG 與 JPEG 開得了、解碼出圖、沒有警告（真的 Chrome）。文字檔上限用位元組算：24Mi 個日文字（約 72 MiB 位元組、字數少於 70 MiB）→ 拒絕。網頁引用的白名單外大檔（71 MiB 影片）不是素材：照常拍、沒有警告。素材超限而頁面 load 不觸發（素材請求在 load 之前就到）→ 拍圖立刻失敗，第一段的 30 秒計時器同時清掉。

**畫面與傳輸的界線**（C-163 至 C-167）。畫面（`app.js`）經 `mount(io)` 拿傳輸；電腦版的 `io` 在 `io-http.js`，入口 `desktop.js` 建立它並接離頁事件。

```ts
interface RedpenIo {
  load(): Promise<Doc>;                     // 網址帶 #c= 時換 token；讀 /api/doc；開存活連線
  tile(f: number, p: number, t: number): Promise<Blob>;
  saveDraft(f: number, marks: Mark[], baseRev: number): Promise<{ rev: number }>;
  submit(revs: number[], renderShot: (f: number, shot: ShotFile, marks: Numbered[]) => Promise<Blob>): Promise<{ state: 'queued' | 'sent' }>;
  cancel(): Promise<void>;
  close(): void;                            // 離頁：中止存活連線，不重連
  resume(): void;                           // 回頁：沒有連線時再連
  requestKeyboard?(): void;                 // 觸控模式開小框取得焦點後呼叫；可省略
}
// saveDraft、submit、cancel 遇到服務回的錯誤都丟 {code, message}，code 是第 6 節的代碼
```

連線中斷與恢復不通知畫面：現行畫面不顯示連線狀態，所以 `io` 沒有回呼；畫面要顯示時再加一個。`submit` 的 `state` 目前只有 `sent`，畫面不看它。

- **C-163** `ui/app.js` 不含 `fetch`、`/api/`、`sessionStorage`、`location`：傳輸只在 `io-http.js`。加任一個就紅。
- **C-164** 畫面只經傳進來的 `io`。假 `io`（`fetch` 換成會丟錯、不碰網路）啟動畫面：圈一次、存成一則、送出；送出的截圖由畫面畫（`renderShot`）、交給 `submit` 上傳，收到的是 `image/png`；畫面顯示「已送出，可以關掉」，沒有頁面錯誤。
- **C-165** 電腦版的 HTTP 動作照舊：存草稿、`plan`、取圖、上傳截圖、`submit` 的方法、路徑、`X-Redpen-Token` 與順序不變；`cancel` 同樣帶 token。
- **C-166** `pagehide` 中止存活連線且不重連；`pageshow`（`persisted`）後再連一條。
- **C-167** 衝突字句：存草稿收到 `stale_page`、`published`，送出收到 `stale_plan`，畫面顯示第 6 節對應的說明，未存的字與意見留著（`taken_over` 見 C-47）。
- **C-168** logic 在沒有網頁的 Node 直接載入（測試前 `fetch` 換成會丟錯）：狀態代碼的次序、小框的字成為一則、撤銷、換頁的目標、還沒有意見的頁、開始位置、未存與能不能送。`test/layers.test.mjs` 的單元測試；改壞（例如 `statusCode` 把已存排在超限之前）會紅。
- **C-169** 依賴方向：`logic` 只 import `logic`、`core`；`view` 只 import `logic`、`view`、`core`；`app.js` 只 import `logic`、`view`、`core`；`io-http.js` 不 import 畫面。掃描 import 語句（只允許相對路徑，認不得的檔也算錯）；`ui/logic/`、`ui/view/` 的檔用資料夾內容列出（資料夾裡多出的檔也檢查）；`from` 前後不必有空白（`import{$}from'…'`、`export … from` 都抓）。例如 logic 加一行 `import` 畫面的檔就紅。
- **C-170** logic 沒有 `document`、`window`、`fetch`、`sessionStorage`、`location`、`visualViewport`、`addEventListener`、`requestAnimationFrame`、計時器（`setTimeout`、`clearTimeout`）、`getBoundingClientRect`、`dataset`、`client*`、`offset*`、`scroll*`、`inner*`。掃描時註解不算；中文字不查。
- **C-171** 共用檔（`ui/shared-files.json` 列的檔）除 `io-shell.js` 限定取 `images/` 外不含 `fetch`，且不含 `eval`、`new Function`、`Function(`（不帶 new）、動態 `import(`、`innerHTML`、`insertAdjacentHTML`、外部網址（`http`、`https`、`ws`、`wss`）。每一項各有改壞會紅的證據。
- **C-172** 共用清單：列的檔都存在；清單內的檔只 import 清單內的檔；`logic`、`view`、`app.js`、`core/core.js` 都在清單裡（手機才不會少拷）。
- **C-173** 每則意見有穩定的 `id`：畫面新增時給、改的時候保留、載入時沒有的補上、有的不換；送出內容不變（伺服器的驗證不收 `id`，`validateMarks` 只取已知欄位）。
- **C-174** 草稿存檔（`logic/sync.js`，傳輸與計時器用參數傳進來）：存成功標已存；存不到用計時器 1500 ms 重送；衝突代碼停下、不重試；`bad_request` 標被拒、不重試；送出前三次存不到就丟 `unsaved`。
- **C-175** 畫面的每個檔不超過 300 行（`ui/app.js`、`ui/desktop.js`、`ui/io-http.js`、`ui/logic/`、`ui/view/` 底下的檔）。超過要在這裡寫理由；目前沒有超過的。
- **C-176** `mount` 回傳的 `back`：先關確認框、再關小框，關了回 `true`，沒有可關的回 `false`；`dirty()` 看小框的字與未存的版號；`flush()` 把小框的字存成一則，並等草稿的存檔結束。**`flush()` 結束不代表存成功**：存不到、超過上限時照樣結束、字不會送出；要知道存好了，要再看 `dirty()`（或狀態列）。電腦版不自動呼叫它們（`test/ui-io.test.mjs`，假 io 的頁）。
- **C-177** 重新整理後仍認得連線：網址的代碼換成 token 後存進 `sessionStorage`，重新整理後不用代碼也讀得到畫面（狀態列是「已存」）。改壞（不存 token）會紅。
- **C-178** 網址的一次性代碼兌換後清掉：網址列的 hash 不再有 `c=`。改壞（不呼叫 `history.replaceState`）會紅。
- **C-179** `pageshow` 只在 `persisted` 為真時重連：`persisted` 為假時不連、也不送任何請求；為真時送一條 `/api/alive`。改壞（不看 `persisted`）會紅。
- **C-180** 取圖失敗不當成功：圖拿不到時狀態列顯示「圖片載入失敗」，畫布沒有畫上（沒有 `dataset.drawn`），不顯示「已存」。改壞（失敗時回一張合法的 PNG）會紅。
- **C-181** 載入時沒有 `id` 的意見補上：存草稿時每則都有 `id`，而且不重複（假 io 的頁帶兩則沒有 id 的既有意見，再新增一則，`window.__ids`）。改壞（拿掉載入時的 `giveIds`）會紅。
- **C-182** `flush()` 等草稿存完才結束：草稿還在存時 `flush()` 不結束，存完才結束（假 io 按住草稿的存檔）。改壞（`flush` 不等存檔）會紅。
- **C-183** 版面判斷只在 `ui/view/layout.js`：`matchMedia` 不出現在別的檔；它的窄版與橫拿字串和 `style.css` 的 `@media` 一樣（#139，`test/phone-layout.test.mjs`）。
- **C-184** 窄版直拿（390×844、360×640）：不橫向捲動；看得到的按鈕都 ≥ 44×44 且在視窗內；沒有可撤的時撤銷停用；圖左右各留 12（照稿 .sheet）；小框標題是圈到的那段文字。
- **C-185** 橫拿（844×390）：圖在左、清單在右欄；看得到的按鈕都 ≥ 44×44 且在視窗內；圖左右各留 16（照稿）；頂列的檔名在上、狀態在下（同一個 44 高），檔名到「不送了」左邊。
- **C-186** 短版（可用高 < 240，小框開著）：只剩輸入框與取消，圖區與頁首收起；取消不存字、不送草稿；超字的提示在輸入框下面。
- **C-187** 撤銷：小框關著時拿掉這次新加、還在的最後一則；沒有可撤的停用；小框開著時撤銷等同取消（不存）。
- **C-188** back 一次關一層：確認框 → 小框 → 抽屜，都沒開回 `false`。
- **C-189** 一次只開一個內層：開抽屜時小框收起（字先存成一則）；開小框時抽屜收起。
- **C-190** 送出確認的兩顆鈕直排、各 ≥ 44；窄版的「不送了」先再問一次，按了確認才取消；電腦寬度照舊直接取消。
- **C-191** 電腦寬度（1280×800）的版面位置不變：標題列在 (220, 48)、高 48，圖區從 48 起，新加的鈕不顯示。改前改後的截圖（電腦寬度）像素相同，這一條靠人工比對，不在測試裡。
- **C-192** 觸控裝置（`pointer: coarse`）不顯示快捷鍵提示。
- **C-193** 窄版的換行鈕與短語按下時，輸入框保留焦點（鍵盤不收起）；換行真的插入、短語接在字後面。
- **C-194** 深色：正文顏色跟著深色的那一組 `:root` 變數。
- **C-195** 窄版：頁碼鈕開頁的抽屜（檔與頁）；意見清單抽屜最高 70%，底端在視窗內，清單自己捲。
- **C-196** 窄版的小框貼在看得到區域底端，左右各留 8、離底 8（沒有軟鍵盤時）；軟鍵盤出來時用 `visualViewport` 算底端。
- **C-197** 窄版：要使用者看的狀態說明（沒送出、沒存到、衝突、超過上限、已送出、圖片載入失敗）放在頂列下的提示列，整段看得全、不蓋住按鈕；提示列有字時頂列的 status 只在視覺上收起（報讀軟體仍唸得到）。提示列的高量出來，圖區的頂端跟著它（`--banner`），圖不被蓋住。
- **C-198** 窄版：短的狀態（已存、存檔中、打字中、送出中）留在頂列，提示列不出現；窄版的三個短句是「已存」「存檔中」「打字中」，320 寬也不截成「…」。哪些算短的由 logic 的 `QUIET_CODES` 決定。電腦寬度的狀態列照舊（全文在頂列）。
- **C-199** 圖讀不到：頂列有「再試一次」（手機與電腦都有）；點了清掉錯誤、重畫，缺的那塊再取一次；成功後狀態恢復，按鈕收起。
- **C-200** 電腦寬度點頁碼什麼都不做（`toggleDrawer` 只在窄版有作用）；頁碼的 `tabIndex` 電腦寬度是 −1，窄版是 0。
- **C-201** 窄版頁碼組（‹ 2 / 5 ›）：‹ 與 › 離外框兩邊的距離相同，箭頭都在框裡（直拿 390 與 320）。
- **C-202** 短版小框開著（高 < 240）：圖區滿寬（右半不留白），小框貼底。
- **C-203** 短版小框開著時 `#nl`（換行）看不到（短版小框沒有換行鈕）；本文件的 C-186 不寫換行。
- **C-204** 320×568 不破版：沒有橫向捲動、看得到的按鈕都 ≥ 44 且在視窗內、送出鈕夠寬（≥ 60）。
- **C-205** 窄版的警告、上次寫的、接著圈的說明整段看得全（不切字），圖區不被擠掉（高 ≥ 150）。
- **C-206** 橫拿（844×390）：提示列在右欄（頂列下），清單在它下面；圖在左欄，不被提示列蓋住。
- **C-207** 提示列的實際高用 `ResizeObserver` 量（`screen.js` 的 `watchBand`）：高度變了才寫 `--banner` 並重畫，不靠 refresh 的回傳值。有警告的檔載入後、換檔後，不改視窗，圖區頂端都在提示列下面。
- **C-208** 圖自動取回成功（沒有手動點）：畫布清掉錯誤時同步更新畫面，狀態與重試鈕收起。持續失敗時不會自己一直重取（取的次數停住），手動重試照 C-199。
- **C-209** 抽屜開著送出或不送了，完成後抽屜收起（執行前清掉 `s.drawer`），抽屜與頁碼鈕不跟著停用（換頁鈕照舊）。確認框收起後焦點回到開框前的控制；小框開著按「不送了」→「再看看」回輸入框、字還在；開框前的控制看不到或停用時給看得到的後備（送出或不送了），不掉到 BODY。
- **C-210** 暫存的清單（`logic/state.js` 的 `draftMarks`）是複本、不動 `f.marks`：新的加在後面、改舊的換掉；空字是原清單；超過 2000 字存前 2000 字；改了字才去掉「已送出」。改壞（不複製）會紅。
- **C-211** 小框的 `id` 在開框時給（`s.editor.id`）；暫存與確定同一個；沒給 id 時第一次用到才補，之後不換。改壞（每次另給）會紅。
- **C-212** `saveWhileTyping` 開時，停打 1000 ms 存一次暫存、一直打最多 2000 ms 存一次，用傳進來的計時器；沒開不排計時器。改壞（停打時間改 1500 ms）會紅。
- **C-213** 取消：停打存過暫存才把原清單再存一次，沒存過不多存；確定（`dirty`）收掉還在等的暫存計時器。改壞（`abandon` 不存）會紅。
- **C-214** 暫存存不到或衝突：小框的字與畫面清單都不動；存不到排 1500 ms 重試。改壞（存失敗時收框）會紅。
- **C-215** `deps` 不再有 `dirty`：畫面各檔改呼叫 `deps.sync.dirty`，`ui/view/` 與 `ui/app.js` 不含 `deps.dirty`。改壞（把 `dirty` 放回 deps）會紅。
- **C-216** `commitOnHidden` 預設關：轉背景時小框的字不存、框還開著。改壞（不看 host）會紅。
- **C-217** `commitOnHidden` 開：轉背景時小框的字成為一則並存草稿，框收起。改壞（轉背景不處理）會紅。
- **C-218** 超過上限（轉背景與 `flush()`）：框留著，存截到 2000 字的複本。改壞（不存截斷的複本）會紅。
- **C-219** `saveWhileTyping` 開：停打後存暫存那則，小框還開著、打的字還在。改壞（打字時不呼叫 `sync.typing`）會紅。
- **C-220** 暫存後按 Esc 取消：原清單再存一次（0 則）。改壞（取消不呼叫 `abandon`）會紅。
- **C-221** 中文組字中按 Enter：不確定、不關框、不存；組完的 Enter 才確定。改壞（拿掉 `isComposing` 判斷）會紅。
- **C-222** 開框時給的 `id`：暫存與確定的 `id` 一樣。改壞（每次另給）會紅。
- **C-223** 沒開 `saveWhileTyping` 也沒開 `commitOnHidden`：存檔（含重試）送的清單永遠是畫面清單，未確定的字不外送；開了同一情境會外送（對照）。改壞（`snapshotOf` 不看 `drafting`）會紅。
- **C-224** 存檔迴圈記下這次送的是不是暫存：重試送出暫存後取消，原清單再存一次；最後送的是畫面清單就不多存。改壞（不記 `drafted`）會紅。
- **C-225** 超過上限存的是截到 2000 字的複本；之後取消，原清單再存一次。改壞（暫存不截斷）會紅。
- **C-226** 短語按鈕的退路（`execCommand` 不支援、改 `value`）也排暫存：開了 `saveWhileTyping`，停打後存到接了短語的那則。改壞（退路不呼叫 `sync.typing`）會紅。
- **C-227** 取消無條件收掉停打計時器：還沒暫存過也收，不存；取消後開下一框，舊計時器不提前暫存；跨檔也一樣。改壞（取消只在暫存過時才收計時器）會紅。
- **C-228** 暫存過的新意見，字全刪空：草稿回到原清單（0 則，不新增意見）。改壞（清空不排暫存）會紅。
- **C-229** 已送出的意見改到一半清空：草稿回到原清單，「已送出」還在。改壞（同 C-228）會紅。
- **C-230** 沒給 host：超過上限時 `flush()` 不多存，框留著（和以前一樣）。改壞（超限無條件存）會紅。
- **C-231** 清空（`abandon`）：第一次暫存前不存、沒有待觸發的計時器；暫存在途時清空，最後送的是原清單。改壞（視圖空字不呼叫 `abandon`，或 `abandon` 不清計時器）會紅。

- **C-240** 觸控放手距離起點至多 8 畫面像素為點，以放手處命中；超過為框（`gesture.test.mjs`）。
- **C-241** 第二指落下取消單指框，直到全部離開才退出雙指模式（`gesture.test.mjs`）。
- **C-242** 雙指中點決定移動，距離決定倍率；倍率限制開啟倍率至八倍（`gesture.test.mjs`）。
- **C-243** Chrome 觸控點和拉框換算到圖座標（`touch.test.mjs`）。
- **C-244** 雙指縮放不收小框、保留字；放大後仍可圈（`touch.test.mjs`）。
- **C-245** 鍵盤縮小可視高度時倍率不變，框頂在圖區頂下 16；沒有手動移動時關小框回原捲動位置（`touch.test.mjs`）。
- **C-246** 長圖（高至少三倍寬）觸控開啟時填滿寬度、停在頂端（`touch.test.mjs`）。
- **C-247** 觸控紅框的線寬以螢幕像素為準，縮放後不變（`touch-render.test.mjs`）。
- **C-248** 換頁或旋轉時倍率回到開啟倍率（`touch-render.test.mjs`）。
- **C-249** 雙指可在圖區灰底開始，第二指落在灰底也有效；單指灰底不圈選（`touch-extra.test.mjs`）。
- **C-250** 雙指中換指或增減第三指不跳動，仍可接著縮放（`touch-extra.test.mjs`）。
- **C-251** 鍵盤已開著再圈下一框，新框頂仍捲到圖區頂下 16（`touch-extra.test.mjs`）。
- **C-252** 平常圖片置中、沒有多餘捲動空間，開關小框的圖片位置不跳（`touch-extra.test.mjs`）。
- **C-253** 小框開著時手動雙指縮放或平移：水平關框後保留；垂直小框開著時能移（不夾回置中），關框後回到自然範圍（圖蓋住整個圖區，沒有空隙）（`touch-extra.test.mjs`）。
- **C-254** 忙碌、確認框或抽屜開著時不處理觸控；取消或換頁中斷後可重新圈選（`touch-extra.test.mjs`）。
- **C-255** 手指增減後以當時的兩指位置與倍率重新起算（`gesture.test.mjs`）。
- **C-256** 縮放重畫每畫格最多一次，保留最後一次移動（`touch-extra.test.mjs`）。
- **C-257** 重置（抽屜、忙碌、換頁）或還沒畫好時按下的手指，全部離開前不起單指、不圈；放手與取消的那一指從記錄移除，其餘還按著的不起手勢（`gesture.test.mjs`）。
- **C-258** 抽屜開著時還按著的手指、沒畫好時按下的手指，放開後不圈；全部放開後一般的點恢復（`touch-extra.test.mjs`）。
- **C-259** 小框開著（鍵盤在）換方向，開啟倍率不用被壓矮的高算；關框後是收起鍵盤時的開啟倍率（`touch-render.test.mjs`）。
- **C-260** 使用者縮放過後，鍵盤出現與關框都不改他的倍率（`touch-render.test.mjs`）。
- **C-261** 小框有字時單指點別處，字存成一則（清單多一則、內容相同）（`touch-extra.test.mjs`）。
- **C-262** 還沒載好（沒有檔）時碰圖區不丟錯（`touch-extra.test.mjs`）。
- **C-263** 放手當下小框的輸入框就拿到焦點，在同一個事件裡、不等畫格；點與拉框後，觸控事件送完再等兩個畫格，焦點仍在輸入框（畫布上的 `touchend` 不補發點擊，`input.js` 的 `attach`）（`touch-extra.test.mjs`）。
- **C-264** 只有寬度改變、方向沒變時不重設倍率（`touch-render.test.mjs`）。
- **C-265** 從清單點另一頁的意見：小框的 `--touch-top` 是那一頁的位置（`touch-extra.test.mjs`）。
- **C-266** 提示列多行時，開啟倍率用實際的提示列高，圖不超出圖區（`touch-render.test.mjs`）。
- **C-267** 小框開著（鍵盤在）換方向後，收起鍵盤並關框，圖寬等於沒開框的同尺寸；關框、點別處、雙指平移三條路徑各一（`touch-render.test.mjs`）。
- **C-268** 橫拿開框後直拿、雙指平移再關框：倍率是直拿的開啟倍率，不是橫拿時的（`touch-render.test.mjs`）。
- **C-269** 沒旋轉時，鍵盤出現、關框、鍵盤收起，圖寬全程不變（`touch-render.test.mjs`）。
- **C-270** 同一頁從清單點遠處的意見，關框回到點之前的捲動位置（`touch-extra.test.mjs`）。
- **C-271** 放手前排著的移動先套用：第二指放手當下倍率已是移動後的，畫格凍結時也一樣（`touch-extra.test.mjs`）。
- **C-272** 橫拿條件（`style.css` 的兩個 `@media` 與 `ui/view/layout.js` 的 `PHONE_LANDSCAPE`）都含 `min-width: 500px`：直拿手機寬不到 500 時不論可用高多矮（如高鍵盤 390×484、412×440）都維持直拿版面，不分欄（`phone-layout.test.mjs`）。
- **C-273** 390 寬、高 240～499（如 390×484、412×440）小框開著：頂列＋圖＋小框直排，小框上緣不高於圖區下緣（超字提示出現時也不蓋住圖區），圈的框左右看得到、上緣在圖區內且在圖區上緣下方 16（含 390×484 長圖）（`phone-layout.test.mjs`、`touch-extra.test.mjs`）。
- **C-274** 觸控＋長圖時，頂列下的 `#band` 顯示「兩指可上下捲」（字只在 `screen.js`）；兩指移動途中提示與圖區上緣都不變，**手指全部離開後**才收起、之後這次開啟不再出現；小框開著時不顯示（關框後若還沒兩指移動過就再出現）；非觸控或一般頁不顯示（`touch-extra.test.mjs`）。
- **`RedpenIo` 擴充**：`Doc` 可帶 `notice?: string`（載入時顯示的一句說明，不被後續存檔清掉，純文字顯示）；`Page` 可帶 `unavailable?: string`（該頁無法圈選的原因；不抓圖、不開小框，該頁既有意見唯讀且不計入可送則數）；`RedpenIo` 可選實作 `overflow?(marksByFile: Mark[][]): { f: number; i: number }[]`，`submit` 回傳可帶 `left?: { f: number; i: number }[]`。分塊尺寸位於 `DocPage.tiles`。
- **C-275** 有 `io.overflow` 且回傳非空 `left`：按「送出」時確認框顯示「這次送 N 則；下面 M 則超過一次的上限，留著，重新打開再送」（不可圈頁的寫該頁原因，不是「超過上限」），並於 `#confirm-list` 逐則列出第幾張、名稱、意見開頭；`N === 0` 時 `#confirm-send` 停用；確認框的高不超過可視高，明細多時只有 `#confirm-list` 捲動，兩顆鈕一直在畫面內；送出後 `left` 的意見仍在且未標 `sent`。
- **C-276** `io.submit` 回 `{ state, left? }`：畫面只把不在 `left` 的標 `sent`；送出成功後 `#send` 停用；`left` 非空時 `#done` 一直顯示「已送出 N 則，剩 M 則。按 ✕ 關掉，重新打開再送」。`io.submit` 丟 `{ code: 'locked', message }` 時，`s.sentLocked` 存訊息字串（無 message 則預設「這次已經送過，重新打開再送」），`#send` 停用，且 `statusCode` 優先於 `notice` 回 `{ code: 'locked', message }`，不被存檔成功或抓圖失敗清掉。
- **C-277** 送出成功的狀態字句為「已送出，可以關掉」；畫面文字與 `screen.js` 不將「已送達」當作已寄到（既有的「還沒送達」不動）。
- **C-278** `Page.unavailable` 非空：該頁不呼叫 `io.tile`、不畫畫布、`#page-unavailable` 顯示原因字串（`textContent`）；點、拖、整頁 Enter 不開小框，「整頁」鈕停用；該頁既有意見唯讀（無「刪」、「再送」、點文字不開小框，`resendAll` 跳過）；只剩不可圈頁有未送意見時 `unsentCount() === 0` 且 `#send` 停用。其他頁照常圈、照常送。
- **C-279** `Doc.notice` 非空：`#doc-notice` 照字顯示（`textContent`，不解析 HTML），且之後 `saveDraft` 成功也不被清掉；沒有 `Doc.notice` 時隱藏。
- **C-280** `deps.touch` 為真時，`io.tile` 尚未完成期間頂列 `#status` 顯示「載入中」、不可圈（獨立旗標 `s.tileLoading`，`tile_loading` 列入 `QUIET_CODES`，不寫進 `s.notice`、不顯示在提示列）；載前後 `#band` 高與倍率不變；已有「沒送出」的通知時換頁，通知還在。舊頁晚到的失敗（該塊不在 `keep`，或不是目前這頁的；換頁後到下一次重畫前也一樣）不影響目前這頁的 `tileLoading` 與 `notice`。電腦版（`deps.touch` 為假）不顯示「載入中」。失敗時（兩邊皆然）將 `s.tileLoading` 設回 `false`，顯示「圖片載入失敗」與「再試一次」鈕，點了清錯誤並重畫再取一次，成功後恢復可圈。
- **C-281** 解碼後核對該塊尺寸（載到那塊時才知道）：`bitmap.width !== pg.width || bitmap.height !== pg.tiles[t].height` 時，記進 `mismatched` Set、`#page-unavailable` 顯示「尺寸對不上」（不寫進 `s.notice`，避免蓋掉送出失敗或被存檔清掉）、知道後整頁不可圈（`visibleReady()` 回 `false`）、`bitmap.close()` 不進快取，且重畫時不再重抓（`io.tile` 呼叫次數停在 1）；換到正常的頁時「尺寸對不上」消失、回到該頁時再出現；多塊長頁每塊與自己的 `tiles[t].height` 相符時照常可圈。
- **C-282** 100 個單頁檔載入後，`io.tile` 只被呼叫於目前頁（縮圖不抓）；換頁才抓下一頁。電腦版（無 `overflow`、無 `left`、無 `notice`、無 `unavailable`）行為與改前一致。
- **C-283** `load` 發 hello 並取得文件，缺通道、逾時或輸入不合會失敗；取圖走 `images/`，取消送空結果，close/resume 不送訊息。版本不為 1 的 receipt、ask 忽略。改壞 hello 旗標、逾時、取圖路徑或版本檢查應轉紅。
- **C-284** state 帶全部圖片和明寫的 sent，只認同 rid 的回執，不自動重試；最新 state 未獲確認不能送結果。改壞整份、sent、舊回執或確認順序應轉紅。
- **C-285** 有尺寸的頁面先取整框兩角並夾界，字串先去頭尾空白再依 code point 截斷；不合格式丟 bad_request。缺尺寸頁保留原意見內容，只補 sent。改壞截字、取整、空意見或缺尺寸頁夾界應轉紅。
- **C-286** 依上限挑選未送意見；不可用頁留在 state、排除 result 並列入 left；相同內容逾時重送沿用 rid，不呼叫 renderShot。result 恰好等於上限時全部送，少一字時留下超出的意見。改壞過濾、上限、id 或重送 rid 應轉紅。
- **C-287** back 回處理結果，close 等 flush 後回 true；未知詢問回 false，處理失敗仍回覆。改壞等待順序應轉紅。
- **C-288** 資料文字不產生 HTML 元素或額外訊息。改用 innerHTML 應轉紅。
- **C-289** 打字暫存並在取消時還原，已送標記保留。漏啟用打字暫存或轉背景提交應轉紅。
- **C-290** 共用清單限制網路與危險 API；入口無 inline script、外部資源並有 CSP。改壞 fetch 限制、路徑或 CSP 應轉紅。
- **C-291** 殼接頭零 import，入口只依賴 app 與 io-shell，內層不依賴入口，畫面檔不超過 300 行。跨層 import 應轉紅。
- **C-292** 兩個入口的 body 結構相同。改其中一份應轉紅。
- **C-293** 窄版頁碼到 100 / 100 一行，文字在頁碼組內、可超出自己的鈕且與箭頭保持至少 2px；390 寬字級 15px；390、360、320 直拿與 844×390 橫拿下各控制鈕在畫面內且不重疊。
- **C-294** 手機入口開 100 張只取目前圖片；延遲顯示載入中，失敗可重試，第 100 張意見存入完整 state。
- **C-295** 觸控模式（`deps.touch === true`）下 `openEditor` 在 `$('comment').focus()` 之後立即呼叫 `deps.io.requestKeyboard?.()`；`io-shell.js` 送出 `{ v: 1, type: 'keyboard', rid: <新 rid>, session: <最近一次 init.session>, action: 'show' }`，不放進 `pending`、不等回執、不擋小框開啟。*改壞：拿掉呼叫、移到 `focus()` 之前、少帶 `session` 或 `action: 'show'`、或放進 `pending` → 紅。*
- **C-296** 收到 `keyboard` 的 `receipt`（`ok: true` 或舊版 App 的 `ok: false`）均靜默忽略，畫面不出錯、`s.notice` 不變；`host.postMessage` 拋錯或尚未拿到 `session` 時也不丟錯、不擋開框。*改壞：對 `ok: false` 丟錯／設 `s.notice`、漏 `try/catch`、或無 `session` 仍送 → 紅。*
- **C-297** 非觸控模式（`deps.touch === false`，含電腦版）不呼叫 `requestKeyboard()`、不送出 `keyboard` 訊息；`io` 未實作 `requestKeyboard` 時 `openEditor` 照常運作。*改壞：拿掉 `if (deps.touch)` 或不用可選呼叫 `?.()` → 紅。*

## 14. 測試

- `core`：純單元測試＋`vectors.json`，畫圖用記錄呼叫的假 ctx。
- 指令與服務：真的起行程（`--no-open`），測試程式當瀏覽器打 API、上傳自製小 PNG。用只供測試的 `REDPEN_TEST_HOLD=after_snapshot|takeover_read|pre_publish|checked|post_publish|teardown` 停住再改檔、接手或送訊號。`checked` 在最後檢查與改名之間，用同步阻塞停住。
- `REDPEN_RENDER_TIMEOUT_MS` 只供測試，改每一段逾時與 PDF 兩個子行程合計逾時的毫秒數；不是設定項，`--help` 與 README 不寫。
- 畫面、拍圖、隔離：真的無頭 Chrome；任何測試服務只聽 127.0.0.1。畫面與傳輸的界線（C-163～C-167、C-176～C-180）在 `test/ui-io.test.mjs`；手機版面（C-183～C-209）在 `test/phone-layout.test.mjs`（真的 Chrome，390×844、360×640、844×390、390×230 等尺寸）；畫面的層次、依賴方向與共用檔（C-168～C-175）、暫存與不掉字（C-210～C-215、C-223～C-225、C-227、C-231）在 `test/layers.test.mjs`（純 Node，假計時器：`fire` 不動已清掉的）；暫存的瀏覽器部分（C-216～C-222、C-226、C-228～C-230）在 `test/ui-io.test.mjs`；假 `io` 的頁由假服務的 `/fake-io.html` 載入 `test/fake-io.js`。
- `render`：不監聽埠＝stderr 沒有 `redpen: http` 行，且用 `--import` 讓 `listen` 一呼叫就拋錯時仍回 0；不開視窗＝`CHROME` 指向「記下參數再轉給真 Chrome」的包裝，只被呼叫一次、帶 `--headless`、沒有 `http` 網址。停點靠標準輸入放行，所以停點測試的 `--marks` 用檔案。
- skill 與草稿：`HOME`、`REDPEN_STATE_DIR` 指到暫存目錄，清掉 `CLAUDE_CONFIG_DIR`、`XDG_STATE_HOME`；不碰真的家目錄。
- PDF／PPTX：缺工具時印「略過」；CI 設 `REDPEN_REQUIRE_ALL=1`，缺就紅。
- 測試檔是 `redpen/test/*.test.mjs`，共用塊的一定叫 `core.test.mjs`。CI 先檢查它在、跑完通過數要大於 0。`lib/chrome.mjs` 存在才檢查 Chrome 與沙箱，`lib/render/pdf.mjs` 存在才安裝並檢查 poppler，`lib/render/pptx.mjs` 存在才檢查 officecli；工具檢查是獨立步驟，不靠測試自己發現。
- fixture 全部假內容。
- 只能在 Mac 上手動試：很長的頁面在畫面上看得到（畫布上限只在 Linux 量過）、沙箱開著的 Chrome、`open`、中文輸入法、三種 AI 工具看得到並叫得動 skill。
