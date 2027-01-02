# REDLOG Focused Core Backlog (4-Pillar Reset)

> **狀態**：record（2026-12-25 回歸核心瘦身定案；不取代 `docs/PRODUCT-POSITIONING.md`、`docs/WORK-PLAN.md`、`docs/ARCHITECTURE.md`、`docs/UIUX-STANDARD.md` 單一權威規範）  
> **日期**：2026-12-24（2026-12-25 收斂修訂）  
> **核心檢驗標準**（對齊 `docs/PRODUCT-POSITIONING.md`）：**所有功能只服務兩件事——「錄得完整（Complete）」與「不用手動記筆記（Passive）」。不服務這兩件事的，一律砍除或暫緩。**  
> **跨平台原則**：所有無法在 macOS 上原生驗證的項目（Windows 11 / WSL / PowerShell / Linux X11 & Wayland），一律補記於 `#163` 或對應 `status:needs-native-test` Issue。

---

## 一、立即收尾（In-Flight Closure）

- [ ] **C0.1** 完成並合併目前進行中的 PR：`#226`（`#37` HUD 閒置零 GPU）、`#270`（CI 耗時分片）、`#14`（AI Sidecar 兩段式簽署匯出）與 `#15`（AI `REDLOG_CAUSE_ID` 零侵入關聯 + `TranscriptView` 閱讀升級）。
- [ ] **C0.2** 關閉已全部完成的 Issue，清理已合併舊 worktrees，並透過 worktree PR 將本文件更新入版。

### Owner 決定（2026-12-27）

1. 遮罩關鍵字比對分大小寫，維持現行行為。
2. 刪除含 runner 環境資訊的公開 CI artefact：已刪除 7 個 install-smoke artefact。
3. 刪除分支 `feat/pane-key-328`、`local/masking-corpus-held`、`fix/topbar-no-wrap`：已刪除。
4. 關閉 #177、#133、#328：已關閉。
5. bash 5 的 DEBUG trap 遇到 SIGINT 的行為回報上游：報告草稿已備妥，由 owner 審閱後寄出。
6. 介面用詞「AI 代理」改為「AI Agent」。
7. 圖示統一用 Phosphor（regular weight）：#447、#456 已合併，`lucide-react` 已移除，design-rules 禁止再引入。
8. 紀錄包檢視中可以重新匯出：B2d-1（#465）與 B2d-2（#467）實作，B2d-3（#478）重新遮蔽文字 body；B2d-4（#482）把來源的匯出整段帶著（bundle v6），含 redacted 列的來源可以重新匯出。

---

## 二、4 根核心支柱剩餘必做項（做完即達 v0.20 / v0.21 發版標準）

### Pillar 1：無感、完整、不卡頓的被動擷取
- [ ] **C1.1 `#25`（P1）Shell Hook 熱路徑壓至 `<10ms`**：
  - `preexec` / `precmd` 改為零重型依賴之純本機非阻塞 spool 寫檔；App 未開時靜態檢測 pid/socket 檔秒跳過，徹底消除每指令 173–229ms 卡頓。
- [ ] **C1.2 `#4`（P0）來源缺口、容量與重送誠實契約**：
  - 統一來源中斷、容量超限、漏記區間的記錄與顯示，不沉默吞掉缺口、恢復後不抹除歷史缺口。
- [ ] **C1.3 `#38` HTTP 預設背景雜訊過濾**：
  - 強化「隱藏非工作流量」預設規則（過濾常見瀏覽器 telemetry / OCSP / 更新檢查背景雜訊）。
- [ ] **C1.4 跨平台缺陷程式面修補（`#36`, `#39`, `#97`, `#101`, `#102`）**：
  - 修補可跨平台單測的程式邏輯（如 Windows DNS 失敗不誤報洗版 `#39`、WSL 狀態與說明 `#101`/`#97`），原生實測項登錄至 `#163` / `#111`。
