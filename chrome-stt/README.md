# Chrome 本機語音轉文字（可行性驗證頁）

## 這是什麼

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

1. Windows 11＋Chrome 142 以上，連網開啟頁面。
2. 查詢 `ja-JP` 語言包；若顯示可下載，就按安裝。
3. **斷網**，重新整理頁面（頁面已載入的話也可以不重新整理），跑 **T1**，對麥克風說日文。
4. 跑 **T2**：停用或拔掉麥克風，用任何播放器播放一段日文影片或音檔，選「整個螢幕」並勾選系統音訊，看有沒有出字。
5. 跑 **T3**（麥克風＋分享畫面系統音訊混音）。
6. 按「複製結果」，貼回 #38。

## 已知限制（依設計文件）

- 每次分享都必須由使用者手動透過瀏覽器選擇器授權，不能預存授權。
- 無法保證只抓取單一桌面應用程式的音訊（首版以「整個螢幕」＋系統音訊或 Chrome 分頁為主）。
- 辨識重啟間隙不保證不漏字。
