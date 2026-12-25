# Architecture

> **狀態**：current  
> **範圍**：程式／檔案架構、責任與查找方式  
> **最後核對**：2026-12-25 於 `main@b89049cc` 核對：本頁點名的路徑都存在；§1 IPC 與 bridge、§3 資料表、§4 來源、§5b 專案檔案的生命週期、§7 交付、「會咬人的地方」的 TDZ 與守衛測試清單，逐項對照程式。其餘責任敘述沿用 2026-10-30（`ae0544b5`）的寫法，本次未逐句重新核對。2026-12-26 合併 `main@ca3fc180` 時補核對 `event_pins` 列、query worker 的查詢種類與規格 080 的原始副本匯出

本頁描述目前責任與檔案位置，feature 完成度見 [Spec 索引](../specs/README.md)，後續順序見 [工作計畫](WORK-PLAN.md)。不以檔案行數、資料夾數量或舊版本能力宣告取代契約與驗收。

## 1. Process / layer model

```text
renderer（React 19；主視窗／HUD）
  ↓ window.redlog.*
preload（contextBridge；明確暴露可用操作）
  ↓ Electron IPC
main（App／專案生命週期、視窗、原生能力、services 與 IPC 接線）
  ↓ 核心 Interface／注入的協作者
core（ingest、資料庫、證據鏈、query、content、export 與領域政策）
  ↑ REST／hook／選配來源送入同一 ingest
hooks、CLI、bundled producers、optional AI integrations
```

- [src/main/index.ts](../src/main/index.ts) 是 composition root，不註冊 IPC：每個 `ipcMain.handle`／`ipcMain.on` 都在 [src/main/ipc/](../src/main/ipc/) 的 20 個 `register*Ipc` 模組裡，index.ts 只呼叫各模組的 `register*Ipc` 並傳入它們需要的狀態（#197）。新增 handler 放進對應模組或新模組；[test/main-ipc-modules.test.ts](../test/main-ipc-modules.test.ts) 擋下直接寫在 index.ts 的 handler。
- 屬於開著的專案的 handler 經 [ipc/handle.ts](../src/main/ipc/handle.ts) 的 `handle` 包裝（#219）：先查專案、再驗參數、await 之後再比一次專案；專案已換時一律回 `PROJECT_CHANGED`（[core/ipc-outcome.ts](../src/core/ipc-outcome.ts)），回傳型別寫成 `R | ProjectChanged`。
- [src/preload/](../src/preload/) 形成 renderer 的 Interface：唯一的契約檔是 [api-contract.ts](../src/preload/api-contract.ts)（#167）。preload 以 `const api: RedLogAPI` 建 bridge，tsc 雙向比對；renderer 的 `Window.redlog` 與 main 共用的型別都從這一檔 import；[test/bridge-contract.test.ts](../test/bridge-contract.test.ts) 守住這個結構。main 的 `ipcMain.handle` 回傳值仍未對契約檢查。新增 IPC 要同步其契約與測試。
- [src/core/](../src/core/) 保留不依賴 Electron 的領域行為；平台能力由 main 注入。renderer 可用純資料契約，不能從閱讀面直接取得 Node／檔案系統能力。
- 原生 capture implementations 位於 main services／hooks；多個 Adapter 沿現有 seam 接入，不能每來源複製 ingest／pause／export 政策。

## 2. Startup order

### App level (`src/main/index.ts`)

App 初始化註冊 protocol／視窗／tray／IPC，管理 API server 與來源生命周期；啟動 App、開專案、來源 Running、收到實際證據是不同狀態。精確註冊與先後以 composition root 為準，本頁不保存易漂移的行號或 namespace 數量。

### Project level (`startProject()`)

1. 先讀取並準備候選專案設定；此步失敗仍保留舊專案。
2. 已有 active project 時執行 `stopProject()`，再初始化候選 DB。
3. 設定 active project，初始化來源／監視器、政策、恢復及查詢資源；同步初始化成功後才發布 spool identity。
4. 任一步初始化失敗，盡力完成全部 cleanup 並保留原錯誤；不可留下 API、spool 或 renderer 的假 active 狀態。