- [ ] **C1.5 重新加回選配「定期截圖」（2026-12-25 擁有者新裁定，修訂 2026-11-12 Ruling 7）**：
  - 於 `CaptureControlPage`（UI v2 `設定 → 3. 擷取與終端機`）提供**預設關閉**之定期截圖（支援 `intervalSec` 與 `diffThreshold` 畫面差異門檻，嚴守 Pause 與 `retention.screenshots` 上限）。
  - 定期截圖明確標記為 `trigger: 'periodic'`，**預設絕不納入標準匯出（Markdown / Bundle / HAR）**，僅供本機回顧或由操作員明確釘選／逐項勾選才納入交付。

### Pillar 2：90 秒開箱即用（零設置稅）
- [ ] **C2.1 輕量被動環境偵測（收斂 `#177` 核心部分）**：
  - 啟動或開啟擷取設定時，純唯讀偵測 Shell、`tmux`、Port `8080`（Burp/Caido）、Claude Code / Codex 目錄，直接把既有 `#175`/`#176` 的一鍵接入、Diff 預覽與 `Host Changes` 串順；**不新增多頁精靈、不建插件市集**。
- [ ] **C2.2 截取項目 3 層簡化呈現**：
  - 在既有擷取設定中收斂 17 個底層 Lane 為「核心必開 / 情境按需 / 進階高雜訊」三層，降低認知負擔。

### Pillar 3：隔天寫報告與匯入檢視（5 秒出證據）
- [ ] **C3.1 `#19`（P0）& `#23` 重查詢與匯出 Worker 化**：
  - 將大型專案索引、5MB loot scan、70k HAR/Bundle 匯出與 Activity live catch-up 移入 `worker_threads` 唯讀 SQLite 連線，前端高頻事件流採 250–500ms 微批次合併渲染，確保 20 萬筆事件不卡主執行緒。
  - 2026-12-26 進度：Activity 讀取（#312）、`GET /api/export/har`（#314）、即時事件 250 ms 合併（#313）、搜尋 `events:runQuery` 與 `events:sourceSessions`（#366）、`GET /api/events/search`（#390）已移出主執行緒。5 MB loot 不需要搬（超過 128 KiB 回 413）。剩下的項目：
    1. 開專案時 saved-content 索引的 catch-up 原本在主執行緒。#389 把每片的列預算從 50 ms 改為 30 ms：約 20 萬列的合成專案上（macOS），每片中位數由 64 ms 降到 38–39 ms，最長由 79–89 ms 降到 51–54 ms。最長的是第一片，首列前的工作約 20 ms。#410（2026-12-31）改由 heavy query worker 寫入並執行 catch-up（Spec 074 T045），這一項已完成。
    2. ~~新進程第一次匯出時主執行緒有 1.3–49 秒收不到 timer~~ 已解決（#388）：這段停頓來自測試 fixture，不是匯出。fixture 每寫一列就 prepare 一個新 statement，20 萬列 seed 之後，主執行緒在第一次讓出時卡住 7–22 秒（極可能是 native finalize）。純 node 與 vitest 都重現得到。改成共用 statement 後，第一次匯出的最長停頓為 14–22 ms。
    3. 沒有在 Electron 實機量過 20 萬筆專案，也沒有量 Windows。
