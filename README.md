# UsefulScripts

個人用小工具集：一個工具一個資料夾，各自獨立、可單獨取用。

| 工具 | 說明 |
|---|---|
| `zoom-record/` | headless Zoom 錄影：Mac 下一條指令，在遠端 Linux worker 上自動入會＋錄影＋散會自動停，mp4 取回本機 |
| `yt-transcript/` | YouTube 轉逐字稿：一條指令，有人工字幕直接用，沒有就下載音訊跑 Whisper（Mac 用 Apple GPU、Linux 用 NVIDIA GPU，可 `--remote` 丟到別台），中文自動轉繁體 |
| `chrome-stt-extension/` | Chrome 擴充功能「ローカル文字起こし」：用 Chrome 的本機語音辨識把麥克風／分頁／整機音訊轉成逐字稿（不外傳），可存成帶時間戳的 `.txt` |
| `keepawake/` | macOS：herdr agent 工作時（或一直）讓 Mac 不睡、闔蓋也不睡，網路掉線自動重啟 Wi-Fi；電池時開低耗電模式 |
| `connect-opvn-as-proxy/` | 用 OpenVPN 設定檔在 container 裡連 VPN，本機開 SOCKS5 proxy：只有指過去的程式（例如另一個 Chrome）走 VPN |
| `redpen/` | 把網頁、圖片、文字、Markdown、PDF 開在 Chrome 裡圈出問題、寫意見；送出後得到紅框截圖與 JSON，交給 AI 工具去改（僅 macOS） |

## 慣例

- 每個工具一個資料夾，裡面一定要有 `README.md`（用法＋需求＋注意事項）。
- 跑在別台機器上的東西，預設該機器是「全新狀態」也能跑（自己裝依賴）。
