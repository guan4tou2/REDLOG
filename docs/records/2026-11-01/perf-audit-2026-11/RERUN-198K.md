# 在 Windows 筆電上重跑 198k 量測

> **狀態**：操作步驟 — 2026-12-02 寫於 `main@67878112` 合併進本分支之後  
> **對象**：[PERF-660-WINDOWS-198K](../../2026-11-13/PERF-660-WINDOWS-198K.md) 的同一台筆電、同一種專案  
> **目的**：取得現在這個版本的數字，與原基準、`72796837` 兩欄並列

全部在 PowerShell 裡、在 repo 根目錄執行。機器時間約 40–60 分鐘；量測期間不要操作那台電腦。

## 這份步驟查過什麼、沒查過什麼

- `measure-app.mjs` 用到的每個選擇器與 preload 方法，都對照過現在的 renderer 與 preload，還在。搜尋頁那一段的步驟與 CI 上通過的 `e2e/evidence-views.spec.ts` 相同，所以上次標為 NOT RUN 的搜尋量測這次應該量得到。
- 對照時改了一處：專案列在 `dfeea6e5`（2026-11-18）之後又是單擊就開啟，腳本原本用雙擊，已改回單擊。雙擊的第二下會被 `ProjectPicker.tsx` 的 `openPending` 擋掉，所以舊寫法不會把專案開兩次；改它是為了讓腳本與現在的介面一致。
- **`measure-app.mjs` 沒有在這個版本上實際啟動過。** 這次重跑是它在 Electron 45 上的第一次執行。任何一步逾時，把終端機印出的那幾行原樣傳回來，上面有卡住的選擇器。
- `run.mjs` 原本 import 的 `esbuild` 已經不在相依套件裡，本分支改成用 repo 自己建置用的 Vite 打包；`seed-project.ts` 改成符合現在的 ingest API。兩者在 macOS、Node 24 上用 20 個循環的小專案跑過（`rows` 模式 221 列、`full` 模式 251 列，兩支 bench 與 `--prof` 的來源對應都正常），沒有在 Windows 或 Node 22 上跑過。
- `bench-ingest.ts`、`bench-event-delivery.ts` 已經過時，不在這次範圍，不要跑。

## 0. 準備

```powershell
git fetch origin
git checkout perf/660-windows-198k
git pull --ff-only
npm install --no-audit --no-fund
npm run build
```

記下環境，連同結果一起傳回：

```powershell
git rev-parse --short HEAD
node -v
(Get-CimInstance Win32_OperatingSystem).BuildNumber
```

另外請寫明：接電源或電池、Defender 即時保護開或關（上次是開）、量測時有沒有其他程式在跑。

接下來幾段共用這三個變數。`$H` 是量測專用的家目錄，不是你平常的 `~`：

```powershell
$D   = "docs\records\2026-11-01\perf-audit-2026-11"
$H   = "C:\perf\redlog-home"
$OUT = "C:\perf\out-2026-12"
```

## 1. 專案

**上次的家目錄還在的話**（裡面有 `.redlog\projects\<id>\timeline.db`，約 600 MB）：把 `$H` 指到它，直接跳到第 2 節。新版本第一次開舊專案會升級資料庫，那一次的開啟時間不能與之後的比；第 2 節第一輪的結果照樣留著，但標成「升級後第一次」。

**不在的話**，重新建立並植入（植入約需數分鐘）：

```powershell
node $D\measure-app.mjs create $H perf198k
```

