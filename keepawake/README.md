# keepawake

讓 Mac 在終端機程式（herdr／tmux…）執行時不睡覺，闔蓋也不睡；網路 watchdog 掉線會自動重啟 Wi-Fi。僅限 macOS（用 `pmset`、`caffeinate`、`ioreg`）。

## 用法

```bash
keepawake setup           # 只做一次，需要 sudo：免密碼允許 pmset disablesleep／lowpowermode
keepawake aiagent [N]     # 有 herdr agent 在 working 就保持清醒；閒置 N 後恢復正常睡眠（預設 300 秒；可寫 300／300s／5m／1h）
keepawake always          # 一直保持清醒，直到 keepawake off
keepawake off             # 停止，恢復正常睡眠
keepawake                 # 顯示目前狀態
```

## 需求

- macOS、`bash`、`jq`、`herdr`（`aiagent` 模式才需要 herdr 與 jq）。
- `keepawake setup` 會安裝 `/etc/sudoers.d/keepawake`，只開放這四條指令免密碼：
  `/usr/bin/pmset -a disablesleep 1`、`/usr/bin/pmset -a disablesleep 0`、`/usr/bin/pmset -b lowpowermode 1`、`/usr/bin/pmset -b lowpowermode 0`。
  安裝前用 `visudo -cf` 檢查語法；沒做 setup 時闔蓋仍會睡，並會印警告。

## 行為

- 「保持清醒」＝不做系統睡眠與磁碟睡眠（闔蓋、閒置、AC／電池都一樣），CPU、磁碟、網路維持可用；螢幕睡眠、螢幕保護程式、鎖定照常。
- 闔蓋時（沒接外接螢幕）會立刻讓螢幕關閉。
- 電池供電時預設開低耗電模式（只動電池 profile，AC 不受影響），釋放時還原；使用者原本就開著的不會被關掉。
- 網路 watchdog：連 ping 1.1.1.1／8.8.8.8 都失敗連續 3 次就把 Wi-Fi 關再開。
- 檔案：`/tmp/keepawake.pid`、`/tmp/keepawake.state`、`/tmp/keepawake.log`；`/tmp/keepawake.lpm`（低耗電模式是 keepawake 開的才存在）。

## 注意

**保持清醒時把 Mac 闔蓋放進包包，可能過熱。**