- [ ] **C3.2 匯入他人紀錄包唯讀檢視（Import & Verify Bundle）與核心設定補齊**：
  - 在 `ProjectPicker` 新增「**匯入紀錄包檢視（唯讀）**」，選取他人匯出的 Bundle v5 自動驗證雜湊鏈與簽章，並以唯讀模式直接用 `Feed` / `Targets` / `Timeline` 查閱，不污染本機進行中專案。
  - ~~**單檔 `.redlog` 匯出**~~ 已完成（容器為 ZIP；Python verifier 不變，[操作手冊](../../USER-GUIDE.md)給出一行解壓指令；解壓上限 200 倍；重新匯出仍只寫資料夾）。原本的範圍（排在匯入檢視的第一張 PR〔#315〕之後）：把 Bundle v5 原樣打包成一個標準壓縮檔。它與 `ProjectPicker` 的「匯入紀錄包檢視（唯讀＋自動驗鏈）」配對。既有的資料夾 Bundle v5 匯出保留。沒有第二種 schema；TS 與 Python verifier 仍是僅有的兩個 verifier。容器格式（zip 或 tar.gz）留給實作的 PR 決定；Windows 使用者多半直接開 zip，所以 zip 極可能是預設。限制：
    1. 匯入時解壓到暫存區，套用 #315 的複製規則：不收連結；不收絕對路徑與 `..`；正規化檔名；大小以實際解出的位元組計；有解壓炸彈上限；有檔案數上限。
    2. 壓縮檔內的 seal 與 manifest 與資料夾匯出逐位元組相同。解開後得到的資料夾，verifier 照原樣驗證通過。
    3. Python verifier 直接接受 `.redlog`，或文件給出一行解壓指令。由實作的 PR 擇一，並維持 TS 與 Python 對等。
    4. 壓縮檔不加 bundle 以外的中繼資料，例如時間戳或操作員的本機路徑。容器格式必填的時間欄位寫固定值。
  - `.redlog` 驗收：
    - 同一份專案的資料夾匯出與 `.redlog` 匯出，解開後逐檔位元組相同。
    - 兩個 verifier 對解開的資料夾與對資料夾匯出給出相同結果。
    - 壓縮檔內每個項目的時間欄位都是同一個固定值，項目名稱只是 bundle 內的相對路徑，沒有 bundle 以外的檔案或欄位。
    - 含符號連結、硬連結、絕對路徑、`..`、超過檔案數上限或解壓後超過大小上限的壓縮檔，匯入時被拒絕，暫存區被刪除，並顯示被拒的原因。
    - 匯入一份 `.redlog` 與匯入解開的資料夾，得到相同的唯讀檢視與驗證結果。
  - **檢視多個 engagement 的紀錄包**（view PR B2b 之後）：目前一份紀錄包的列若含一個以上的 engagement，或列的 engagement 與 manifest 寫的不同，檢視會以 `mixed-engagements` 拒絕開啟。若要支援，極可能需要讓使用者逐一選 engagement 的選擇器，並讓每個依 engagement 過濾的讀取改用選定的那一個。
  - ~~**重新匯出時重新遮蔽文字 body**（B2d-3，發行前）~~ 已完成（#478）：重新匯出從匯入的副本依 sha256 讀出每個文字 body（HTTP body、存成檔案的指令輸出），用一般匯出共用的遮罩（`storedBodyDeliveryMask`）遮蔽。遮罩有替換時，與一般匯出相同：遮蔽後的文字留在列內，列對 body 檔的參照移除，redaction row 宣告兩者；不另寫新的 body 檔，兩個 verifier 不需修改。截圖、cast、artifact 與以位元組保存的 body 仍照匯入時的原樣複製，列在 `unredactable`（一般匯出也不遮蔽 cast）。
  - ~~**重新匯出含來源遮蔽列的紀錄包**~~（B2d-4，**完成，#482**：重新匯出寫 bundle v6，帶著來源的匯出當來源區段，兩個 verifier 用來源的金鑰檢查；logged 列一起帶出；設計見 `specs/077-personal-content-and-delivery/reexport-nested-source.md`，Spec 077 S60）：原本的問題：B2d-1 拒絕重新匯出任何含遮蔽列的來源（`source-redacted`）。這種列的 hash 與簽章涵蓋來源沒有交付的位元組，只有來源的 redaction row 以來源的金鑰為交付內容作保；若改由重新匯出的 redaction row 宣告，就只剩重新匯出者的金鑰作保，來源可以偽造一列冒稱任何 operator 並被讀成 verified。正確做法是把來源的 redaction row 與 seal 當成巢狀區段帶著，兩個 verifier 都用來源的金鑰檢查它；這需要兩個 verifier 一起改。同一個巢狀區段也要帶回來源的 logged 列：B2d-1 不帶 logged 列（`events_logged.jsonl` 留空，provenance 列記錄來源的 logged 筆數與 `loggedDigest`，manifest 以 `withheld.logged.operatorExcluded` 宣告，只由 logged 列引用的附件也不帶，計入 `uncarriedFiles`），因為 logged 列只由 seal 的 `loggedDigest` 作保，改由本機 seal 作保時，來源可以寫一列冒稱本機 operator 的 logged 列。另外 B2d-1 拒絕遮罩命中含 JS 無法精確保存之值（超過 2^53 的整數、孤立 surrogate）的列（`source-inexact`），因為兩個 verifier 的 stub 原因清單沒有對應項；巢狀區段的工作要重新評估這一點。stub 與來源的交付紀錄目前是來源的聲明，本機金鑰不為它們作保（provenance 列記錄來源 seal 的 sha256）。
  - ~~**verifier：重新匯出的紀錄包要顯示來源的遮蔽政策**~~（隨 B2d-4，**完成，#482**：兩個 verifier 以 `Source` 行分開印出來源的簽署者、`policyVersion` 與筆數）：B2d-4 讓來源的遮蔽列可以重新匯出後，兩個 verifier 應分開顯示來源的 `policyVersion` 與筆數和重新匯出的。
  - ~~**紀錄包檢視的 banner 要顯示 logged 層被扣留的筆數**~~ 已完成（#477）：logged 層被扣留的列不會留下 stub，只記在 manifest 的 `withheld.logged`。匯入時把已驗證 manifest 的 `withheld.logged` 四項合計寫入 `view-complete.json`，banner 在合計大於 0 時另列這個筆數，與 stub 筆數分開。#477 之前匯入的檢視沒有這個欄位，讀為 0。
  - 補齊 4 項純核心設定：容量與大流量保護（單筆 HTTP Body 上限 5 MB / 略過大二進位 MIME / `logged` 保留天數）、自訂遮蔽詞與文字測試框、操作員代號與簽章公鑰指紋、進階本機 API Port / Token 輪換。