`stopProject()` 撤銷 API／spool binding，停止各來源、timer、索引及讀取資源；terminal recording 在 DB 關閉前 detach，shell 可以存活但不能繼續寫進舊專案。不是「關專案必定殺死所有 terminal」。

對應驗證：[project-open rollback E2E](../e2e/project-open-rollback.spec.ts)、[terminal rotation E2E](../e2e/terminal-session-rotation.spec.ts)。

## 3. Data model

每個專案使用 `timeline.db`（WAL）；[db/index.ts](../src/core/db/index.ts) 管 schema、主連線與唯讀連線，關閉或開啟失敗時撤銷專案連線身分。

| 資料 | 責任 |
|---|---|
| `events` | append-only、hash chain 的證據事件；不改歷史 hash inputs |
| `events_logged` | 較高流量的 logged tier，與 chained tier 一起納入查詢／固定選取；不能假裝每列都上鏈 |
| `operators`／`chain_anchors` | 操作者公開驗證資料與證據鏈錨定；token 不放交付公開欄位 |
| `operator_keys` | 每個操作者的簽章金鑰期間，是鏈上 `system:signing_key_added` 列的快取；與鏈不一致時驗證失敗（[signer-keys.ts](../src/core/signer-keys.ts)，規格 073 FR-039） |
| `intervals` | 由 [kinds/intervals.ts](../src/core/kinds/intervals.ts) 的宣告配對出的區間投影（指令、AI 工具呼叫、終端與 AI session、HTTP flow）；可由事件重建，不是證據（[projections/intervals.ts](../src/core/projections/intervals.ts)，規格 072） |
| `delivery_replacements` | 操作者的手動替代值，每個出口在現行規則之前套用；由已退役的 `sanitize` 留下的表在開啟專案時複製過來（規格 077 T055）。交付與否不在側表：由鏈上的 `system:delivery_mark` 決定（規格 077；`do_not_export` 側表已於切片 D7b 刪除） |
| `event_notes` | 可編輯的私有註記，不能與原始 Event 混為同一證據承諾 |
| `cast_files`、`body_index_meta`、`body_event_refs` | 錄影與 HTTP body 的索引；可重建，不是證據 |
| `event_pins` | 證據籃的釘選，本機私有、不在鏈上；匯出只透過 `picked` 子集取用，仍經 `deliver()` 判定；唯讀專案不能修改 |
| cast／HTTP body／AI raw／手動附件 | 檔案內容及事件參照；原始 bytes、版本、hash 與可讀投影分開 |

Scope 版本存在鏈上：有效範圍每次改變，鏈上的 `system:config_changed` 列帶 `scope.effective: {from, to}` 與 `basis`（`saved` 或 `observed`）（[scope-version.ts](../src/core/scope-version.ts)，規格 077 FR-115）。交付時每筆事件依它當時有效的版本判斷（[delivery/scope-history.ts](../src/core/delivery/scope-history.ts)，FR-117），manifest 寫出採用的版本（FR-116）。

### Migration strategy

沿既有 idempotent DDL、欄位探測與 append-only 檢查；不為搬目錄重建資料庫或回填原始事件內容。saved-content partial indexes 由 SQLite 維護，協助排除沒有內容來源的 rows；索引不是另一份證據。

### Event envelope

固定欄位保存專案／操作者／來源／時間等身分；語意在 `data`。來源配對與 `_causes` 不得退化成同 PID、文字或 host 就當作同一操作。領域契約見 [target identity](domain/SPEC-target-identity.md)、[query semantics](domain/SPEC-search-query-semantics.md)。

### Activity query projection (Spec 064)

[activity-projection.ts](../src/core/activity-projection.ts) 與 [db/activity-queries.ts](../src/core/db/activity-queries.ts) 衍生操作身分／分組／背景，不改 Events。匹配事件與脈絡分開、先定群組再分頁；來源 namespace、project、provider 與 snapshot 是查詢正確性的一部分。

[content-contract.ts](../src/core/content-contract.ts) 定義 ContentRef 與有界 Read／Find；[evidence-content.ts](../src/core/evidence-content.ts) 核對 project、Event、field 與來源版本，[body-source.ts](../src/core/body-source.ts) 讀回已保存內容。capture partial、來源 availability 與讀取 hasMore 是三個軸。HTTP／Shell refs 使用既有 [EventContentReader](../src/renderer/src/components/EventContentReader.tsx)，不能恢復整檔讀入 renderer 的平行路徑。

