# Chrome 本機語音轉文字

## 主頁（`index.html`）用法

1. 在 `chrome-stt/` 目錄下啟動本機靜態伺服器：

```bash
python -m http.server 8000
```

2. 用 Chrome（142 以上）開啟 `http://localhost:8000/index.html`。
3. 選擇**音源模式**：
   - **麥克風**：`getUserMedia({ audio: true })`
   - **系統／分頁**：`getDisplayMedia`（含 `systemAudio: 'include'`），請選「整個螢幕」並勾選「分享系統音訊」，或選包含音訊的分頁。
   - **混音**：麥克風＋系統／分頁，各以 0.5 增益混合至 `MediaStreamAudioDestinationNode`（請戴耳機避免回授）。
4. 選擇**語言**（預設 `ja-JP`，支援 `zh-TW`、`zh-CN`、`en-US`）：
   - 若語言包狀態為 `downloadable`，請先點「安裝語言包」由使用者手勢觸發下載，待顯示「已就緒」後再按「開始」。
   - 全程強制 `processLocally = true`，不回退雲端。
5. 點「開始」進行即時字幕辨識；點「停止」會先請求辨識結束並等待最後定稿（最多 3 秒），再釋放音訊與 `AudioContext`。

### 執行測試

```bash
node --test chrome-stt/tests/*.test.js
```

---

## 可行性驗證頁（`feasibility.html`，#38）

### 這是什麼

這是 UsefulScripts #38（Chrome STT 1／4）的可行性驗證頁 `feasibility.html`。在進入完整實作前，先在目標真機上確認兩件事：

1. `ja-JP` 能不能透過 `processLocally = true` 在本機離線辨識。
2. `SpeechRecognition.start(track)` 能不能接收 `getDisplayMedia` 分享的系統音訊（以及 Web Audio 混音後的音軌）。

本頁為單一靜態 HTML 檔案，所有 HTML、CSS、JavaScript 皆內嵌，不使用 CDN、不發送網路請求、不回退雲端辨識。

## 開啟方法

在 `chrome-stt/` 目錄下啟動本機靜態伺服器：

```bash
python -m http.server 8000
```

接著用 Chrome 開啟：

`http://localhost:8000/feasibility.html`

> 注意：`file://` 不保證可用（`getDisplayMedia`、Web Speech 語言包與安全環境限制），請使用 `http://localhost:8000/feasibility.html`。

## 真機驗證步驟

1. Windows 11＋Chrome 142 以上，連網並透過本機伺服器開啟 `http://localhost:8000/feasibility.html`。
2. 查詢並安裝 `ja-JP` 語言包：
   - 點「查詢 available」。
   - 若顯示 `downloadable`／`downloading`，點「安裝語言包（install）」，等待非同步完成（頁面會顯示 `true`）。
   - 安裝完成後再點一次「查詢 available」，確認顯示為 `available`（或已就緒），再進入下一步。
   - 若 `install` 回傳 `false` 或 `available` 顯示 `unavailable`，請停止測試並按「複製結果」回報 #38。
3. **斷網測試 T1（麥克風）**：
   - 關閉 Wi-Fi／拔掉網路線，並確認真的斷網（例如開新分頁連外部網站無法連線）。
   - 保持已從 `localhost` 載入的頁面（或重新整理本機 `localhost` 頁面）。
   - 點 **T1 麥克風**，允許麥克風權限後對麥克風說日文，觀察是否出現暫定／定稿文字，完成後點「停止」。
4. **測試 T2（分享畫面系統音訊）**：
   - 停用或拔掉麥克風，並全程保持不說話，以確認文字來自分享音訊而非麥克風。
   - 用任何播放器播放一段日文影片或音檔。
   - 點 **T2 分享畫面（系統音訊）**，在分享選擇器選「整個螢幕」並勾選「分享系統音訊」。
   - 若頁面提示「請選整個螢幕並勾選分享系統音訊」，代表未取得系統音訊軌，請重新點 T2 並確認有勾選系統音訊。
   - 觀察畫面上出現的文字是否與播放的日文內容一致，完成後點「停止」。
5. **測試 T3（混音：麥克風＋分享）**：
   - **請戴耳機**（避免喇叭外放被麥克風二次收音造成重複字）。
   - 點 **T3 混音（麥克風＋分享）**，依序允許麥克風並選擇「整個螢幕」＋勾選「分享系統音訊」。
   - 同時播放日文音檔並對麥克風說日文，觀察是否兩者都能出字，完成後點「停止」。
6. 按「複製結果」，將摘要貼回 #38。

## 已知限制（依設計文件）

- 每次分享都必須由使用者手動透過瀏覽器選擇器授權，不能預存授權。
- 無法保證只抓取單一桌面應用程式的音訊（首版以「整個螢幕」＋系統音訊或 Chrome 分頁為主）。
- 辨識重啟間隙不保證不漏字。
