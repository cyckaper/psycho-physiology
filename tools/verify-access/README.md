# 端點把關的檢查

讀人的後端分成「研究人員要登入」與「手機 App 不用登入」兩類（規則見 CLAUDE.md「研究人員登入」）。
這兩支檢查沒登入真的讀不到受測者資料，也檢查手機 App 會打的請求沒有被改到。都不連外、不碰線上資料。

```bash
node tools/verify-access/run.mjs --base origin/main
node tools/verify-access/browser.mjs
```

`run.mjs` 直接在 Node 裡跑 `netlify/functions` 的端點，`@netlify/blobs` 換成記憶體版，Google 換成自己產生的金鑰：
沒登入時逐一打研究人員專用的端點（應拒絕、不帶出資料、不動到資料）、各種偽造的 Google 憑證與登入 cookie、
別的網站借用登入送出修改、排程照常封存與彙整。加 `--base <git ref>` 會把 App 用到的每個請求拿去和那個版本比對，
回應與寫入的資料要一字不差。

`browser.mjs` 用 Playwright 開真正的頁面走一遍：沒登入時各頁怎麼說、登入後恢復、編輯頁登入不會弄丟還沒存的內容、登出。
`SHOTS=資料夾` 會另存截圖，`CHROME=路徑` 可指定瀏覽器。

新增研究人員專用的端點時，把它加進 `run.mjs` 的 `RESEARCH` 清單；新增 App 用的端點，加進 `APP` 清單。