Spec 064 整體仍 Draft；Activity 局部存在不代表所有 Reader、座標與五入口導覽已達 parity。

## 4. Capture pipeline

```text
外部 producer → REST auth／專案 gate ┐
                                   ├→ ingest → insertEvent → publish → UI／衍生資料
main 內的 producer ─────────────────┘
```

[ingest.ts](../src/core/ingest.ts) 管 pause、來源／因果、enrichment、redaction spans、保存及 publish 的共通順序。[db/event-write.ts](../src/core/db/event-write.ts) 管底層寫入，不能繞過共通政策來建立第二個正式 producer 路徑。

### Sources

| 路徑 | 實作位置／重要限制 |
|---|---|
| 外部 Bash／Zsh／PowerShell | [hooks/](../hooks/)、[shell catalog](../src/core/shell-catalog.ts)、[hooks manager](../src/core/hooks-manager.ts)；接入、command proof、output proof 與來源存活分開，不再宣稱 hook 一律沒有輸出 |
| 外部 relay／顯式 session | `hooks/redlog-relay.py` 與既有 session 路徑；專案身分、spool、pause、輸出邊界不由 UI 推測 |
| 內建 terminal | [terminal-manager.ts](../src/main/terminal-manager.ts)；PTY、cast、session rotation，作外部終端以外的備用入口 |
| HTTP／HTTPS／WS／TCP | [managed-http-proxy.ts](../src/main/services/managed-http-proxy.ts)、`hooks/mitmproxy-addon.py`；只宣稱實際經過來源的覆蓋，不等於全系統網路 |
| HTTP 驗證歷史 | [http-verification-evidence.ts](../src/core/http-verification-evidence.ts)、[http-verification-history.ts](../src/main/services/http-verification-history.ts)；專案本地有界歷史，不用 UA 當穩定 client 身分，也不從歷史恢復目前 CA trust |
| 截圖、檔案／程序／連線 | main services 與 IPC；選用能力、讀取權限、觀測資訊與已保存原件分開 |
| 終端所在的 tmux pane | shell hook 記下 `$TMUX_PANE`（#232；renderer 端讀法見 [tmuxPane.ts](../src/renderer/src/lib/tmuxPane.ts)） |
| 容器內的 shell | 經容器共享目錄寫 spool（#252）；hook 每筆事件讀 `~/.redlog/active-identity.json`（[active-identity.ts](../src/core/active-identity.ts)）取專案與操作者。設定見 [Container capture](container-capture.md) |
| Burp Suite／Caido 在前 | 操作者把 Burp／Caido 的 upstream 指向 RedLog 的代理；串接檢查送一個驗證請求到操作者的本機 listener，只有 RedLog 自己的 addon 回報同一個 nonce 才算通（[upstream-chain.ts](../src/core/upstream-chain.ts)、[upstream-chain-check.ts](../src/main/services/upstream-chain-check.ts)，#264）。Burp／Caido 的 scope 檔可預覽後匯入，只收 RedLog matcher 能完全對應的規則，其餘列為拒收（[scope-import.ts](../src/core/scope-import.ts)，#185、#262） |
| 掃描輸出檔 | Nmap XML、ffuf JSON、nuclei JSONL 附件讀成事實列，在時間軸 Inspector 顯示（[scan-preview.ts](../src/core/scan-preview.ts)，#238、#239） |
| AI | optional packages → tailer host，見下一節；必須明確選用及有專案授權 |

通道（`ssh -L/-R/-D`、`chisel`、`ligolo-ng`、`socat`、`sshuttle`）不另存事件：[tunnel-command.ts](../src/core/tunnel-command.ts) 從已記錄的指令列讀出工具、方向與端點，時間軸畫成通道區間（#243），HUD 與儀表板的中繼節點也從指令列讀（[active-pivots.ts](../src/main/active-pivots.ts)，#247）。ingest 不再寫 `pivot` 列（#249），pivot-detector 已刪（#253）；舊專案的 `pivot` 列仍在時間軸顯示。只說操作者執行了什麼，不說通道是否承載流量。