- [ ] **C3.3 寫報告加速（零設定膨脹）**：
  - `TranscriptView` 支援單一 AI Session 一鍵匯出乾淨 Markdown（沿用目前閱讀模式）＋多 Session / 目標 IP / `Verified` 篩選。
  - 證據釘選籃（Pinned Basket）：任意視圖可釘選關鍵證據並按時序一次複製為 Markdown 敘事；補齊跨視圖返回（`⌘[`/`⌘]`）與全視圖一致鍵盤導覽（`j`/`k`/`Enter`/`c`/`m`/`/`/`Esc`）。
- [ ] **C3.4 UI v2 打破舊框架改版（見 `docs/records/2026-12-25/UI-V2-REDESIGN-SPEC.md`）**：
  - 拿掉舊 9 頁側邊欄，收斂為 **1 條頂部狀態列 ＋ 3 個主視圖（`Feed` / `Targets` / `Timeline`）＋ 1 個通用右側 Inspector（預設收起）**，圍繞 **指令 / 瀏覽器 / AI** 三大核心篩選晶片與高密度 1–2 行卡片（爆量自動折疊、背景雜訊預設靜音）。
  - 按規格分 4 張 PR 漸進重組現有元件，並同步更新 `docs/UIUX-STANDARD.md`、`DESIGN.md` 與對應 E2E 測試契約。
  - PR 3b 後續：
    - Services section deferred: needs a stored or derived per-target source; scan-preview is display-only.
    - HTTP 的單筆詳情仍在 `HttpHistoryPanel` 自己的分割窗格，尚未改由共用 Inspector（`claimInspector`）承接（P1-5）。
    - 擷取端沒有記錄標頭截斷，Inspector 無從顯示「標頭已截斷」（P1-5）；需要先在擷取資料加欄位。

### Pillar 4：專案 Harness、文件統一與三平台發版門檻
- [ ] **C4.1 專案 Harness 強化**：
  - **`Skills + redlog-cli`（0 常駐 Token）**：擴充 `cli/redlog-cli.js` 唯讀查詢子指令（`query`/`target`/`http`/`loot`）並更新 `docs/skills/redlog-pentest.md`。
  - **輕量 `docs/postmortems/` 事故索引**：收錄高痛點回歸根因（TDZ、本機 API 跨站/DNS Rebinding、Hook 延遲、大訊息 OOM、Pause/Compaction 邊界），並於 `CLAUDE.md` / `AGENTS.md` 註明改動對應模組前先查閱＋寫入「不新增頂層頁面／不偏離核心」守則。
  - **本機 API 安全複檢**：確認 `src/core/api-server.ts` 嚴格拒絕瀏覽器跨站 `Origin` 與非 localhost `Host` header（防目標惡意網頁探測本機 API）並補單元測試。
  - **測試分軌（`test:unit` vs `test:native`）**：區分純離線邏輯單測（秒跑、無 loopback socket/PTY）與原生環境測試。
