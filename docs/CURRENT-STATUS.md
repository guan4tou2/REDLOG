# 目前狀態

> **狀態**：current
>
> **範圍**：已合併的功能、發布版本與驗收證據。接續順序見[工作計畫](WORK-PLAN.md)。
>
> **最後核對**：2026-12-31，`main@1a74ea7c`。這次核對了 GitHub 的發行頁、開放 issue、規格統計、`main` 的 CI，以及 #345–#487 之間合併的 PR。表的內容取自各 PR 標題與說明，沒有在 app 裡重做。rc.3 以前的幾張表沒有重新核對。
>
> **編號**：這個 repository 在 2026-12-09 換新（[搬遷紀錄](records/2026-12-09/REPO-MIGRATION.md)）。寫成「舊 #N」的是舊 repository 的 PR 或 issue，在這裡查不到。有連結的編號都是新的。

RedLog 用同一套交付判斷決定哪些紀錄可以匯出。交付遮蔽已接到匯出規劃與 API 讀取：`src/core/export-planning.ts` 與 `src/core/api-server.ts` 經 [`delivery/file-mask.ts`](../src/core/delivery/file-mask.ts) 呼叫遮蔽引擎。這次只核對了呼叫端存在，沒有重跑匯出驗收；驗收結果與限制在 [077 驗收](../specs/077-personal-content-and-delivery/verification.md)。

## 版本與驗證

