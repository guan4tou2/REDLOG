# Spec 索引

更新：2026-11-04；基準 `eaa40e46`。2026-11-11 於 `9f60882d` 補列 067–070 並更新統計（只讀 `spec.md` 的 Status 行，未核對內容）。每個編號保留原目錄、tasks ID 與驗收歷史；本次不改 feature 狀態、不重新編號，也不以此索引代勾 tasks。

下一批與依賴見 [工作計畫](../docs/WORK-PLAN.md)；領域語意見 [domain](../docs/domain/glossary.md)。

## 狀態如何讀

目前 70 份：Verified 44、Implemented 5、Draft 19、Withdrawn 2。這是 spec.md 的宣告統計，不是重新驗證全部產品。

- `spec.md`：需求與正式狀態；`plan.md`：實作安排；`tasks.md`：執行項；`verification.md`／acceptance：測試及原生證據。部分舊 Draft 沒有完整 plan／tasks，先按現況補足而非增加平行 spec。
- Implemented 表示不能當成未實作重做；Draft 可包含已合併的局部實作。unchecked 代表整項尚未完成，不代表其中每個子步驟都沒有程式碼。
- Verified 的適用版本、平台與限制以該 verification 為準，不移植到新 build 或新平台；Withdrawn 不列待辦。
- 更新狀態須依專案 gate 及實際證據，僅有 CI 綠燈、文件整理或相關 issue 合併都不足以代替完整驗收。

## 當前與待對帳（047–070）