來源 lifecycle 的唯一語意見 [capture-source-lifecycle](domain/SPEC-capture-source-lifecycle.md)；沉默不當失敗，來源恢復不抹掉歷史缺口。支援平台與實測限制見各 spec／[packaged smoke](PACKAGED-SMOKE.md)，不在此抄一份綠燈矩陣。

### 熱路徑與冷路徑（2026-12-25 原則）

新的擷取、索引與彙總工作一律分成兩段。這是後續工作（#25、#19／#23、#177 的被動環境偵測）的設計原則，不表示現有程式都已符合；不符合的地方在各自的 issue 處理。#179 Phase 2/3（`ProjectSession` 全面改寫、`src/core/` 搬目錄、單一 `events` 表、`redlogd`）、MCP server 與 OTLP 接收器暫緩到 v1.0 之後；外掛 registry 與更新器不做（[總待辦 §三](records/2026-12-24/MASTER-BACKLOG.md)）。

**熱路徑**：事件發生當下執行，以毫秒計，不得阻塞 producer 或 UI。只做下列幾件事：

- 寫入不可變的原件：hook 在本機以非阻塞方式寫 spool，單次低於 10 ms；HTTP 的 raw flow；AI tailer 以增量方式寫 sidecar，守住 Pause 邊界，斷電時不丟已寫的部分。
- 即時的範圍外告警。
- 寫入前的秘密遮罩。

**冷路徑**：在 worker 中執行，定期、分片、閒置時或按需觸發，不在 main process 或 renderer 主執行緒做。包括：

- 重建索引：FTS5、HTTP body、cast。
- 深層 loot 掃描。
- Activity 與 tunnel 區間的彙總。
- 30 天到期的 logged 列清理，以及 REINDEX。

**前端**：高頻事件流（例如 ffuf、nuclei 產生的大量列）以 250–500 ms 為一批合併渲染，不逐筆觸發 render。preload 的 [live-batch.ts](../src/preload/live-batch.ts) 讓所有 `events.onNewBatch` 訂閱共用一個監聽：安靜後的第一批立即送出，之後 250 ms 內到的合併為一批。

判斷一項工作屬於哪一段：不做就會失去證據或讓秘密落地的，屬於熱路徑；可以事後從原件重算的，屬於冷路徑。

## 5. Tailer host (AI agent capture)

[tailer-host.ts](../src/main/services/tailer-host.ts) 管來源讀取與保存，Adapter 管 provider 格式；選配整合位於 [optional-plugins/claude-code/](../optional-plugins/claude-code/) 與 [optional-plugins/codex/](../optional-plugins/codex/)。目前出貨選配僅這兩個，不恢復已移除的 OpenCode parser。

Claude Code 的 cause bridge（預設關閉，[agent-cause-bridge.ts](../src/core/agent-cause-bridge.ts)，#272）在 Claude Code 的 Bash 工具呼叫前後執行 `hooks/redlog-agent-cause.sh`，把 `tool_use_id` 匯出成 `REDLOG_CAUSE_ID`，shell producer 記為 `agent_cause`，讓那次呼叫跑出的指令連回呼叫。只支援 Claude Code，不支援 Windows。tailer host 也記下 subagent 的來源（#235）。

本機安裝、專案啟用與原始檔讀取授權分開；無有效 receipt／路徑不得因開設定就開始擷取。來源版本、snapshot／確認前綴、pause、自身專案排除與 redaction 要留在既有 host／policy。raw JSONL 與解析後事件是不同載體；匯出預設不等於交付 raw 對話。

## 5b. 專案檔案的生命週期（規格 073）

