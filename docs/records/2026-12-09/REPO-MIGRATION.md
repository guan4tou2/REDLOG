# 2026-12-09 repository 搬遷：新舊 issue 編號對照

這一份記 `guan4tou2/REDLOG` 在 2026-12-09 換成一個新的 repository 的經過，以及搬遷之後舊編號要怎麼讀。

## 1. 發生了什麼

擁有者在 2026-12-09 要求：開一個新的 repository，貢獻者只留 `guan4tou2` 這個帳號，把開啟中的 issue 搬過去，再刪除舊的。

| 項目 | 舊 repository | 新 repository |
|---|---|---|
| 名稱 | 先改名成 `guan4tou2/REDLOG-old`，驗證後刪除 | `guan4tou2/REDLOG`（沿用名稱，公開） |
| `main` 的歷史 | 3,424 個 commit | 一個 commit：內容是舊 `main@3f67ad8d` 的檔案，加上這一份紀錄與兩段說明 |
| 貢獻者 | `guan4tou2`、`claude`（25 個 commit 的作者；另有約 2,200 個 commit 帶 `Co-Authored-By`）、`dependabot[bot]`（8 個） | `guan4tou2` |
| issue | 173 張（41 張開啟） | 開啟中的 41 張，用 GitHub 的轉移功能搬過來，留言與標籤一起 |
| PR | 892 個 | 沒有。GitHub 不能轉移 PR |
| 發行版 | 162 版 | 只有 v0.19.0，11 個檔案照原樣重新上傳，逐一對過 `SHA256SUMS.txt` |
| tag | 192 個 | 只有 `v0.19.0`。它指向另一個獨立的 commit（內容是 v0.19.0 當時的原始碼），不在 `main` 的歷史上 |

## 2. 舊編號怎麼讀

**這個 repository 的檔案裡，2026-12-09 以前寫下的 `#數字` 都是舊 repository 的編號。** 規格、`docs/records/`、`CLAUDE.md`、測試的註解都沒有改寫。

- 舊編號在下表左欄：它是一張搬過來的 issue，現在的編號在右欄。
- 舊編號不在下表：它是舊 repository 裡已關閉的 issue 或 PR，沒有搬過來。在這個 repository 點同一個編號會到另一張不相干的 issue 或 PR。
- 2026-12-09 以前寫下的 commit SHA（例如 `c83a103a`、`86ae30a1`）在這個 repository 查不到。
- 搬過來的 41 張 issue，本文與留言裡的引用已經改寫：搬過來的寫成新編號，沒搬過來的寫成 `舊#數字`。指向舊 commit 的 GitHub 連結沒有改，點了會是 404。

之後新寫的文件直接用新編號。引用舊編號時寫成「舊 #874」。