| Spec | 正式狀態 | 剩餘工作／接續方式 |
|---|---|---|
| [047 Capture Setup Wizard](047-capture-setup-wizard/spec.md) | Implemented | 主要實作存在；T010 Windows／WSL clean-host 原生驗收未完成。 |
| [048 Pane Target Derivation](048-pane-target-derivation/spec.md) | Draft | 舊 target 推導設計；先與 064 投影、target identity 對帳。 |
| [049 Capture Settings Information Architecture](049-capture-settings-ia/spec.md) | Draft | 設定分類已部分由 062／064 T024 承接；逐需求核對。 |
| [050 Per-Agent Capture Members](050-per-agent-capture-members/spec.md) | Implemented | 程式存在；未標 Verified，不能等同完整原生驗收。 |
| [051 Settings Scope Axis](051-settings-scope-axis/spec.md) | Draft | 機器／專案 scope axis 設計；核對現有儲存歸屬與 064 設定。 |
| [052 Terminal Auto-Capture](052-terminal-auto-capture/spec.md) | Draft | 自動擷取已有實作；T044 Kali shell upgrade、T045 首次設定／100 指令量測未齊。 |
| [053 Causal Graph View](053-causal-graph-view/spec.md) | Implemented | 可信 causal graph 已存在；不再恢復 host 聚合 API。 |
| [054 What Belongs in the Inspector's Header](054-inspector-header-scopes/spec.md) | Draft | Inspector 控制範圍設計；與 064 閱讀／導覽 parity 對帳。 |
| [055 Terminal Session Rotation Across a Project Switch](055-terminal-session-rotation/spec.md) | Implemented | 跨專案 terminal session rotation 已存在；保留原正式狀態。 |
| [056 Export the complete filtered evidence selection](056-filtered-evidence-export/spec.md) | Implemented | 完整 filtered export 已存在；T015 安裝包驗收仍開啟。 |
| [057 IP Verdict Display That Keeps the Policy's Distinctions](057-ip-verdict-display/spec.md) | Draft | IP verdict 區分提案；逐需求核對目前 alert/runtime/UI，不憑舊缺陷重做。 |
| [058 AI Session Folding](058-ai-session-folding/spec.md) | Draft | AI session folding 舊任務仍開啟；與 064 canonical projection／Transcript 核對後只補差額。 |
| [059 Recording-first setup](059-recording-first-setup/spec.md) | Draft | 外部終端與 HTTPS 設定切片；部分由 062／064 承接，保留契約。 |
| [060 低摩擦擷取設定與完整性呈現](060-capture-onboarding-clarity/spec.md) | Draft | 接入／完整性規格；部分由 062／064 承接，不建立另一套 wizard。 |
| [061 不中斷擷取的應用程式更新](061-capture-safe-updates/spec.md) | Draft | 安全更新有部分程式實作；未勾任務須核對，實際 defer／restart 驗收未齊。 |
| [062 紀錄工作流程與操作入口整合](062-recording-workflow-consolidation/spec.md) | Draft | 主工作流收斂；T008–013、T085／087–092 為剩餘驗收／視覺批次，含部分已實作。 |
| [063 Long recording preservation](063-long-recording-segments/spec.md) | Draft | 分段及匯出已有 Mac 證據；先對帳 T002–007 與 064 T007，不重做 rotation。 |
| [064 紀錄優先的工作區與操作流程](064-recording-first-workspace/spec.md) | Draft | 當前工作區整合；S1→S2→S3→S4，部分落地，跨閱讀面／導覽／平台 gate 尚未完成。 |
| [065 統一探索與管理入口 — 插件列表與詳情](065-plugin-explore-and-manage/spec.md) | Draft | 設定→插件改為可搜尋列表＋詳情與「需處理」篩選,建立五維度 View Model;A 批次止於 Renderer,B 接官方整合統一入口與雙向定位。 |
| [066 統一探索與管理入口 — 官方整合入口、雙向定位與擷取健康](066-plugin-integration-entry/spec.md) | Draft | 插件頁成為官方整合安裝／更新／解除安裝的唯一入口;移除 AgentsPanel 重複操作並改跳轉;插件與擷取來源雙向定位;衝突／錯誤進需處理;擷取健康維度接線。B 批次,C 另立。 |
| [067 官方整合安裝邊界 — 目錄失敗隔離、收據與衝突恢復(C 批次)](067-plugin-install-boundary/spec.md) | Draft | 2026-11-11 補列；剩餘工作未在索引核對，見該 spec。 |
| [068 專案選擇畫面 — 搜尋與範圍狀態徽章](068-project-picker-search-scope/spec.md) | Draft | 2026-11-11 補列；剩餘工作未在索引核對，見該 spec 與 verification。 |
| [069 活動紀錄與時間軸 — 對齊 Stitch 設計決策](069-activity-timeline-alignment/spec.md) | Draft | 2026-11-11 補列；剩餘工作未在索引核對，見該 spec 與 tasks。 |
| [070 截取來源、設定導航與外部工具整合](070-capture-sources-and-integrations/spec.md) | Draft | 2026-11-11 補列；剩餘工作未在索引核對，見該 spec 與 tasks。 |
| [071 核心蓋章的事件身分與來源、單一寫入契約](071-event-provenance-and-ingestion-contract/spec.md) | Draft | 2026-11-12 起草；Phase 1（#716）與 Phase 2（#734）已合併；Phase 3 進行中（2026-11-15：蓋章、入口等價、`target_via`、指令連結在重啟後成立、verifier 的來源狀態報告、`data` 深度上限已合併；剩 T026、T027、T032 的缺口、T033、直接寫入的遷移 T037（30 處已遷移 12 處）與 T038／T039），Phase 4–8 未開始；根因審查階段 1 與 4。原五個開放問題已決定（O13–O17）；耐久度（Q6）已定並實作：寫入連線為 `synchronous=FULL`（#725）。2026-11-13 修訂：出口進每一筆事件、遠端 hook、終端機事實、來源改為機器層、第一次綁定與 `redlog private`；暫停規則（FR-080–084）已隨 #734 合併。任務於 2026-11-13 依 `main@5b4d67b0` 對帳：T002–T005、T007、T008、T010–T016、T022 完成（T004、T022 於 #747，三個平台的 CI 都執行過）；T006、T107 部分完成；尚無 `verification.md`（T001）。2026-11-15 的裁定（`docs/records/2026-11-15/DECISIONS.md` §5–§9）：沒有主機的列不承接目標（沒有 `terminal-last`、沒有 `terminal_targets`）；`source`／`mapper` 與 `recovered_from_spool` 不再寫；`CommitReceipt` 延到 074。 |
| [072 事件種類登記表與閱讀器契約](072-event-kind-registry-and-readers/spec.md) | Draft | 2026-11-12 起草，未開始實作；根因審查 §4「擷取種類盤點的決定」（支援階段 4、6）。Q1–Q3 已裁定（2026-11-13，DECISIONS §9）；修訂 D1：bundle 附 `kinds.json` 與 `intervals.jsonl`（Q3 的答覆與建議不同），新開放問題 Q4–Q6。 Phase 1（只加測試）已合併（#757，2026-11-13）。 |
| [073 專案執行期、設定層級與安裝帳本](073-project-runtime-and-setting-scopes/spec.md) | Draft | 2026-11-12 起草，未開始實作；根因審查階段 2。Q1–Q5 已裁定（2026-11-13，DECISIONS §9）；修訂 B7：operator 只在機器層、不可覆寫（Q4 的答覆與建議不同），新開放問題 Q6、Q7。2026-11-13 修訂：來源啟用與 AI 同意移到機器層，AI 工作階段的選擇仍逐專案；終端機綁定適用於每一種終端機來源；擴充功能設定的兩層儲存。 Phase 1（只加測試）已合併（#758，2026-11-13）。 |
| [074 查詢工作執行緒、增量投影與讀取契約](074-query-worker-projections-and-read-contract/spec.md) | Draft | 2026-11-12 起草，未開始實作；根因審查階段 3 與 6。Q1–Q5 已裁定（2026-11-13，DECISIONS §9）；修訂 E1：提供 bundle 的 `intervals.jsonl` 所用的重建函式（072 Q3）；修訂 E2：各頁篩選依專案跨重開保存（Q2 的答覆與建議不同），新開放問題 Q6、Q7。 |
| [075 來源描述、單一狀態模型與外掛 manifest v2](075-source-status-and-plugin-manifest/spec.md) | Draft | 2026-11-12 起草；Phase 1（T004–T012，只加測試，#749）已合併，其餘未開始；根因審查階段 5。開放問題待擁有者（Q1）。2026-11-13 修訂：類型加回 Exporter（Q5 反轉）、內建終端機預設關閉、專案層啟用改為機器層啟用加專案層綁定、manifest 移交 076、未知從不顯示為安全（FR-025）；新開放問題 Q6（「已啟用」一詞）。 |
| [076 擴充功能模型與機器層級的擷取來源](076-extensions-and-machine-scoped-sources/spec.md) | Draft | 2026-11-13 起草，未開始實作；擴充功能 API v1 的規範性契約在 `contracts/extension-api-v1.md`。開放問題待擁有者（Q1–Q5，含 L2 等級的一行決定 FR-096）。 Phase 1（只加測試）已合併（#754，2026-11-13）。 |
| [077 交付邊界與內容生命週期](077-personal-content-and-delivery/spec.md) | Draft | 2026-11-13 起草，未開始實作；匯出面成為交付唯一被決定與看見的地方（範圍決定交付、待確認就地分組回答、操作者排除、遮蔽、目的地），背後是單一交付點、stub、遮蔽引擎、名稱與位址的分類、清除內容。076 Q4 的前提。Q1–Q5 已裁定（DECISIONS §9）。2026-11-13 深夜修訂 S1–S8（DECISIONS §12）：五條不變條件各有 gate、每次交付記下政策與範圍版本、範圍版本由鏈上重放並可查事件當時的授權；私人終端機、「個人」分類取消，改為中性的「不納入交付」，被排除的列照常可搜尋；「不記錄」一併取消（擁有者確認）；Q6–Q8 已裁定（DECISIONS §12）：範圍外的 DNS 與樞紐建立列待確認；排除規則兩層、預設本專案，機器層規則與範圍衝突時待確認；依當時範圍交付只是 API／CLI 參數。 |
| [078 時間軸指令區間——每個終端機一條軌](078-timeline-command-intervals/spec.md) | Draft | 2026-11-18 起草；擁有者已裁定 P1「現在先做」與 Q1–Q4。S0（文件）與 S1（區間資料與軌道骨架，看得到、不能點）同一個 PR；S2–S5 未開始。與 `docs/UIUX-STANDARD.md` §6、Spec 069 FR-008 的衝突待擁有者裁定。 |
| [079 保存內容索引以有界切片追趕，搜尋頁說明進度](079-body-index-catch-up-in-slices/spec.md) | Implemented | 2026-11-30 起草並實作（issue #881）。主行程仍是共用索引唯一的寫入者；完整走訪改為從零水位以 50 ms 的片推進，開專案後在背景進行，追趕期間搜尋回答已背書的部分並顯示進度。單次停頓的下限是一個參照；把寫入者移到 `heavy` 仍屬 074 FR-040。未標 Verified：issue 的驗收（Windows 上單次停頓不超過 1 秒）未在原機器重量。 |

### 071–075 的跨規格順序

五份規格同批定稿（2026-11-12 對帳），這是它們之間**唯一**的順序；各規格的 tasks 只寫自己的 Phase 與它等待的兄弟任務，並指回這裡。每一步結束時 main 都可出貨：等待兄弟的地方都有寫明的過渡做法（括號內）。依賴只朝前，無循環。

1. 各規格的 Phase 1（只加測試與 gate）全部平行；071 Phase 1 在 #716。
2. 平行、互不等待：071 Phase 2–3（封旁路、暫停區間、蓋章、單一入口；`CommitReceipt` 於 2026-11-15 改由 074 T023 實作；tier 照今天的 `classifyTier`）；072 Phase 2–3（登記表、純呈現的摺疊）；073 Phase 2–3（session 骨架與資源清單；`query-worker` 先是 no-op 資源）；074 Phase 2–4（讀取服務、移動讀取、`derived.db`；回執由 commit 原語直接產生、沒有過渡包裝（2026-11-15），資源先接 `ProjectRuntime.onStop`）；075 Phase 2（狀態模型進核心；071／073 尚未提供的事實缺席＝unknown）。
3. 072 Phase 4 與 071 的對應任務同 PR：072 T040＝071 T027（071 FR-113 由此生效）、T041／071 T015、T042／071 T010、T043／071 T024（已於 #800 完成）、T045 在 071 T037 之後（登記表存在後才有型別可套；071 T037 不等它）。需要第 2 步的 071 Phase 3。
4. 071 Phase 4（憑證與能力）→ 071 Phase 5（契約 1、存活、遺失帳本、第一次接受、`/api/whoami`；T051、T055 等 071 Q6 的答覆）。
5. 平行：073 Phase 4（設定層級、`machine.yaml`）；074 Phase 5（`intervals`、`cause_counts`、`gapOverlaps`；需要 072 Phase 2）；072 Phase 5 的 T051（`project_closed` 種類與過渡寫入點）→ 073 Phase 5（`lifecycle-records` 取代過渡寫入點）。072 T052 在 074 Phase 5 之後。
6. 平行：075 Phase 3–6（各畫面改讀同一份狀態；讀第 4 步的事實）；074 Phase 6（讀取模型、變更主題；`config` 主題由 073 T043 發出）。
7. 071 Phase 6（各來源換上契約 1），其中 071 T075 與 073 Phase 6（終端機綁定）配對。
8. 075 Phase 7（manifest v2；用 072 Phase 2 的 `validatePluginKind`）→ 072 Phase 6（匯出與外掛的表）。
9. 073 Phase 7（安裝帳本；T076 接 071 T041 的憑證檔）與 073 Phase 8（AI 同意；用 075 T021 的描述表；T084 與 075 T083 配對）→ 075 Phase 8（生命週期與動作；需要 071 Phase 4、073 Phase 7–8）；075 Phase 9（Processor；需要 071 Phase 3）。
10. 074 Phase 7（導覽堆疊與各頁篩選，取代 Spec 038 的共用篩選）。
11. 各規格的文件與驗收 Phase。

未併入任何一步、需要先補的：071 O18（`REDLOG_COMMAND_ID`、proxy userinfo）的 FR 與任務；hook 自我檢查 `detached` 在 071 信封中的欄位（075 決策表 F6 的輸入）。

2026-11-13 的裁定（DECISIONS §9）新增的跨規格配對，不改上面的步驟：072 T064–T066（bundle 附 `kinds.json` 與 `intervals.jsonl`）依賴 074 T056（第 5 步之後）與 077 的第 5 版 bundle（077 T040–T043），verifier 與共用向量在同一個 PR 或配對 PR（072 Q6）。

2026-11-13 深夜擁有者的優先順序（DECISIONS §12）：**071 擷取完整性 → 077 交付邊界 → 範圍版本與交付重新判定 → 匯入與匯出的操作體驗**。077 的不變條件 gate（077 T006–T009、T021、T022）只讀今天的寫入與出口路徑，不等任何一步，可與第 1 步平行；077 Phase 1 的其餘部分以過渡做法先行，查詢鍵與 `delivery_state` 投影等 074 第 5–6 步；範圍版本（077 Phase 10）排在 077 Phase 1–4 之後，其 T101 與 073 Phase 4（第 5 步）協調。


## 交付版本、驗收與主要追蹤

此表不從 spec 文件最近修改時間猜測「已實作版本」。未歸一的版本標為未彙整；具體候選以原 verification 為準。未經逐項對應，不宣告正式 Superseded。

| Spec | 已實作版本／候選 | 驗收與主要 Issue | 證據／承接關係 |
|---|---|---|---|
| 047 | 未彙整；依原紀錄，不推定未實作 | PARTIAL／NOT RUN：完整平台 gate 未齊；#226／434 | [verification](047-capture-setup-wizard/verification.md)；保留原契約 |
| 048 | 未彙整；依原紀錄，不推定未實作 | 待逐需求對帳；不新增 PASS；#317 | [spec](048-pane-target-derivation/spec.md)；062／064 部分承接；未正式取代 |
| 049 | 未彙整；依原紀錄，不推定未實作 | 待逐需求對帳；不新增 PASS；#435／298 | [spec](049-capture-settings-ia/spec.md)；062／064 部分承接；未正式取代 |
| 050 | 未彙整；依原紀錄，不推定未實作 | 待逐需求對帳；不新增 PASS；#435 | [spec](050-per-agent-capture-members/spec.md)；保留原契約 |
| 051 | 未彙整；依原紀錄，不推定未實作 | 待逐需求對帳；不新增 PASS；#435 | [spec](051-settings-scope-axis/spec.md)；062／064 部分承接；未正式取代 |
| 052 | 未彙整；依原紀錄，不推定未實作 | PARTIAL／NOT RUN：完整平台 gate 未齊；#288／296／226 | [verification](052-terminal-auto-capture/verification.md)；保留原契約 |
| 053 | 未彙整；依原紀錄，不推定未實作 | 待逐需求對帳；不新增 PASS；#317 | [spec](053-causal-graph-view/spec.md)；保留原契約 |
| 054 | 未彙整；依原紀錄，不推定未實作 | 待逐需求對帳；不新增 PASS；#317 | [spec](054-inspector-header-scopes/spec.md)；062／064 部分承接；未正式取代 |
| 055 | 未彙整；依原紀錄，不推定未實作 | 待逐需求對帳；不新增 PASS；#291 | [verification](055-terminal-session-rotation/verification.md)；保留原契約 |
| 056 | 未彙整；依原紀錄，不推定未實作 | PARTIAL／NOT RUN：完整平台 gate 未齊；#436／226 | [verification](056-filtered-evidence-export/verification.md)；保留原契約 |
| 057 | 未彙整；依原紀錄，不推定未實作 | 待逐需求對帳；不新增 PASS；#317 | [spec](057-ip-verdict-display/spec.md)；062／064 部分承接；未正式取代 |
| 058 | 未彙整；依原紀錄，不推定未實作 | 待逐需求對帳；不新增 PASS；#317 | [spec](058-ai-session-folding/spec.md)；062／064 部分承接；未正式取代 |
| 059 | 未彙整；依原紀錄，不推定未實作 | PARTIAL／NOT RUN：完整平台 gate 未齊；#434／289 | [verification](059-recording-first-setup/verification.md)；062／064 部分承接；未正式取代 |
| 060 | 未彙整；依原紀錄，不推定未實作 | PARTIAL／NOT RUN：完整平台 gate 未齊；#434／289／435 | [spec](060-capture-onboarding-clarity/spec.md)；062／064 部分承接；未正式取代 |
| 061 | 未彙整；依原紀錄，不推定未實作 | PARTIAL／NOT RUN：完整平台 gate 未齊；#317（062 T012） | [spec](061-capture-safe-updates/spec.md)；保留原契約 |
| 062 | 局部切片已到 ae0544b5；原生候選另綁版本 | PARTIAL／NOT RUN：完整平台 gate 未齊；#317／298／434／435／436 | [verification](062-recording-workflow-consolidation/verification.md)；保留原契約 |
| 063 | 局部切片已到 ae0544b5；原生候選另綁版本 | PARTIAL／NOT RUN：完整平台 gate 未齊；#290／291／296 | [verification](063-long-recording-segments/verification.md)；保留原契約 |
| 064 | 局部切片已到 ae0544b5；原生候選另綁版本 | PARTIAL／NOT RUN：完整平台 gate 未齊；#317／291／436／457 | [verification](064-recording-first-workspace/verification.md)；保留原契約 |

001–046 的已交付版本與驗收依各 feature 原 verification（索引正式狀態表），不從後來的 code snapshot 批次回填。

## 早期規格（001–046）

以下已 Verified 或 Withdrawn，保留原 verification；後續缺陷回原契約修復，不把所有舊規格重新排程。020 report mode、041 session target binding 已撤回，分別不是待做功能；041 的後續設計見 048。

| Spec | 正式狀態 |
|---|---|
| [001 Trustworthy Export Preview and Execution](001-export-plan-consistency/spec.md) | Verified |
| [002 Scope and Spool Isolation](002-scope-and-spool-isolation/spec.md) | Verified |
| [003 Canonical In-Process Event Ingest](003-canonical-event-ingest/spec.md) | Verified |
| [004 Usable External-Shell Output Capture](004-external-shell-output/spec.md) | Verified |
| [005 Shell Adapter Boundaries](005-shell-adapter-boundaries/spec.md) | Verified |
| [006 Pre-release Contract Reset](006-pre-release-contract-reset/spec.md) | Verified |
| [007 Shared Event Filter](007-shared-event-filter/spec.md) | Verified |
| [008 Search Result Integrity](008-search-result-integrity/spec.md) | Verified |
| [009 Transcript Completeness](009-transcript-completeness/spec.md) | Verified |
| [010 HTTP Flow Query](010-http-flow-query/spec.md) | Verified |
| [011 Loot Projection Completeness](011-loot-projection-completeness/spec.md) | Verified |
| [012 Terminal Resize Fidelity](012-terminal-resize-fidelity/spec.md) | Verified |
| [013 HTTP Body Search](013-http-body-search/spec.md) | Verified |
| [014 Event Causal Chain](014-event-causal-chain/spec.md) | Verified |
| [015 Active Target Context](015-active-target-context/spec.md) | Verified |
| [016 Command Artifact Linking](016-command-artifact-linking/spec.md) | Verified |
| [017 Shared Event Query Language](017-shared-event-query-language/spec.md) | Verified |
| [018 Search on the Shared Query Contract](018-search-query-migration/spec.md) | Verified |
| [019 Managed HTTP Capture](019-managed-http-capture/spec.md) | Verified |
| [020 Report Mode (withdrawn)](020-report-mode/spec.md) | Withdrawn |
| [021 Personal Traffic Visibility](021-personal-traffic-visibility/spec.md) | Verified |
| [022 Explicit External Session Recording](022-external-session-recorder/spec.md) | Verified |
| [023 One Scope Classifier](023-one-scope-classifier/spec.md) | Verified |
| [024 Alerts Without Correlation](024-alert-without-correlation/spec.md) | Verified |
| [025 One Secret Pattern Table](025-one-secret-pattern-table/spec.md) | Verified |
| [026 Every Search on the Query Contract](026-every-search-on-the-contract/spec.md) | Verified |
| [027 Remove the Plugin Code Host](027-remove-plugin-code-host/spec.md) | Verified |
| [028 One Retention Model](028-one-retention-model/spec.md) | Verified |
| [029 Tailer Naming](029-tailer-naming/spec.md) | Verified |
| [030 Architecture Gate — Every Export Reachable](030-architecture-gate/spec.md) | Verified |
| [031 Loot Detection Correctness](031-loot-correctness/spec.md) | Verified |
| [032 Loot Rule Switches](032-loot-rule-switches/spec.md) | Verified |
| [033 Loot Rule Time Bound](033-loot-regex-time-bound/spec.md) | Verified |
| [034 Settings Search, Type Names, Clock Meaning](034-operator-words/spec.md) | Verified |
| [035 Capture Packs — Essential Capture Built In, the Rest as Packs](035-capture-packs/spec.md) | Verified |
| [036 Install and Upgrade Readiness](036-install-and-upgrade-readiness/spec.md) | Verified |
| [037 First-Engagement Onboarding](037-first-engagement-onboarding/spec.md) | Verified |
| [038 Timeline on the Shared Filter](038-timeline-shared-filter/spec.md) | Verified |
| [039 Capture Verification Contract](039-capture-verification/spec.md) | Verified |
| [040 Export Attachment Selection](040-export-attachment-selection/spec.md) | Verified |
| [041 Session Target Binding (withdrawn)](041-session-target-binding/spec.md) | Withdrawn |
| [042 Shell Output Canary](042-shell-output-canary/spec.md) | Verified |
| [043 Local Evidence Files](043-local-evidence-files/spec.md) | Verified |
| [044 Transcript Step Picks](044-transcript-step-picks/spec.md) | Verified |
| [045 Capture Browser Silence](045-capture-browser-silence/spec.md) | Verified |
| [046 UI/UX Audit Remediation](046-uiux-audit-remediation/spec.md) | Verified |

## 檔案放置

- feature 目錄固定 `NNN-slug/`，不移到新分類資料夾；編號與腳本／Git 歷史保持穩定。
- 單一 feature 的合約、checklist、實測與 evidence 留在該目錄；跨 feature 的當次紀錄放 [docs/records](../docs/records/README.md)。
- 既有 spec 已能承接的差額追加原 tasks／verification，不因每次審查另建編號。
- 本索引只管導覽與正式狀態快照；執行明細以各目錄為準。狀態變更時同步此表，不在本表再抄一份所有 task checkboxes。