| 動作 | 位置 | 要點 |
|---|---|---|
| 開啟時檢查 | [db/integrity.ts](../src/core/db/integrity.ts)、[integrity-worker.ts](../src/main/services/integrity-worker.ts)、[integrity-service.ts](../src/main/services/integrity-service.ts) | 每次開啟先在 worker 以唯讀連線跑 `PRAGMA quick_check`（#261、#267）；通過前不讀寫資料庫，也不啟動 API、hook 與擷取。唯一的原地修改是問題全在索引時的 REINDEX，記進 `integrity-log.jsonl`。其他損壞拒絕開啟 |
| 復原到複本 | [project-recover.ts](../src/core/project-recover.ts) | 只讀原檔；能讀的列寫進新資料夾的新 `timeline.db`，保留 rowid，報告逐表的保留數、讀不到的 rowid 與鏈的斷點；輸出是備份格式，用「從備份還原」開 |
| 封存 | [project-archive.ts](../src/core/project-archive.ts) | 專案資料夾裡的標記檔決定是否封存，封存的專案唯讀開啟；不寫鏈（#255） |
| 備份與還原 | [project-backup.ts](../src/core/project-backup.ts) | 只在專案關閉時備份：資料庫的一致複本、其他檔案與含 SHA-256 的 manifest，不含簽章金鑰與 API token。還原先驗 manifest、每個 hash 與空間，寫到新資料夾，不覆蓋既有專案（#258） |
| 金鑰歷史 | [signer-keys.ts](../src/core/signer-keys.ts)、[signing-key-change.ts](../src/core/signing-key-change.ts) | 在另一台電腦還原時加入新金鑰：鏈上一列 `system:signing_key_added`，由新金鑰簽、指名舊金鑰；所有驗證器（含 `tools/redlog-verify.py`）沿鏈換金鑰（#260） |

## 6. Evidence chain

[證據模型](audit-trail.md) 與 [evidence-chain.ts](../src/core/evidence-chain.ts) 描述 chained Events、簽章與錨定。完整鏈驗證、抽樣與錨定有不同保證；logged tier、UI 推導不能被稱作原始 chained Events。

原始 bytes 的完整性與經清洗 projection 的交付完整性分開。hash 能驗成品未變，不自行證明投影等於原始事件；轉換與排除需有 provenance 與 manifest 說明。

## 7. Export & delivery

交付判斷在 [core/delivery/](../src/core/delivery/)（規格 077）：每列依操作者的標記，標記沒說時依匯出凍結的 scope，得出交付、保留或詢問（[state.ts](../src/core/delivery/state.ts)）；操作者的替代值在 `delivery_replacements`。舊的 `sanitize` 路由、CLI 指令與寫表已退場（#241），舊值在開專案時遷入（#240）。證據包預設寫 v5（`BUNDLE_VERSION = 5`，[evidence-rules.ts](../src/core/evidence-rules.ts)，#218），v4 保留為 legacy；App 內驗證器與 Python 驗證器都讀 v5。

[export-plan.ts](../src/core/export-plan.ts) 與 [data-export IPC](../src/main/ipc/data-export.ts) 管核准的固定集合、政策與附件；preview 和 execute 沿同一計畫。來源變更／缺失或政策改變不能靜默產生不同成品。格式 writer 各有能力，不創建前端另一套統計。

Bundle／HAR 是主要交付入口，其他格式收在〈其他格式〉（#149）。匯出與大型讀取在 worker 執行：[export-runner.ts](../src/main/services/export-runner.ts)／`export-worker.ts`；[query-service.ts](../src/main/services/query-service.ts)／`query-worker.ts` 承接目標彙總、瀏覽器自身 host，以及活動紀錄的分頁、群組成員與符合的 id（[query-protocol.ts](../src/main/services/query-protocol.ts)，#19）。AI 原始副本預設不進任何匯出；只有經遮蔽後的預覽、再由操作者對這一份匯出在鏈上核准（規格 080，#271），才隨整個專案的 v5 計畫匯出帶出（[bundle-export.ts](../src/core/bundle-export.ts)）。operator PII 清洗不等於秘密偵測，Bundle／HAR 不支援的政策要明確拒絕。原始附件不做內容層 scope／PII 清洗；cast 可僅複製核准 byte prefix，不能宣稱完整原檔或自行改寫內容。

選取契約見 [export-event-selection](domain/SPEC-export-event-selection.md)；產物／manifest／離線 verifier 及 restart 由 [packaged smoke](PACKAGED-SMOKE.md) 依實際格式驗證。

## 8. Plugin system