| 基準 | 核對結果 |
|---|---|
| 發布版 | `v0.19.0`，GitHub 標為最新版。tag 指向 `6724d079`，是搬遷時另立的獨立 commit，不在 `main` 的歷史上。[發布說明](RELEASE-v0.19.0.md) |
| 候選版 | `v0.20.0-rc.4`，2026-12-28（臺北時間）發行，標為 pre-release。tag 指向 `main@1b5f6595`。安裝包沒有簽章也沒有公證。**沒有任何平台的實機驗收紀錄**：[rc.4 清單](records/2026-12-26/RC4-SMOKE.md)每一項都還沒有結果。步驟在 [Release smoke](RELEASE-SMOKE-TEST.md)。[發布說明](RELEASE-v0.20.0-rc.4.md) · [準備紀錄](records/2026-12-27/RC4-PREPARE.md) · [#1](https://github.com/guan4tou2/REDLOG/issues/1) |
| 之前的候選版 | `v0.20.0-rc.3`（2026-12-11，`main@69ed4e59`）與 rc.2 只差更新檢查，沒有安裝紀錄。[rc.3 說明](RELEASE-v0.20.0-rc.3.md) · [裁定 99](records/2026-12-11/DECISIONS.md)。`v0.20.0-rc.2`（2026-12-11，`main@ea7c0646`）與 `v0.20.0-rc.1`（2026-12-10，`main@bcbb929f`），發行頁都還在。rc.1 沒有人安裝過。**rc.2 在 2026-12-11 裝到一台 Windows 11 上實測過**，結果開成 [#94](https://github.com/guan4tou2/REDLOG/issues/94)–[#102](https://github.com/guan4tou2/REDLOG/issues/102) 九張 issue，其中 #94（內建終端機的 PowerShell 與 WSL 分頁，每道指令的輸出都是 0 B）標為 P1；見[實測紀錄](records/2026-12-11/WINDOWS-ACCEPTANCE-rc2.md)。修正在 12 月 22 日才合併，rc.4 是第一個帶著它的候選版。那份紀錄寫明這些發現對 rc.3 同樣成立，因為 rc.3 只改了更新檢查。rc.1 與 rc.2 都不會自己檢查更新，也不會被提示下一個候選版。[rc.2 說明](RELEASE-v0.20.0-rc.2.md) · [rc.1 說明](RELEASE-v0.20.0-rc.1.md) |
| 開發主線 | `1a74ea7c`，2026-12-31 合併 [#487](https://github.com/guan4tou2/REDLOG/pull/487)。這個 commit 的 CI 在核對時還在跑。rc.4 之後的 10 個合併 commit 中，前 9 個的 push CI 有 8 個通過；`aede907b` 沒有通過，失敗的是 `test/renderer-smoke.test.tsx`「an issue that names a Settings page opens it」，[#484](https://github.com/guan4tou2/REDLOG/pull/484) 修正了原因。 |
| 規格 | 共 81 份。44 份 Verified、7 份 Implemented、28 份 Draft、2 份 Withdrawn。統計採各份 `spec.md` 宣告的正式狀態。Verified 的適用平台與版本見個別驗收紀錄。[規格索引](../specs/README.md) |

12 月 31 日有 41 張開放 issue，沒有開放的 PR。12 月 26 日核對之後關閉的有 #37、#133、#177、#275、#328、#360、#369、#387；同一天新開而仍開著的是 #350、#351、#370。12 月 26 日有 44 張開放 issue。12 月 25 日關閉了 [#4](https://github.com/guan4tou2/REDLOG/issues/4)（[#298](https://github.com/guan4tou2/REDLOG/pull/298)）；12 月 25–26 日新開的是 #293、#294、#297、#302、#306、#315、#328、#350。12 月 25 日有 37 張開放 issue。12 月 22–24 日關閉了 #94–#96、#98–#100、#108、#109、#128–#132、#134–#138、#153、#154、#175、#196；12 月 24–25 日新開的是 #176、#177、#179、#265、#275。12 月 23 日有 41 張開放 issue。12 月 11 日發 rc.2 之前核對時，GitHub 有 26 張開放 issue（12 月 10 日是 32 張）；同一天 Windows 實測開了九張（#94–#102），發 rc.3 之後是 35 張。這之間關閉的六張是 #20、#32（12 月 10 日）與 #26、#30、#31、#34（12 月 11 日，臺北時間）；後四張的裁定在 [12 月 10 日](records/2026-12-10/DECISIONS.md)與 [12 月 11 日的決定紀錄](records/2026-12-11/DECISIONS.md)。12 月 9 日逐張盤點了當時的 53 張，搬遷時搬過來的是其中還開著的 41 張；之後的裁定與關閉記在 [12 月 9–10 日的決定紀錄](records/2026-12-10/DECISIONS.md)。[開放 issue](https://github.com/guan4tou2/REDLOG/issues?q=is%3Aissue%20is%3Aopen) · [盤點](records/2026-12-09/ISSUE-PLAN.md)

## rc.4 之後合併的工作

這些**不在**任何候選版裡。下一個候選版 `v0.20.0-rc.5` 會帶著它們：版本號、[發布說明](RELEASE-v0.20.0-rc.5.md)與[驗收清單](records/2026-12-31/RC5-SMOKE.md)在 2026-12-31 準備好（[準備紀錄](records/2026-12-31/RC5-PREPARE.md)）。測試使用合成資料；沒有一項在安裝版上操作過。

| 工作 | 操作者會看到什麼 | 來源 |
|---|---|---|
| 主畫面 | 底部狀態列移除；事件數與時區移到錄製狀態彈出框。專案一律從 Feed 開啟。⌘1、⌘2、⌘3 依序開 Feed、Targets、Timeline；⌘4–⌘7 與 ⌘9 不再有作用。設定用 ⌘,，終端機用 ⌃`。Feed 只有一頁、沒有選取或篩選時，新紀錄直接出現。 | [#483](https://github.com/guan4tou2/REDLOG/pull/483) |
| 首次使用 | 空專案先顯示兩個動作：開終端機、啟動擷取瀏覽器。其他接入方式各縮成一行。「已記錄指令」與「已記錄輸出」分開顯示，瀏覽器流量與已驗證的 HTTPS 也分開。剛開啟專案就打開的設定頁不再自己關掉。 | [#484](https://github.com/guan4tou2/REDLOG/pull/484) |
| Feed | 只有一份清單。「所有事件」與「指令輸入與輸出」收進「檢視」選單。釘選控制項在有釘選後才出現。搜尋範圍的說明只在查無結果時出現。 | [#485](https://github.com/guan4tou2/REDLOG/pull/485) |
| 匯出 | 對話框先顯示範圍、格式、筆數、警告與「匯出」，其餘收進「細節」。待確認、範圍外、無法遮蔽、檔案遺失與擷取缺口的警告一律顯示。涵蓋多個目標的附件另列筆數。 | [#486](https://github.com/guan4tou2/REDLOG/pull/486) |
| 重新匯出證據包 | 文字 body 用目前的遮蔽規則再遮一次。含遮蔽列的證據包可以重新匯出，格式是 v6，帶著來源的匯出，兩個驗證器用來源的金鑰檢查；舊的驗證器遇到 v6 會停在版本檢查。其他匯出仍是 v5。截圖與終端機錄影仍照原樣複製。 | [#478](https://github.com/guan4tou2/REDLOG/pull/478)、[#482](https://github.com/guan4tou2/REDLOG/pull/482) |
| 證據包檢視 | 橫幅另列匯出者扣下的 logged 列數。 | [#477](https://github.com/guan4tou2/REDLOG/pull/477) |
| 大型專案效能 | 本文索引改由 query worker 寫入，不再由主程序寫。 | [#410](https://github.com/guan4tou2/REDLOG/pull/410) |
| 舊設定 | 移除三項遷移：時間軸自己的時區、專案檔的 `overlay:`、舊的 HUD 與戰利品設定連結。v0.19.0 已轉換前兩項。舊專案的擷取來源設定仍會轉換。 | [#487](https://github.com/guan4tou2/REDLOG/pull/487) |

## rc.4 帶的工作（rc.3 之後）

這些從 `v0.20.0-rc.4` 起在候選版裡。使用者可見的變更整理在此，相依套件、測試與文件的 PR 略過；完整清單見 [CHANGELOG](../CHANGELOG.md) 的 Unreleased。UI v2 之前的列以當時的畫面描述，位置可能已改。各項在哪個平台實機跑過，以該 PR 的說明為準。安裝版要補跑的項目在 [#111](https://github.com/guan4tou2/REDLOG/issues/111) 與 [#163](https://github.com/guan4tou2/REDLOG/issues/163)。

| 工作 | 操作者會看到什麼 | 來源 |
|---|---|---|
| Windows 終端機 | PowerShell 與 WSL 分頁的指令輸出改依事件發生時間對應錄影，修正輸出 0 B。RedLog 不在時，PowerShell 不再每道指令等兩次逾時。WSL 只提供一個入口。 | [#105](https://github.com/guan4tou2/REDLOG/pull/105)、[#143](https://github.com/guan4tou2/REDLOG/pull/143)、[#150](https://github.com/guan4tou2/REDLOG/pull/150) |
| 擷取瀏覽器 | 改用偵錯管線，不再開 9222 連接埠。以管線的第一個回應判斷是否啟動成功。 | [#106](https://github.com/guan4tou2/REDLOG/pull/106)、[#151](https://github.com/guan4tou2/REDLOG/pull/151)，裁定 100 |
| 指令分類與結束 | `rlwrap`、`sshpass`、`timeout`、`nohup`、`graftcp` 等包裝指令會讀到裡面的指令。外部 bash／zsh 輸入 `exit` 會記下結束狀態。 | [#141](https://github.com/guan4tou2/REDLOG/pull/141)、[#157](https://github.com/guan4tou2/REDLOG/pull/157)、[#160](https://github.com/guan4tou2/REDLOG/pull/160) |
| 網路 | 內部 IP、網路名稱與監看的 MAC 取自預設路由的網卡，並分辨換路由與換 MAC。 | [#139](https://github.com/guan4tou2/REDLOG/pull/139)、[#140](https://github.com/guan4tou2/REDLOG/pull/140) |
| 設定 | 收斂為十頁，AI 整合在該工具自己的列上安裝與移除。每種選用來源各一個開關，舊專案的設定讀一次後轉換；舊版 RedLog 開啟轉換後的專案，四個來源會顯示為關閉。 | [#152](https://github.com/guan4tou2/REDLOG/pull/152)、[#156](https://github.com/guan4tou2/REDLOG/pull/156) |
| 證據與匯出 | 總覽成為證據頁的分頁。時間軸事件、HTTP 往返與截圖可複製成 Markdown。匯出先列證據包與 HAR，其餘收進「其他格式」。HAR 記下每條串流如何結束。 | [#142](https://github.com/guan4tou2/REDLOG/pull/142)、[#144](https://github.com/guan4tou2/REDLOG/pull/144)、[#147](https://github.com/guan4tou2/REDLOG/pull/147)、[#149](https://github.com/guan4tou2/REDLOG/pull/149) |
| 儀表板 | 只說有沒有在錄；鏈與錨定狀態在證據頁，出問題才在儀表板提示。 | [#168](https://github.com/guan4tou2/REDLOG/pull/168) |
| 專案選擇與桌面操作 | 清單復原、改名後的焦點、窄窗狀態列與設定返回。 | [#107](https://github.com/guan4tou2/REDLOG/pull/107)、[#113](https://github.com/guan4tou2/REDLOG/pull/113)、[#114](https://github.com/guan4tou2/REDLOG/pull/114)、[#116](https://github.com/guan4tou2/REDLOG/pull/116)、[#117](https://github.com/guan4tou2/REDLOG/pull/117)、[#122](https://github.com/guan4tou2/REDLOG/pull/122) |
| 大型專案效能 | 19.8 萬筆的專案在 #19 的 Windows 筆電上：時間軸首批列由 11 秒降到 1.2 秒，證據包預覽由 63 秒降到 17 秒，寫入由 128 秒降到 31 秒（後兩項各量一次）。捲動沒有變順。視窗隱藏時停止顯示用計時器。 | [#161](https://github.com/guan4tou2/REDLOG/pull/161)、[#162](https://github.com/guan4tou2/REDLOG/pull/162) |
| 匯入 Burp／Caido 範圍 | 建立專案卡片與目標頁先預覽，按「加入」才寫入，並合併進現有範圍。只匯入與 RedLog 項目完全對應的規則；受 protocol、port、path 限制的規則、非單一主機的 regex、Burp 簡易模式的 URL 前綴都不匯入，逐條列出原因。**行為改變**：`scope.scopeFile` 指向 Burp 檔案時，也只採用完全對應的規則，生效範圍可能比以前小；設定 ▸ 範圍會逐條列出沒有生效的規則。Caido 只依文件寫成，沒有實機驗證（[#265](https://github.com/guan4tou2/REDLOG/issues/265)）。 | [#262](https://github.com/guan4tou2/REDLOG/pull/262) |
| 首次使用（[#175](https://github.com/guan4tou2/REDLOG/issues/175)） | 首次畫面先列擷取瀏覽器與 AI 代理，另有離線的進入方式。終端機檢查在已開的分頁裡載入 hook。可從 Burp／Caido 範圍檔或上一個專案建立專案。第一次截圖前先說明需要螢幕錄製權限。設定頁列出 RedLog 在這台電腦改過的東西，可逐項還原。 | [#166](https://github.com/guan4tou2/REDLOG/pull/166)、[#181](https://github.com/guan4tou2/REDLOG/pull/181)、[#185](https://github.com/guan4tou2/REDLOG/pull/185)、[#186](https://github.com/guan4tou2/REDLOG/pull/186)、[#193](https://github.com/guan4tou2/REDLOG/pull/193) |
| 專案資料保護（規格 073） | 已關閉的專案可封存，封存的專案以唯讀開啟。可備份已關閉的專案，還原到新資料夾，不覆蓋既有專案。每次開啟先在背景 worker 檢查資料庫；問題只在索引時原地 REINDEX，其他損壞拒絕開啟並可復原到複本。在另一台電腦還原時加入新的簽章金鑰，鏈上記一列金鑰變更。 | [#255](https://github.com/guan4tou2/REDLOG/pull/255)、[#258](https://github.com/guan4tou2/REDLOG/pull/258)、[#260](https://github.com/guan4tou2/REDLOG/pull/260)、[#261](https://github.com/guan4tou2/REDLOG/pull/261)、[#267](https://github.com/guan4tou2/REDLOG/pull/267) |
| 交付（規格 077） | 證據包預設寫 v5，App 內與 Python 驗證器都讀 v5；遮蔽列有替代雜湊與驗證器核對。舊的清洗（`sanitize`）路由、CLI 指令與寫表已移除，舊的手動替代值在開啟專案時遷入 `delivery_replacements`。範圍每次改變都在鏈上記一個版本；交付依每筆事件當時的範圍判斷，manifest 寫出採用的版本。 | [#212](https://github.com/guan4tou2/REDLOG/pull/212)、[#216](https://github.com/guan4tou2/REDLOG/pull/216)、[#218](https://github.com/guan4tou2/REDLOG/pull/218)、[#224](https://github.com/guan4tou2/REDLOG/pull/224)、[#240](https://github.com/guan4tou2/REDLOG/pull/240)、[#241](https://github.com/guan4tou2/REDLOG/pull/241)、[#244](https://github.com/guan4tou2/REDLOG/pull/244)、[#246](https://github.com/guan4tou2/REDLOG/pull/246)、[#248](https://github.com/guan4tou2/REDLOG/pull/248)、[#251](https://github.com/guan4tou2/REDLOG/pull/251) |
| 滲透工具整合（[#176](https://github.com/guan4tou2/REDLOG/issues/176)） | Burp Suite 或 Caido 放在 RedLog 前面時，可用一個驗證請求檢查串接。記下 shell 所在的 tmux pane。容器內的 shell 經共享目錄寫 spool。偵測 AD 與 SSH 憑證素材。Nmap、ffuf、nuclei 輸出檔在 Inspector 讀成事實列。時間軸從指令列畫出通道區間；HUD 的中繼節點也改從指令列讀，不再寫 `pivot` 列。 | [#232](https://github.com/guan4tou2/REDLOG/pull/232)、[#234](https://github.com/guan4tou2/REDLOG/pull/234)、[#238](https://github.com/guan4tou2/REDLOG/pull/238)、[#239](https://github.com/guan4tou2/REDLOG/pull/239)、[#243](https://github.com/guan4tou2/REDLOG/pull/243)、[#247](https://github.com/guan4tou2/REDLOG/pull/247)、[#249](https://github.com/guan4tou2/REDLOG/pull/249)、[#250](https://github.com/guan4tou2/REDLOG/pull/250)、[#252](https://github.com/guan4tou2/REDLOG/pull/252)、[#253](https://github.com/guan4tou2/REDLOG/pull/253)、[#264](https://github.com/guan4tou2/REDLOG/pull/264) |
| AI 逐字稿（[#15](https://github.com/guan4tou2/REDLOG/issues/15)） | AI 閱讀分回合與 session，可切換檢視；標出誰說了什麼並讀工具輸入；subagent 掛在啟動它的工具呼叫下。Claude Code 的 cause bridge（預設關閉，Windows 不支援）把一次 Bash 工具呼叫跑出的指令連回那次呼叫。 | [#214](https://github.com/guan4tou2/REDLOG/pull/214)、[#233](https://github.com/guan4tou2/REDLOG/pull/233)、[#235](https://github.com/guan4tou2/REDLOG/pull/235)、[#236](https://github.com/guan4tou2/REDLOG/pull/236)、[#272](https://github.com/guan4tou2/REDLOG/pull/272) |
| 本機 API 與憑證（規格 071） | 每條 REST 路由由同一處依 capability 檢查。外部來源各有一份整台電腦共用的憑證，receiver 只存雜湊。舊的專案 token 降為 legacy。 | [#254](https://github.com/guan4tou2/REDLOG/pull/254)、[#256](https://github.com/guan4tou2/REDLOG/pull/256)、[#259](https://github.com/guan4tou2/REDLOG/pull/259) |
| 介面 | 標題列只留專案、匯出與擷取瀏覽器；狀態色改為 token。剪貼簿的圖片可貼成上鏈截圖。內容閱讀器有 grep、行號與 ANSI 切換。HTTP 請求可複製成 raw HTTP。設定可看儲存空間明細並清理大型 sidecar。部分確認框改為可復原。命令面板、`?` 快捷鍵清單、複製回饋、拖放提示與驗證／匯出進度數字。 | [#164](https://github.com/guan4tou2/REDLOG/pull/164)、[#165](https://github.com/guan4tou2/REDLOG/pull/165)、[#169](https://github.com/guan4tou2/REDLOG/pull/169)、[#170](https://github.com/guan4tou2/REDLOG/pull/170)、[#171](https://github.com/guan4tou2/REDLOG/pull/171)、[#172](https://github.com/guan4tou2/REDLOG/pull/172)、[#173](https://github.com/guan4tou2/REDLOG/pull/173)、[#174](https://github.com/guan4tou2/REDLOG/pull/174)、[#182](https://github.com/guan4tou2/REDLOG/pull/182)、[#184](https://github.com/guan4tou2/REDLOG/pull/184)、[#187](https://github.com/guan4tou2/REDLOG/pull/187)、[#188](https://github.com/guan4tou2/REDLOG/pull/188)、[#189](https://github.com/guan4tou2/REDLOG/pull/189)、[#190](https://github.com/guan4tou2/REDLOG/pull/190)、[#191](https://github.com/guan4tou2/REDLOG/pull/191)、[#192](https://github.com/guan4tou2/REDLOG/pull/192) |
| 效能與平台 | 事件湧入時篩選不再卡住主程序。時間軸捲動不再每幀走過所有列，載入較舊的列時只併入新的部分。HUD 的閃爍改用同一個時鐘與不透明度。bash 的不錄狀態也有時間上限。WSL 首次使用顯示 NAT 網路提醒。PowerShell 自己的逾時視為等待，不視為丟失。擷取瀏覽器關閉自動填入的伺服器查詢。 | [#208](https://github.com/guan4tou2/REDLOG/pull/208)、[#209](https://github.com/guan4tou2/REDLOG/pull/209)、[#211](https://github.com/guan4tou2/REDLOG/pull/211)、[#220](https://github.com/guan4tou2/REDLOG/pull/220)、[#223](https://github.com/guan4tou2/REDLOG/pull/223)、[#226](https://github.com/guan4tou2/REDLOG/pull/226)、[#229](https://github.com/guan4tou2/REDLOG/pull/229)、[#230](https://github.com/guan4tou2/REDLOG/pull/230)、[#231](https://github.com/guan4tou2/REDLOG/pull/231)、[#274](https://github.com/guan4tou2/REDLOG/pull/274) |
| shell hook 熱路徑（[#25](https://github.com/guan4tou2/REDLOG/issues/25)） | 送出事件不再在提示字元起程序或連網，提示字元只寫檔：zsh／bash 的事件寫進每個 shell 自己的 outbox，由同一個 shell 的 sender 送出；PowerShell 改由 sender runspace 送出，shell 結束時等正在送的那一筆。bash 讀自己的歷史不再每道指令 fork。量測工具一併合併。#25 仍開著。 | [#283](https://github.com/guan4tou2/REDLOG/pull/283)、[#295](https://github.com/guan4tou2/REDLOG/pull/295)、[#300](https://github.com/guan4tou2/REDLOG/pull/300)、[#301](https://github.com/guan4tou2/REDLOG/pull/301)、[#333](https://github.com/guan4tou2/REDLOG/pull/333) |
| 擷取缺口（[#4](https://github.com/guan4tou2/REDLOG/issues/4)） | 來源缺口的契約寫在 [擷取來源生命週期](domain/SPEC-capture-source-lifecycle.md)。檔案監看停止時記一列 `system:capture_source_down`，恢復或關閉時記 `system:capture_source_up`。其他來源改寫成這個契約的工作追蹤在 [#297](https://github.com/guan4tou2/REDLOG/issues/297)。 | [#298](https://github.com/guan4tou2/REDLOG/pull/298) |
| shell 與 WSL | bash 在 hook 載入後再改 `PROMPT_COMMAND`，仍照常錄製（[#36](https://github.com/guan4tou2/REDLOG/issues/36)）。連不到 app 的 RedLog WSL 分頁說明輸出仍會保留（[#101](https://github.com/guan4tou2/REDLOG/issues/101)）。 | [#308](https://github.com/guan4tou2/REDLOG/pull/308)、[#309](https://github.com/guan4tou2/REDLOG/pull/309) |
| AI 逐字稿與匯出（[#14](https://github.com/guan4tou2/REDLOG/issues/14)、[#15](https://github.com/guan4tou2/REDLOG/issues/15)） | 每一列執行標出 Operator、Verified 或 Reported only。AI session 以分頁切換，保留各自的位置，可依目標與 Verified 篩選。整個專案的 v5 證據包可帶操作者選定的原始逐字稿：先看遮蔽後的預覽，再核准那份內容（規格 080）。單一 AI session 可依畫面上的讀法匯出成 Markdown。tailer 不再從頭重讀逐字稿與 sidecar；讀不到開頭時不當成換檔，之後重試。 | [#278](https://github.com/guan4tou2/REDLOG/pull/278)、[#299](https://github.com/guan4tou2/REDLOG/pull/299)、[#271](https://github.com/guan4tou2/REDLOG/pull/271)、[#296](https://github.com/guan4tou2/REDLOG/pull/296)、[#317](https://github.com/guan4tou2/REDLOG/pull/317)、[#290](https://github.com/guan4tou2/REDLOG/pull/290)、[#318](https://github.com/guan4tou2/REDLOG/pull/318) |
| 截圖 | 選配的定期截圖，預設關閉。間隔可選 30 秒、1 分鐘或 5 分鐘，畫面沒變的不存。暫停錄製時不截。定期截圖不進匯出，除非手動挑選。 | [#319](https://github.com/guan4tou2/REDLOG/pull/319) |
| 首次使用與設定（[#177](https://github.com/guan4tou2/REDLOG/issues/177) 的被動偵測） | 首次畫面與設定 ▸ 指令與終端機列出這台電腦已有的 shell、tmux、8080 連接埠（Burp Suite 或 Caido）與 AI 工具目錄，只讀不改，接上既有的一鍵接入。設定 ▸ 其他擷取來源先分三層：核心、情境、進階，各列出來源與它填的時間軸分道。HTTP 擷取可設定保留的 body 上限與略過二進位 body 的門檻；略過的 body 留下大小與雜湊。 | [#324](https://github.com/guan4tou2/REDLOG/pull/324)、[#325](https://github.com/guan4tou2/REDLOG/pull/325)、[#330](https://github.com/guan4tou2/REDLOG/pull/330)、[#327](https://github.com/guan4tou2/REDLOG/pull/327) |
| 證據籃與查詢 | 證據釘選的儲存層：釘選存在本機的 `event_pins` 表，不上鏈，匯出可只取釘選的事件。介面見下方「UI v2 的 Feed」。`redlog-cli` 新增唯讀的 `query`、`target`、`http`、`loot` 子指令。 | [#322](https://github.com/guan4tou2/REDLOG/pull/322)、[#310](https://github.com/guan4tou2/REDLOG/pull/310) |
| 效能（[#19](https://github.com/guan4tou2/REDLOG/issues/19)） | Activity 的讀取改由 query worker 回答。即時事件以 250 ms 為一批送到畫面。 | [#312](https://github.com/guan4tou2/REDLOG/pull/312)、[#313](https://github.com/guan4tou2/REDLOG/pull/313) |
| 本機 API | loopback API 拒絕來自網頁的請求：Host 必須是 loopback 名稱，帶 `Origin` 的請求一律 403。 | [#284](https://github.com/guan4tou2/REDLOG/pull/284) |
| UI v2 外殼（C3.4，四個 PR 的第一個） | 不再有側欄。主列放專案選單、紀錄（Feed）、目標（Targets）、時間軸（Timeline）三個主視圖、omnibar、對外 IP 狀態與錄製狀態；IP 狀態一直看得到。暫停錄製移到狀態彈出框。右側 Inspector 共用，預設隱藏。終端機改成抽屜。其餘三個 PR 見下方各列。[規格](records/2026-12-25/UI-V2-REDESIGN-SPEC.md) | [#320](https://github.com/guan4tou2/REDLOG/pull/320) |
| 內建終端機的錄影範圍與回放（[#328](https://github.com/guan4tou2/REDLOG/issues/328)） | 只有內建終端機自己在程序內寫的 session 列會重設 pane 的錄影區間；沒有區間的回放時間窗從上一道指令結束後開始。匯出不帶的錄影，只依程序內的 session 列對應 cast 檔。`POST /api/terminal/replay` 回的片段裡若有不交付的指令，整段拒絕。 | [#334](https://github.com/guan4tou2/REDLOG/pull/334)、[#340](https://github.com/guan4tou2/REDLOG/pull/340)、[#341](https://github.com/guan4tou2/REDLOG/pull/341) |
| shell hook 後續（[#25](https://github.com/guan4tou2/REDLOG/issues/25)） | bash 只在指令分類檔可能變過時才重讀。內建終端機的 `command_end` 等 pane 讀完輸出再對應錄影，不再丟掉最後一段輸出。PowerShell 載入後設定的慢失敗門檻會傳到 sender，shell 結束時只有 sender 處理 outbox。bash 5 在 DEBUG trap 中偶爾丟掉 Ctrl-C，測試改為容許。 | [#329](https://github.com/guan4tou2/REDLOG/pull/329)、[#339](https://github.com/guan4tou2/REDLOG/pull/339)、[#337](https://github.com/guan4tou2/REDLOG/pull/337)、[#338](https://github.com/guan4tou2/REDLOG/pull/338)、[#344](https://github.com/guan4tou2/REDLOG/pull/344) |
| 證據包驗證器 | App 內與 Python 兩個驗證器拒絕同一個物件寫了兩次同一個 key 的列，訊息寫出檔案、行號與 key。RedLog 自己寫的證據包結果不變。這是唯讀匯入（[#315](https://github.com/guan4tou2/REDLOG/issues/315)）之前要先合併的加固。 | [#316](https://github.com/guan4tou2/REDLOG/pull/316) |
| 清理待辦（規格 081） | 清理待辦是 `category: "cleanup"` 的標記，只認程序內寫入的列；外部 API 帶 `category` 的標記一律 400。Markdown 匯出列出清理待辦。`m` 表單可選「清理待辦」（[#346](https://github.com/guan4tou2/REDLOG/pull/346)）。規格 081 仍是 Draft。 | [#331](https://github.com/guan4tou2/REDLOG/pull/331) |
| 遮蔽字詞 | 設定 ▸ 範圍與證據 ▸ 戰利品偵測可編輯遮蔽字詞（`redaction.denylist`），附測試框。拒絕少於 4 個字元、超過 200 個字元、無法編譯或會無限回溯的規則。操作者的規則改在有時間上限的 worker 執行；匯出時逾時就停止匯出，不寫出未遮蔽的欄位。 | [#343](https://github.com/guan4tou2/REDLOG/pull/343) |
| UI v2 的 Feed | 來源 chip 篩選清單。`m` 開標記表單。右鍵選單可複製、釘選或設為不交付。可多選並批次處理。證據籃列出釘選的事件。 | [#346](https://github.com/guan4tou2/REDLOG/pull/346)、[#397](https://github.com/guan4tou2/REDLOG/pull/397)、[#421](https://github.com/guan4tou2/REDLOG/pull/421)、[#425](https://github.com/guan4tou2/REDLOG/pull/425)、[#441](https://github.com/guan4tou2/REDLOG/pull/441) |
| UI v2 的 Targets | 左右分欄。目標的 HTTP、戰利品、截圖與檔案只讀那個目標。 | [#433](https://github.com/guan4tou2/REDLOG/pull/433)、[#457](https://github.com/guan4tou2/REDLOG/pull/457) |
| UI v2 的設定、匯出與圖示 | 設定是蓋在目前視圖上的一張表單，分五區。Markdown 匯出可只取挑選的事件或選取範圍。圖示全部換成 Phosphor。 | [#431](https://github.com/guan4tou2/REDLOG/pull/431)、[#447](https://github.com/guan4tou2/REDLOG/pull/447)、[#449](https://github.com/guan4tou2/REDLOG/pull/449)、[#456](https://github.com/guan4tou2/REDLOG/pull/456)、[#469](https://github.com/guan4tou2/REDLOG/pull/469) |
| UI v2 的 Timeline 與底部面板 | 工具列在載入、失敗與空白時都留在原位。終端機與回放是底部面板的兩個分頁。Escape 一次關一層。 | [#422](https://github.com/guan4tou2/REDLOG/pull/422)、[#427](https://github.com/guan4tou2/REDLOG/pull/427)、[#428](https://github.com/guan4tou2/REDLOG/pull/428)、[#429](https://github.com/guan4tou2/REDLOG/pull/429) |
| 唯讀開啟證據包（[#315](https://github.com/guan4tou2/REDLOG/issues/315)） | 專案選擇畫面可匯入別人的證據包，驗證後以唯讀方式檢視，開著時停止錄製。檢視可重新匯出成新的證據包。兩個驗證器不再跟隨包內的連結。 | [#438](https://github.com/guan4tou2/REDLOG/pull/438)、[#439](https://github.com/guan4tou2/REDLOG/pull/439)、[#450](https://github.com/guan4tou2/REDLOG/pull/450)、[#451](https://github.com/guan4tou2/REDLOG/pull/451)、[#452](https://github.com/guan4tou2/REDLOG/pull/452)、[#461](https://github.com/guan4tou2/REDLOG/pull/461)、[#462](https://github.com/guan4tou2/REDLOG/pull/462)、[#463](https://github.com/guan4tou2/REDLOG/pull/463)、[#464](https://github.com/guan4tou2/REDLOG/pull/464)、[#465](https://github.com/guan4tou2/REDLOG/pull/465)、[#467](https://github.com/guan4tou2/REDLOG/pull/467) |
| 擷取瀏覽器（[#275](https://github.com/guan4tou2/REDLOG/issues/275)） | 可選擇啟動哪個瀏覽器，含獨立設定檔的 Firefox。也可讓自己的瀏覽器走代理並信任擷取 CA。擷取瀏覽器不再找 login keychain。實機步驟在[人工驗證清單](records/2026-12-26/PATH-B-HAND-CHECK.md)，還沒有結果。 | [#376](https://github.com/guan4tou2/REDLOG/pull/376)、[#383](https://github.com/guan4tou2/REDLOG/pull/383)、[#385](https://github.com/guan4tou2/REDLOG/pull/385) |
| 定期截圖後續 | 鎖定或睡眠時停止。未挑選的定期截圖預設上限 1 GB，磁碟剩不到 1 GB 時停止。設定頁顯示目前狀態。貼上的截圖 5 秒內可復原。 | [#424](https://github.com/guan4tou2/REDLOG/pull/424)、[#432](https://github.com/guan4tou2/REDLOG/pull/432)、[#437](https://github.com/guan4tou2/REDLOG/pull/437)、[#440](https://github.com/guan4tou2/REDLOG/pull/440)、[#470](https://github.com/guan4tou2/REDLOG/pull/470) |
| 本機 API 與操作員 | 可改 API 連接埠、輪換專案的 token、改 operator ID 並看簽章金鑰的指紋。備份不含 API token。 | [#311](https://github.com/guan4tou2/REDLOG/pull/311)、[#348](https://github.com/guan4tou2/REDLOG/pull/348)、[#349](https://github.com/guan4tou2/REDLOG/pull/349)、[#411](https://github.com/guan4tou2/REDLOG/pull/411)、[#416](https://github.com/guan4tou2/REDLOG/pull/416)、[#419](https://github.com/guan4tou2/REDLOG/pull/419) |
| shell hook 的提示與載入 | 沒錄過的終端機不再提 RedLog。hook 只在互動式 shell 載入。WSL 只送到 127.0.0.1。還原與解除安裝可移除 cause bridge 的 hook。 | [#345](https://github.com/guan4tou2/REDLOG/pull/345)、[#354](https://github.com/guan4tou2/REDLOG/pull/354)、[#474](https://github.com/guan4tou2/REDLOG/pull/474) |
| 遮蔽涵蓋 | 補上 key=value、NT hash、AWS 憑證、破解後的雜湊列與 URL 編碼的遮蔽字詞。 | [#372](https://github.com/guan4tou2/REDLOG/pull/372)、[#391](https://github.com/guan4tou2/REDLOG/pull/391)、[#402](https://github.com/guan4tou2/REDLOG/pull/402)、[#414](https://github.com/guan4tou2/REDLOG/pull/414) |
| 搜尋與匯出的效能 | 搜尋、來源 session 清單與 API 的事件搜尋改由 query worker 回答。API 的 HAR 由匯出 worker 寫。 | [#314](https://github.com/guan4tou2/REDLOG/pull/314)、[#366](https://github.com/guan4tou2/REDLOG/pull/366)、[#389](https://github.com/guan4tou2/REDLOG/pull/389)、[#390](https://github.com/guan4tou2/REDLOG/pull/390) |

## rc.2 之後合併的工作

這些**不在** `v0.20.0-rc.2` 裡，在 `v0.20.0-rc.3` 裡。只有單元測試，沒有在安裝版或真實視窗上看過；裝了 rc.3 的機器要等下一個版本發行才看得到提示。

| 工作 | 操作者現在會看到什麼 | 來源 |
|---|---|---|
| 自動檢查更新 | 安裝版每次啟動、每次回到選擇專案畫面時查一次，有新版就跳提示。回答過的版本這次執行期間不再自動問。沒有開關；開發版不自動查。 | [#90](https://github.com/guan4tou2/REDLOG/pull/90)，裁定 96、97 |
| 候選版的更新 | 執行候選版的機器會被提示更新的候選版，正式版出來後提示正式版。執行正式版的機器不受影響。 | [#91](https://github.com/guan4tou2/REDLOG/pull/91)，裁定 98 |

## 12 月 10 日之後合併的工作

這些**不在** `v0.20.0-rc.1` 裡，在 `v0.20.0-rc.2` 裡。沒有一項在真實視窗或真實終端機上操作過；自動測試跑了什麼見各 PR。

| 工作 | 操作者現在會看到什麼 | 來源 |
|---|---|---|
| 從終端機附加證據檔 | bash、zsh、PowerShell 的 `redlog attach <檔案>...` 把檔案直接加進專案，app 不跳確認框，紀錄標明來源是終端機。本機 API 多了 `POST /api/artifact`。 | [#85](https://github.com/guan4tou2/REDLOG/pull/85)，裁定 91 |
| 分頁程式 | 錄製期間 `git log`、`man` 用操作者自己的分頁程式畫在自己的終端機上，內容不錄，那一筆標成互動式。 | [#84](https://github.com/guan4tou2/REDLOG/pull/84) |
| PowerShell | `redlog status` 回報這個終端機有沒有在錄。指令沒被保存時，下一個提示說原因，每種原因一次。 | [#82](https://github.com/guan4tou2/REDLOG/pull/82) |
| 連接終端機 | 流程先列出會改的檔案與加進去的那幾行，按「安裝」才動手。 | [#81](https://github.com/guan4tou2/REDLOG/pull/81)，裁定 89 |
| 命令列工具 | 安裝版帶 `redlog-cli.js`，設定 ▸ 關於列出執行它的那一行。 | [#80](https://github.com/guan4tou2/REDLOG/pull/80)，裁定 88 |
| 匯出預覽 | 範圍內的紀錄有幾筆是這台機器自己的位址，預覽會寫出來。 | [#79](https://github.com/guan4tou2/REDLOG/pull/79) |
| 狀態列 | 錄製標籤在任何寬度都會截短，不再蓋到 IP 狀態。 | [#74](https://github.com/guan4tou2/REDLOG/pull/74) |

同一段時間定下、沒有改程式的：與平台無關的測試不限定在 Ubuntu 跑（裁定 90）；`.claude/agents` 的定義維持不動（裁定 92）；畫面上的指令文字維持明文，遮罩只在匯出端（裁定 93）。

## 12 月 9 日之後合併的工作

這些從 `v0.20.0-rc.1` 起就在候選版裡。沒有一項在真實視窗或實機上驗收過，除非該列另外寫明。

| 工作 | 操作者現在會看到什麼 | 來源 |
|---|---|---|
| 瀏覽器背景流量 | HTTP 頁說明有多少流量看起來是瀏覽器自己發的，可逐項或全選加入排除，預設不勾。設定頁說明自己的瀏覽器會帶進什麼。 | [#58](https://github.com/guan4tou2/REDLOG/pull/58)–[#61](https://github.com/guan4tou2/REDLOG/pull/61) |
| 擷取看不到什麼 | README、操作者手冊與設定 ▸ 瀏覽器與 HTTP 擷取列出 HTTP 擷取的限制。連線監控的警示寫出讀取間隔。 | [#70](https://github.com/guan4tou2/REDLOG/pull/70)、[#71](https://github.com/guan4tou2/REDLOG/pull/71) |
| 終端機 hook | 指令碰到排除的目標時，下一個提示字元會說明。bash 的 `PROMPT_COMMAND` 在提示字元以外被換掉後仍繼續記錄。 | [#57](https://github.com/guan4tou2/REDLOG/pull/57)、[#63](https://github.com/guan4tou2/REDLOG/pull/63) |
| 交付 | 一道指令開啟的工作階段，隨那道指令一起扣下。`curl -u` 連寫的帳密會被認成憑證。 | [#64](https://github.com/guan4tou2/REDLOG/pull/64)、[#50](https://github.com/guan4tou2/REDLOG/pull/50) |
| 儀表板與來源 | 問題面板用狀態列的詞與數字。AI 來源選單列出專案實際有的來源。擷取頁的指令列不再同時顯示「未安裝」與「執行中」。 | [#68](https://github.com/guan4tou2/REDLOG/pull/68)、[#66](https://github.com/guan4tou2/REDLOG/pull/66)、[#56](https://github.com/guan4tou2/REDLOG/pull/56) |
| 效能與平台 | Windows 讀 DNS 解析器不再每 30 秒起一個 PowerShell。HUD 的外洩警示改用計時器。 | [#54](https://github.com/guan4tou2/REDLOG/pull/54)、[#51](https://github.com/guan4tou2/REDLOG/pull/51) |
| 更新檢查 | 執行候選版的機器會被告知有正式版，不會被告知已是最新。rc.1 與 rc.2 不會被提示下一個候選版；這一點在 2026-12-11 改了（裁定 98），從 rc.2 之後的候選版起生效。 | [#72](https://github.com/guan4tou2/REDLOG/pull/72) |
| API | 每次讀 JSON 本文都重新確認專案。 | [#55](https://github.com/guan4tou2/REDLOG/pull/55) |

## 12 月 7 日以前合併的工作

這張表是 12 月 7 日在舊 repository 的 `2a00fd86` 核對的。表裡的 PR 都是舊編號。

| 工作 | 操作者現在會看到什麼 | 證據與界線 |
|---|---|---|
| 交付判斷（077） | 匯出與對應 API 讀取使用交付判斷，待確認的紀錄可在匯出畫面分組回答。舊專案的「不匯出」決定在升級時轉為鏈上註記。 | [切換與驗收條件](records/2026-12-05/DECISIONS.md)。沒有設定範圍時，擷取列會被扣下，標記與系統列依 FR-021 處理。舊 #1029。 |
| 書籤與證據 | 證據頁的數字可連到對應內容。舊書籤轉為活動紀錄中的上鏈標記，保留原欄位與建立時間，另記遷移時間。修訂跟隨原標記的交付決定。 | 舊 #1043、#1044、#1045。[遷移與移除項目](records/2026-12-06/DECISIONS.md)。 |
| 交付遮蔽（077） | 12 月 7 日的草稿（舊 #1058）列的範圍：JSON、NDJSON、時間軸、HAR、事件清單與搜尋、本文下載及終端機回放的遮蔽；四種檔案的匯出預覽有欄位數與明細，證據包預覽可逐項排除無法遮蔽的附件；專案與全機排除規則、建立規則時的舊紀錄補標、加鹽雜湊稽核。 | 程式已在 `main`（[`src/core/delivery/`](../src/core/delivery)，遮蔽有匯出規劃與 API 兩個呼叫端）。左欄的範圍沒有逐項重新核對。草稿當時寫明 Q32 的資料遷移與舊入口退役隨 Bundle v5 切換。[驗收與限制](../specs/077-personal-content-and-delivery/verification.md)、[進度與限制](records/2026-12-07/DECISIONS.md) |
| 來源與操作介面 | 開啟專案時不再自動啟動 HTTP 代理，啟用擷取或開啟擷取瀏覽器才啟動。AI 來源可在來源列安裝。首次開過時間軸後，來回切頁會保留該頁。 | 舊 #1042、#963、#951。 |
| 時間軸指令區間（078） | 每個終端機有自己的指令軌，可選取區間。S1–S3 已合併，S4 尚有結束時間不完整時的呈現要補，S5 仍有驗收工作。 | [逐項任務](../specs/078-timeline-command-intervals/tasks.md)。正式狀態為 Draft。舊 #835。 |
| 大型專案搜尋（079） | 開專案後分批重建本文索引，期間可搜尋已完成的部分，畫面顯示追趕進度。 | macOS 上 117 MB 測資分成 63 批，最長一批 86 ms。原 Windows 11 機器的停頓門檻仍待實測，正式狀態為 Implemented。[量測與未執行項目](../specs/079-body-index-catch-up-in-slices/verification.md) |

## 持續追蹤的驗收

- **候選版三平台驗收**：目前的候選版在 macOS、Windows 11 與 Kali 上安裝並走完 [Release smoke](RELEASE-SMOKE-TEST.md)。簽章與公證這一輪不做。[#1](https://github.com/guan4tou2/REDLOG/issues/1) · [#12](https://github.com/guan4tou2/REDLOG/issues/12)
- **擷取完整性（071）**：三種寫入入口產生一致的事件，能記錄目標如何決定。保留期清理與匯出流程的部分寫入點已移到共用入口，其餘群組在 T037 逐項追蹤。[071 任務](../specs/071-event-provenance-and-ingestion-contract/tasks.md)。舊 #798。
- **終端機 hook**：沒有開啟專案時已減少轉送程序的成本，macOS 的 Bash 3.2 中斷後續錄也已有修正（舊 #914、#982）。仍開放的項目包括錄製時的指令延遲、WSL 停錄判斷與真人操作驗證。[WSL #36](https://github.com/guan4tou2/REDLOG/issues/36) · [總入口 #35](https://github.com/guan4tou2/REDLOG/issues/35)
- **大型專案效能**：開啟、時間軸捲動與匯出在原 Windows 11 機器上的量測。[#19](https://github.com/guan4tou2/REDLOG/issues/19)
- **工具整合的原生驗收**：Caido 範圍匯入與串接檢查、Burp 與 Caido 串接時的 HTTPS 信任。[#265](https://github.com/guan4tou2/REDLOG/issues/265)。macOS 擷取瀏覽器不再叫出鑰匙圈提示，程式已合併（[#376](https://github.com/guan4tou2/REDLOG/pull/376)），待實機確認。

## 對照舊版本

- 12 月 7 日以前的狀態頁、舊候選的雜湊、安裝冒煙結果與本體索引 v11 的完整量測，在舊 repository 的 `2a00fd86`。那個 commit 在這個 repository 查不到；搬遷當天留在擁有者機器上的備份見[搬遷紀錄](records/2026-12-09/REPO-MIGRATION.md)。
- 查某項行為的決定日期、當時查過的平台及限制，從[日期紀錄索引](records/README.md)進入。跨平台工作流程的驗收分別記在 [062 原生操作驗收](../specs/062-recording-workflow-consolidation/manual-acceptance.md)與 [064 資料契約驗收](../specs/064-recording-first-workspace/contract-acceptance.md)。
