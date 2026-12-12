# connect-opvn-as-proxy

用一個 OpenVPN 設定檔連上 VPN，但只在本機開一個 SOCKS5 proxy：只有指到這個 proxy 的程式走 VPN，系統路由不變。

## 用法

```bash
connect-opvn-as-proxy --opvn-cfg ~/path/to/my.ovpn --proxy-port 1080
```

`--proxy-port` 可省略（預設 1080）。前景執行，看到 `proxy ready` 就可以用，`Ctrl-C` 斷線並移除 container。

只讓 Chrome 走 VPN（獨立的使用者設定檔，可以和平常的 Chrome 同時開）：

```bash
open -na "Google Chrome" --args --user-data-dir="$HOME/.chrome-vpn" \
  --proxy-server=socks5://127.0.0.1:1080 \
  --force-webrtc-ip-handling-policy=disable_non_proxied_udp
```

確認出口 IP：

```bash
curl --socks5-hostname 127.0.0.1:1080 https://ifconfig.me
```

## 需求

- Docker（macOS 上用 Colima 即可；沒在跑時腳本會執行 `colima start`）。
- 每次啟動在 container 裡安裝 `openvpn`、`dante-server`，需要網路。

## 注意

- 設定檔含金鑰：以唯讀方式掛進 container，不會複製到別處。
- 憑證要內嵌在設定檔裡；引用外部檔案、或需要互動輸入帳密的設定不支援。
- Colima 預設只掛載家目錄，設定檔要放在家目錄底下。
- OpenVPN 結束時 container 一起結束；proxy 只從 VPN 介面出去，不會改走原本網路。
- proxy 只綁 `127.0.0.1`，沒有帳密。DNS 查詢用 1.1.1.1，連上後固定走 VPN（split tunnel 設定也一樣）。