| 舊編號 | 新編號 | 標題 |
|---|---|---|
| 舊 #226 | #1 | release readiness: 對齊安裝包、能力宣稱與 Kali／Windows／macOS 真機驗收 |
| 舊 #288 | #2 | capture(zsh): 對齊 tlogger 的低摩擦體驗，驗收自動輸出 relay 的終端透明性 |
| 舊 #289 | #3 | capture(http): 一次設定代理路由與信任，後續自動連接並驗證實際 HTTP/HTTPS 覆蓋 |
| 舊 #291 | #4 | capture(reliability): 統一來源缺口、容量與重送契約，讓停止/漏記可追溯 |
| 舊 #292 | #5 | capture(evidence): 低摩擦關聯輸出檔與 GUI 截圖，保留歸因確定性 |
| 舊 #293 | #6 | capture(coverage): 定義流量擷取能力矩陣，區分代理內容、DNS 與連線觀測 |
| 舊 #294 | #7 | capture(pcap): 評估明確啟用的有界封包附件來源，不納入預設擷取 |
| 舊 #296 | #8 | test(capture): 紅隊框架、指令形態與全流程擷取驗收矩陣 |
| 舊 #298 | #9 | uiux: 收口讀取失敗、窄視窗設定與欄位操作語意（最新 main 實測盤點） |
| 舊 #434 | #10 | [P1] uiux: 統一 Bash／Zsh／PowerShell 的接入、驗證與修復操作 |
| 舊 #436 | #11 | [P2] uiux: 收斂匯出交付操作並保留可找回的完成結果 |
| 舊 #457 | #12 | 驗收追蹤：UIUX v3.2 跨平台與使用者量測門檻 |
| 舊 #488 | #13 | plan: 擷取可信度 → 覆蓋 → 低摩擦流程的執行順序與驗收方式（v0.18.6 之後） |
| 舊 #489 | #14 | capture(ai): 原始 transcript sidecar 的隱私邊界與 AI 擷取驗收（A01–A05） |
| 舊 #497 | #15 | capture(ai): AI tool call 與 shell 指令的關聯、去重與來源標示 |
| 舊 #498 | #16 | ui(ai): 時間軸以 AI session 為閱讀單位，並提供 AI 閱讀區 |
| 舊 #499 | #17 | plugin: Universal Tool Profile Contract — 每個工具一份 profile，擷取 adapter 選配 |
| 舊 #568 | #18 | spec(uiux): 插件探索與管理統一入口、官方整合安裝與來源定位 |
| 舊 #587 | #19 | perf: 大型專案開啟約 30 秒、時間軸捲動掉幀、匯出 90+ 秒且阻塞主執行緒 |
| 舊 #590 | #20 | ui(uiux): 設定頁單欄已完成，剩打包版 smoke 驗收（Spec 070 T020） |
| 舊 #592 | #21 | ui(uiux): 設計 token 守門有洞,專案選擇頁用另一套顏色;213 個原生 button 與共用 Button 並存 |
| 舊 #593 | #22 | test(uiux): 六條跨頁使用流程需端到端與真機驗收(首次使用、HTTP、AI、事後查找、異常修復、證據交付) |
| 舊 #695 | #23 | Heavy local requests still block the main process (loot scan 5 MB, HAR export at 70k, bundle export, Activity live stall) |
| 舊 #855 | #24 | capture(hook): 混用重導的指令，畫面上的輸出遺失（T7） |
| 舊 #856 | #25 | perf(hook): 每個指令多 173–229 ms，app 沒開時仍有 195 ms（T8） |
| 舊 #859 | #26 | capture(powershell): redlog status 與依原因提示尚未對齊 Bash／Zsh |
| 舊 #861 | #27 | acl(windows): 側錄目錄改用繼承權限後的後續項目（#843 審查） |
| 舊 #863 | #28 | test(acceptance): 習慣矩陣未能測試的環境（Linux、Windows、fish、真實終端機與 Burp） |
| 舊 #864 | #29 | ci(e2e): 字型安裝步驟偶發卡住，改用快取 |
| 舊 #866 | #30 | decision(record): 機密偵測與遮罩、證據頁放什麼（D5、D11） |
| 舊 #867 | #31 | decision(defaults): 先做再說的預設、安裝 hook 前先預覽（D7、D8） |
| 舊 #868 | #32 | decision(scope): 範圍的輸入、比對與提示（D9、D39、D40） |
| 舊 #872 | #33 | decision(dx): 開發流程與 CI（D23–D31） |
| 舊 #873 | #34 | decision(terminal): 終端機與純 CLI 工作的界線（D32–D38） |
| 舊 #874 | #35 | plan: 2026-11-19 首次接觸分析的後續追蹤（沒做的工作與待決定事項） |
| 舊 #878 | #36 | capture(bash): WSL bash 5.3 只錄到第一道指令的開始，之後的指令與結束紀錄都沒有 |
| 舊 #882 | #37 | perf(hud): 錄製指示燈的 CSS 無限動畫讓閒置時持續吃 CPU／GPU |
| 舊 #884 | #38 | http(noise): 「已隱藏非工作流量」預設只隱藏 loopback，自己的瀏覽器走代理時七成是背景流量 |
| 舊 #885 | #39 | opsec(dns): Windows 上查不到 DNS 被當成「沒有 DNS」，時間軸被 DNS 變化洗版 |
| 舊 #887 | #40 | ui(uiux): 實機走查的用語、時間顯示與設定頁問題（2026-11-25） |
| 舊 #956 | #41 | test(pty): the transparency suites leave an orphaned relay process per local run |

## 3. 沒有搬過來的東西

- 已關閉的 132 張 issue 與全部 892 個 PR，包含它們的討論、審查留言與 CI 紀錄。
- v0.19.0 以外 161 版的安裝包與發行說明。
- 舊的 commit 歷史、`git blame` 與 191 個舊 tag。
- 兩個沒有開過 PR 的舊分支：`docs/app-reference-artifacts`、`docs/uiux-journey-audit-20261107`。
- 星號（2 個）與 GitHub Actions 的執行紀錄。

搬遷當天，擁有者的機器上留了一份備份（不在這個 repository 裡）：1,065 張 issue 與 PR 的本文、1,090 則留言、69 則逐行審查留言、162 版的發行說明、wiki，以及完整的舊歷史與 tag。PR 的審查結論（核可或要求修改）沒有備份。

## 4. 之後要守的一條規則

貢獻者名單只能有 `guan4tou2`。做法寫在 `CLAUDE.md` 的「Commit authorship」與 `AGENTS.md` 的「Commits」：commit 訊息不帶 `Co-Authored-By`，作者與提交者都是這個 clone 的 git 身分，舊歷史的 tag 與分支不推上來。
