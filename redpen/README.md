# redpen

把要給 AI 看的檔（網頁、圖片、文字、Markdown、PDF、PPTX）開在 Chrome 裡，你在上面圈出問題、寫意見；送出後會得到一份紅框截圖和一個 JSON，交給 AI 工具去改。僅限 macOS。

## 需求

- macOS、Node 22 以上、Google Chrome（裝在 `/Applications` 就好）。`CHROME` 環境變數只換無頭拍圖用的執行檔；開給人看的視窗固定用名為 Google Chrome 的 App。
- 看 PDF 與 PPTX 要 poppler：`brew install poppler`（用到 `pdftotext`、`pdftoppm`）。
- 只有看 `.pptx` 才要 LibreOffice：`brew install --cask libreoffice`（用到 `soffice`；Linux 裝 `libreoffice-impress`）。其他檔不需要。不在 `PATH` 就用 `REDPEN_SOFFICE` 指定路徑。

## 用法

從 repo 根目錄跑（或用完整路徑）：

```bash
node redpen/redpen.mjs 網頁.html 圖.png          # 開在 Chrome，圈完送出
node redpen/redpen.mjs --out ~/Desktop/review 網頁.html   # 結果放在指定的資料夾
node redpen/redpen.mjs --no-open 網頁.html       # 不自動開視窗，網址印在 stderr
node redpen/redpen.mjs render --marks 回覆.json 圖.png    # 把已存的回覆 JSON 轉成截圖與結果（只收圖片）
node redpen/redpen.mjs skill install             # 把使用說明裝成 Claude Code、Codex、Antigravity 的 skill
node redpen/redpen.mjs skill status              # remove 也可以，看狀態或移除
```

- 一次可以開好幾個檔；全部檔合計最多 100 塊（網頁每 4000 CSS 像素一塊，PDF 與 PPTX 一頁一塊）。
- `--out` 指到的資料夾要是空的（或還不存在），它的上層資料夾要已存在。不指定就放在 `/tmp` 底下的新資料夾。
- 指令一開始會印一行 `redpen: dir …`，告訴你結果放在哪。

## 圈選

| 操作 | 結果 |
|---|---|
| 點一下 | 點到的元素（網頁、文字檔是那一段字或那一行，PDF 是文字區塊或行）；小框開在旁邊，標題是那段字。圖片沒有元素，點的地方就是一個小方框，標題是「這個位置」 |
| 同一處再點一次 | 往外選一層（選到父元素）；小框上的「選大一塊」也是這個 |
| 拖出一個框 | 框住的元素；框住的元素有好幾個時，標題寫「…等 N 個」 |
| 寫字、按 Enter | 存成一則意見（Shift+Enter 換行） |
| 小框空白時按 1–6 | 存成常用短語：字太小、看不懂、刪掉、位置怪、數字不對、太長 |
| 小框有字時按短語按鈕 | 短語接在後面 |
| 沒有小框時按 Enter（或「整頁意見」） | 整頁意見（不指任何位置） |
| Esc | 關掉小框，沒按 Enter 的字不存 |
| ⌘Enter | 沒有作用（不存，也不換行） |
| ⌘Z | 撤銷這次開著時新加的最近一則；刪掉的不會回來。小框開著時按 ⌘Z 會關掉小框，打到一半的字不存（不能用來復原錯字） |
| 清單裡的「刪」 | 刪掉那一則；點意見文字可以改字，點位置會跳到那一則 |
| ← → | 換頁（PDF 也可以用 ↑ ↓） |

**送出**：按右側的「送出」，會出現確認框（寫明幾則）；按「送出」才真的送，按「再看看」回去。點別處、換頁、按「送出」時，小框裡的字會自動存成一則。送出的意見會標「已送出過」，預設不再送。送出後畫面就鎖住、指令結束；要重送，用同樣的檔再開一次，按「再送」或「本檔全部再送」。「不送了」結束，不產生結果。

## 結果在哪