它會印出一行 JSON，裡面的 `projectDir` 就是專案資料夾。如果這一步有錯但 `$H\.redlog\projects\` 底下已經出現一個資料夾，那個資料夾就是 `projectDir`。

```powershell
$P = "<上一步印出的 projectDir>"
$env:PERF_HOME = $H
node $D\run.mjs seed-project.ts -- $P 18000
Remove-Item Env:PERF_HOME
```

最後一行應該是 `"done":true`、`"rows":198360`，`counts` 裡 logged 108000、chained 約 90,36x（上次是 90,367；差個位數是 App 自己寫的系統列）。數字差很多就先停下來把輸出傳回。

## 2. 專案開啟與時間軸

同一個專案連跑三輪，每輪一個輸出資料夾。視窗要留在前景、不要最小化，否則 frame 的數字沒有意義。

```powershell
node $D\measure-app.mjs project $H perf198k $OUT\project-1
node $D\measure-app.mjs project $H perf198k $OUT\project-2
node $D\measure-app.mjs project $H perf198k $OUT\project-3
```

每輪產生 `project.json` 與 `main-project-open.cpuprofile`。`project.json` 裡如果有 `searchError`，表示搜尋那一段還是沒量到，請照樣傳回。

`project.json` 的 `scroll` 在新的 home（縮放 100%）下軌道不會移動，量到的是載入中的 frame（[PERF-19-TIMELINE-SCROLL](../../2026-12-24/PERF-19-TIMELINE-SCROLL.md) §2）。捲動本身另用 `measure-scroll.mjs` 量，指令在該紀錄 §7。

## 3. 匯出

每種格式一次全新啟動。成品寫在專案資料夾的 `exports\` 底下，四種加起來約 1.1 GB；要跑第二輪之前先刪掉 `exports\` 裡的東西。

```powershell
node $D\measure-app.mjs export $H perf198k ndjson $OUT\export
node $D\measure-app.mjs export $H perf198k json   $OUT\export
node $D\measure-app.mjs export $H perf198k har    $OUT\export
node $D\measure-app.mjs export $H perf198k bundle $OUT\export
```

每種格式產生 `export-<格式>.json` 與 `main-export-<格式>.cpuprofile`。上次 bundle 要九分多鐘，中途不要動。

要程序樹的記憶體數字，另外跑一輪並設 `$env:PERF_TREE = "1"`（輸出資料夾換成 `$OUT\export-tree`）。這一輪的時間不要拿來比：取樣器自己會拖慢匯出。跑完記得 `Remove-Item Env:PERF_TREE`。

## 4. 預覽階段與逐頁成本（不開 App）

對專案的**複本**跑，不要對正在量測的那一份：

```powershell
Copy-Item -Recurse $P C:\perf\copy
node $D\run.mjs bench-export-plan.ts -- C:\perf\copy ndjson
node $D\run.mjs bench-export-plan.ts -- C:\perf\copy bundle
node $D\run.mjs bench-snapshot-pages.ts -- C:\perf\copy
node $D\run.mjs bench-first-page.ts -- C:\perf\copy
node $D\run.mjs bench-delivery-status.ts -- C:\perf\copy
node $D\run.mjs bench-search-queries.ts -- C:\perf\copy qqnomatchqq
```

前三道各印一行 JSON。後兩道是 2026-12-23 加的：`bench-first-page.ts` 印一行（Timeline 最先發出的幾個查詢，各跑三次），`bench-delivery-status.ts` 先印整個交付狀態查詢的三次耗時，再每道 SQL 一行（耗時、列數、查詢計畫）。請把輸出都傳回。

最後一道是 2026-12-24 加的：時間軸搜尋框有字時問主程序的幾個查詢（這幾筆裡哪些符合、已載入範圍之外還有幾筆、最近的一筆），各跑三次，再印最慢的 14 道 SQL 與查詢計畫。第二個參數是搜尋字；`ONLY=<查詢名稱的一部分>` 改成依序印那個查詢的每一道 SQL。

## 5. 傳回什麼

- 第 0 節的三個值與那三項說明。
- `$OUT` 底下所有的 `project.json` 與 `export-*.json`。
- 第 4 節的三行。
- `.cpuprofile` 檔方便的話一起傳（每個數 MB）；不方便就先留在那台機器上。
- 任何一步的錯誤輸出，原樣。

## 這次仍然不量的

與上次的「未做」相同：匯出中途取消、切換專案、政策改變、失敗後的清理；純冷快取；打包後的安裝檔；獨立驗證器（那台機器的 Python 沒有 `cryptography`）。HTTP body 不在磁碟上（植入的 `rows` 模式不寫 body），與原基準的限制相同。

另一個要知道的差異：那台機器的 PATH 上如果有 `mitmdump`，開專案時 App 會自動啟動它，程序樹的記憶體會多算這一個程序。請在回報裡寫明有沒有裝。