[core/plugins/](../src/core/plugins/) 管 manifest、啟用與貢獻；[plugins/](../plugins/) 放 bundled 宣告／producer；[optional-plugins/](../optional-plugins/) 放明確選用的 AI 整合。

受信任的 bundled tailer 與宣告式 contribution 有不同執行風險；不新增任意第三方 code host、商城或平行設定工作流。詳見 [plugin development](plugin-development.md)；舊 design 提案的能力清單不能取代當前 manifest 契約。

REST 的每條路由在 [api-server.ts](../src/core/api-server.ts) 的路由表寫明一個 capability（`public`、`append`、`read`、`export` 等），由同一處檢查（規格 071 T042，#256；[test/route-capabilities.test.ts](../test/route-capabilities.test.ts)）。外部來源的憑證是每個來源一份、整台機器共用的 `~/.redlog/credentials/<source>.cred`，receiver 只存 registry 與 secret 的 SHA-256（[credentials.ts](../src/core/credentials.ts)，#254）。

## 9. IPC conventions

- renderer 經 preload 呼叫 main；`invoke`／`handle` 管 request-response，訂閱回傳 unsubscribe；專案切換與過時回覆不得沿用舊資料身分。
- handlers 已按行為拆於 [main/ipc/](../src/main/ipc/)；`index.ts` 負責依賴注入與剩餘接線，不能為分類造沒有行為的轉送層。
- 大內容用 versioned bounded content Interface，不以「詳情」操作整檔傳輸。
- loading、empty、failed、unknown、stale 分開；來源失敗保留 query／已讀內容，重試不自動重播破壞性操作。
- E2E-only 能力依既有 `REDLOG_E2E` gate，不當作正式模式或原生權限驗收。

## 10. Repository layout and placement

| 路徑 | 放什麼／不放什麼 |
|---|---|
| `src/core/`、`db/`、`query/`、`alert/`、`plugins/` | 領域 Module、純契約、持久化與查詢；不引入 Electron 來方便 UI |
| `src/main/`、`ipc/`、`services/`（含 `services/producers/`） | Electron／OS Adapter、生命週期與 seam 接線；不複製 core 政策 |
| `src/preload/` | renderer 可呼叫的明確 Interface；同步型別與授權／錯誤語意 |
| `src/renderer/src/components/`、`hooks/`、`lib/`、`i18n/`、`styles/` | 既有閱讀／設定／操作、純投影與兩語系；沿用 controls／tokens |
| `hooks/`、`shell/`、`cli/` | 外部接入、傳輸、工具入口；不另存一套 project identity 或 pause 契約 |
| `plugins/`、`optional-plugins/`、`resources/` | bundled 貢獻、選配整合與打包靜態資源；runtime 可變設定不寫回這裡 |
| `test/`、`e2e/`、`scripts/`、`tools/` | 行為測試、實際 App 任務、工程 gate、離線 verifier；沿用 fixture 與測試選取，不按新文件分類搬測試 |
| `specs/NNN-slug/` | feature spec／plan／tasks／verification；穩定編號，不搬到 active／done 子目錄 |
| `docs/`、`design/`、`domain/`、`research/`、`records/`、`archive/` | 長期入口／標準、現行設計、領域契約、研究筆記、日期證據、過期提案；見 [文件入口](README.md) |
| `design/`、`examples/` | 設計來源、可維護的公開範例；不是執行紀錄 |
| `prototypes/` | 靜態 HTML 參考原型（`app-reference/`、`stitch/`）；不是產品來源，也不代表已實作 |
| `.specify/` | Spec Kit 範本、腳本與 [constitution](../.specify/memory/constitution.md)；feature 文件仍放 `specs/` |
| `out/`、`dist/`、`test-results/` 等生成輸出 | build／候選／測試 artifacts；不當作來源或搬入 docs，依 `.gitignore` 管理 |

本次實際調整的是文件入口與日期紀錄。產品來源保留原位置：只有觀測到同一知識跨多個呼叫點漂移，或兩個真實 Adapter 需要同一 Interface，才在相關 feature 批次調整 seam／Module。先畫責任與測試面，再做必要搬移；不按行數拆檔、不新增泛用 `common/`／barrel 只為讓目錄看起來整齊。

## 這個 codebase 會咬人的地方