- 截圖（每張都是一段頁面，紅框與編號畫在上面）和 `feedback.json`，放在 `--out` 的資料夾或預設的 `/tmp` 資料夾。
- 送出後的 JSON 也印到 stdout；送出後指令結束，結束碼是 0。
- `/tmp` 會被系統清掉，要留的話用 `--out`。
- 按「不送了」立刻結束，不產生結果，結束碼是 2；關掉視窗 30 秒後也結束（碼 2）；Ctrl-C 也是碼 2。視窗一直沒有開起來（`--no-open` 沒人開，或 `open` 失敗）就不會自動結束，要用 Ctrl-C。出錯是 1。

## 會存在電腦上的東西

- **草稿**（你寫的意見，含已送出的）：`~/.local/state/redpen/drafts/`；有設 `XDG_STATE_HOME` 就用 `$XDG_STATE_HOME/redpen/drafts/`；`REDPEN_STATE_DIR` 可以直接指定位置。同一個檔、同樣內容再開，意見會接回來；改過的檔不接回。**超過 30 天沒有寫入的草稿，下次啟動時刪掉。**
- **工作資料夾**：只有 PDF 與 PPTX 會建，放在系統暫存目錄，全部檔轉完就刪（圈選期間不留）。
- **skill**：`skill install` 寫入 `~/.claude/skills/redpen/SKILL.md`（有 `CLAUDE_CONFIG_DIR` 就用它）和 `~/.agents/skills/redpen/SKILL.md`。裡面寫的是安裝當下 `redpen.mjs` 的絕對路徑，搬動 repo 後要再跑一次 `skill install`。

## 注意

- **同資料夾的檔會被網頁載入。** 網頁用到的圖片、CSS、字型要放在旁邊，它們也會出現在截圖裡。不要把不想給 AI 看的檔放在要開的網頁旁邊。
- **網頁不能連外。** 外部的圖片或資源會被擋下，畫面上會出現「有對外資源被擋下，畫面可能缺東西」。
- **網頁的拍攝範圍。** 整頁會拍，但寬固定 1280 像素，超出的右邊拍不到（會記下 `clipped_width` 警告）；頁內自己有捲軸的區塊只拍到看得見的部分。要點開才出現的選單、滑鼠移過才出現的東西拍不到；要的話先在檔裡把它展開。靠計時器跑的動畫不保證拍到哪一格。
- **很長的網頁很吃記憶體。** macOS 實測 360 段的網頁時，瀏覽器分頁約用 860 MB。
- **草稿超過 30 天沒存檔。** 如果視窗一直開著超過 30 天沒存檔，那些已存的意見可能已經被清掉，之後也可能存不了、送不出。重開一次同樣的檔就好。
- **PDF：** 最多 100 頁；沒有文字層的頁只有圖，點不到個別文字；字型缺的時候，文字框可能比字高出一截。
- **PPTX：** 先由 LibreOffice 轉成 PDF 再拍，版面是 LibreOffice 排的，和 PowerPoint 或 Keynote 不一定一樣（字型、換行、特效）。外部的圖片與影音不會載入（有內嵌預覽圖的照樣顯示）；有外部參照的 SVG 圖示會畫成空白，並出現 `external_blocked` 警告。結構不合的檔會直接拒絕，這時請在 PowerPoint 或 Keynote 匯出成 PDF 再開。這些限制是實測過的範圍，不代表所有檔都一樣。
- **超大的圖：** 寬或高超過 65535 像素會失敗。全部檔合計超過 100 塊也會失敗。
- **文字檔只收 UTF-8**（有 BOM 也可以）。
- **沒驗過：** macOS 上很長的頁拖框順不順、記憶體實際多少（除了上面那個數字）；PDF、PPTX 在 Mac 上的轉檔（PPTX 的真實轉檔測試在 Linux 的 CI 上，還沒跑過）；各 AI 工具實際執行 skill 與它們的指令權限能不能開埠、啟動 Chrome。
- 背景執行時，有些 AI 工具不會自動通知；送出後要跟它說一聲。