- [ ] **C4.2 工程／專案／設計文件與 GitHub Wiki 統一清理**：
  - 更新 `docs/CURRENT-STATUS.md`、`docs/WORK-PLAN.md`、`docs/ARCHITECTURE.md`、`docs/UIUX-STANDARD.md`、`DESIGN.md`（確保 `test/design-md.test.ts` 綠燈）、`README.md`、`docs/USER-GUIDE.md`、`docs/plugin-development.md`、`docs/records/README.md`。
  - 以 `git mv` 將過時設計檔（`docs/design/UIUX-STITCH-DESIGN.md`、`docs/design/UIUX-FORENSIC-EDITORIAL.md`）歸檔至 `docs/archive/`（加 `superseded-by` 並修正連結）；清掉 `DESIGN-PRINCIPLES.md` 已被取代的 §1 與過時快照。
  - 同步整理 GitHub Wiki（`REDLOG.wiki.git`，目前停在 2026-12-09 共 17 頁），以 `docs/` 為唯一真實來源，並在 `docs/RELEASE_CHECKLIST.md` 加上 Wiki 同步檢查點。
- [ ] **C4.3 三平台安裝包真機煙霧驗收**：
  - 整理 `#1`、`#12`、`#22`、`#28`、`#111`、`#163`、`#265` 清單，切出 `v0.20.0-rc.4` 供 macOS / Windows 11 / Kali Linux 實機走查。
  - 系統信任區（#385）、獨立 Firefox（#383）與 keychain（#275）的逐步清單見 [PATH-B-HAND-CHECK](../2026-12-26/PATH-B-HAND-CHECK.md)。

---

## 三、明確砍除與暫緩項目（防膨脹紅線）

### ✂️ 明確砍除（不實作，避免偏離黑盒子記錄器核心）
- ~~反白文字即時解碼氣泡（CyberChef 功能）~~ → 屬 Burp / Caido / 瀏覽器工作，非記錄器職責。
- ~~兩筆 HTTP Flow 並排 Diff（Burp Comparer 功能）~~ → 同上。
- ~~AI Scope 主動硬攔截（`PreToolUse` 阻擋指令）~~ → RedLog 是被動記錄器，不介入 Agent 執行決策。
- ~~完整插件更新器 / Registry / Trust Diff Rollback 系統~~ → 對 P1 獨立滲透工程師過重；內建精簡規則包 + 本機宣告式 JSON 即可。
- ~~獨立 Kill-Chain 階段標籤系統~~ → 沿用既有 Marker 文字與註記，不再造新分類。
- ~~藍隊 De-confliction 對帳表 / Ghostwriter JSON 專頁~~ → 專注單純紀錄、檢視與標準交付，不做藍隊平台整合。
- ~~授權測試時間窗（RoE Time Window）~~ → 屬專案管理／合規控管，超出被動記錄器核心。
- ~~截圖後強制微標註彈窗~~ → 破壞「無感被動、不打斷操作」原則，截圖維持靜默記錄。

### ⏸️ 暫緩至 v1.0+（等 v0.20 真實滲透專案回饋後再評估）
- `#179` Phase 2/3 大重構（`ProjectSession` DI 全面改寫、`src/core/` 154 檔大規模搬目錄、單一 `events` 表遷移、`redlogd` Headless Daemon）。
- 本機 OTLP/HTTP Receiver（`/v1/traces`）與常駐唯讀 MCP Server（目前以 `redlog-cli` + `docs/skills/redlog-pentest.md` 零 Token 取代）。
- 多操作員 Bundle 合併（`#133`）、RFC 3161 外部時間戳錨定。