> 原載於 2026-09 交接文件（已歸檔），仍然有效。

接手前讀完這一節，可以省下我這輪踩過的每一個坑。

### SQLite 原生模組的載入

`better-sqlite3` 依平台與架構載入 Node-API 10 預編譯檔，Vitest 與 Electron 共用同一個檔案。
`requires('better-sqlite3')` 會用 `new Database(':memory:')` 實際載入 binding，因為套件會延遲到開啟資料庫時才載入。

### TDZ：只在打包後才出現的崩潰

React hook 的 dep array 在 render 時求值。一個 hook 若引用**宣告在它下面**的 `const`，在
esbuild 打包後會是 temporal-dead-zone 崩潰——而 **vitest 看不到**，因為它是逐檔轉譯原始碼。

這個 codebase 已經被咬過**三次**（`TargetView` 的 listNav、`Timeline` 的 `collapsedBands`、
`App` 的 visibility memo）。相關檔案裡都寫了契約註解，照著擺。#198–#227 把 Timeline 的狀態搬出
`Timeline.tsx`（view store [timelineViewStore.ts](../src/renderer/src/lib/timelineViewStore.ts)、
`timelineFocusChainStore.ts`、`timelineQueryMatchStore.ts`，以及 `hooks/useTimeline*`、`useMarkerWords`、
`useLaneRows` 等 hook，元件在 `components/timeline/`），順序規則跟著變成：`Timeline.tsx` 裡 `useMarkerWords`
之前的程式不得引用 `foldById` 或 `titleOf`；view store 的載入在 `projectIdForKeys` 宣告之後。
`App.tsx` 的 visibility 現在是 [useVisibility](../src/renderer/src/hooks/useVisibility.ts) hook。

**e2e 是唯一的守衛。** 動過 Timeline.tsx 或 App.tsx 的 hook 順序就跑 `npm run build && npm run e2e`。

### 兩層事件表

`events`（上鏈）與 `events_logged`（支撐證據，30 天後清）。`classifyTier` 決定去哪一張，
未列出的 pair 預設 chained。**任何 join 或聚合都必須考慮兩張表**——語料大半在 logged 層
（所有 HTTP、DNS、browser console、agent thinking）。

已知的例外：原本只查 `events` 的 `searchEvents` 已不存在；`/api/events/search` 改用 `parseQuery` 與 [`executeEventQuery`](../src/core/db/event-queries.ts)（Spec 026）。兩表是否都涵蓋，以該檔為準（2026-11-11 補記）。

### 腳本化編輯要 assert

我這輪犯過一次：一個 `s.replace(old, new)` 的錨點不符、靜默跳過，害 `scopeSignalFor` 的 import
沒落地。dispatch 在 insert 之前，所以**任何帶目標的 shell POST 都會 500,連事件都沒寫進去**——
擷取靜默停掉，三個 commit 後才被 e2e 抓到。

現在有 typecheck 會接住這一類。但仍然：批次編輯後，grep 一下該編輯應該引入的識別字。

### 不要對正在編輯的檔案下 `git checkout --`

它會還原到 HEAD，包含未提交的工作。我用它撤銷一行故意改壞的測試，連帶清掉了同一個檔案裡
一小時的改動。

### 從原始碼解析的守衛測試

這個 repo 有一批測試是讀 `.ts` 原始碼、用 regex 斷言規則的（`design-tokens`、`lane-colours`、
`buttons`、`truncation`、`danger-not-on-numbers`、`list-keyboard`、`i18n-keys`、
`housekeeping-parity`、`redaction-boundary`、`typecheck-guard`）。改 UI 前先看它們要什麼。

兩個容易忘的：**截斷的 span 一定要有 `title`**；**危險紅絕不出現在數字上**（`tabular-nums` 與
danger 類名不能出現在同一個 className）。

### i18n 掃描器看不到動態鍵

`test/i18n-keys.test.ts` 只掃字面 `t('a.b')`。用變數組出來的鍵它看不到——`sidebar.http_history`
就是這樣漏掉的，那個鍵兩本語言檔都沒有，直接把鍵名印給操作員。

掃描器現在也認 `reasonKey: 'a.b'` 字面值。再有這種模式，記得一起加進去。

---
