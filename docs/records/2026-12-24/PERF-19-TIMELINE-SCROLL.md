# #19 Timeline 捲動：量測方法與基準

> **狀態**：record — 同一台 Mac、同一份合成專案、同一支腳本。數字只屬於這台機器與這個時間點，**不是** Windows 11 的數字  
> **範圍**：[#19](https://github.com/guan4tou2/REDLOG/issues/19) 的「時間軸捲動掉幀」。開啟時間、匯出不在本紀錄  
> **基準**：`main@77dd3e58`

## 1. 環境

- macOS 27.3、Apple M2 Pro（10 核）、16 GB、內建 120 Hz 螢幕（一個 vsync 約 8.3 ms）。
- Node 22.24.0；`npm run build` 的開發版 build（`out/`），不是安裝檔。
- 專案：[RERUN-198K.md](../2026-11-01/perf-audit-2026-11/RERUN-198K.md) §1 的方式建立，`seed-project.ts` 18000 個循環。chained 90,466 列、logged 108,120 列，合計約 198.6k；Timeline 不畫的 housekeeping 列除外後，狀態列顯示「Loaded 198,59x」（每次啟動 App 自己多寫 2 列）。
- 這台機器同時有其他工作在跑，CPU 不是獨占。同一組設定各跑 3 輪，表中列出每一輪。

## 2. 舊方法量到的是什麼

`measure-app.mjs project` 的捲動段在 Timeline 首次出現數字後 2 秒開始，每個 frame 把 `scrollLeft` 往左移四分之一視窗，共 120 步。

- 新的 home 沒有存過縮放，Timeline 以 100% 開啟。100% 是「整段載入範圍剛好放進視窗」，這次量到軌道寬 1175 px、視窗 1174 px，可捲動的距離只有 1 px。迴圈的 `scrollLeft` 一直是 0，軌道沒有移動。
- 這時專案還在一頁一頁載入（100% 時左緣永遠在畫面內，舊資料會持續載入到沒有為止）。所以這 120 個 frame 量到的是**載入中的 frame**，不是捲動。
- [PERF-660-WINDOWS-198K](../2026-11-13/PERF-660-WINDOWS-198K.md) §2 的 112–192 ms 極可能也是這種情形：該報告用同一支腳本、新的 home。當時存的縮放值沒有記錄，尚未確認。

## 3. 新腳本

[`measure-scroll.mjs`](../2026-11-01/perf-audit-2026-11/measure-scroll.mjs)。啟動前先存好縮放值，一次啟動量兩個階段：

- **audit**：與舊方法相同的 120 步，相同的開始時間，數字可以和舊報告並列。
- **settled**：狀態列顯示全部載入、且數字停止變動之後，三種操作各 240 個 frame，每個 frame 推一次：
  - `scroll`：`scrollLeft` 每次移四分之一視窗，碰到邊緣就反向。
  - `drag`：在軌道上按住滑鼠，每個 frame 移 40 px（走 `useTimelinePan` 的實際路徑）。
  - `wheel`：每個 frame 一個 `deltaY` 120 的滾輪事件（走 `useTrackWheel`）。

frame 時間是相鄰兩次 `requestAnimationFrame` 的間隔。每個階段記 p50、p95、最大值、超過 50 ms 的 frame 數、long task，以及結束時 DOM 裡的標記數（`dots`）與卡片欄的「Latest 50 of N」。後兩項是粗略的證據對照：App 每次啟動會寫 2 列當下時間的系統列，時間軸的終點每輪往後移，同一個捲動位置對到的時間範圍每輪略有不同，「N」在輪次之間可能差幾十列。嚴格的比對要靠單元測試。

`--profile` 另存 settled 階段的 renderer CPU profile，`--profile-audit` 存 audit 階段的，`--trace` 存 Chromium trace 並把 layout／style／paint 的時間加總寫進 `scroll.json`。開這三個選項時 frame 數字會變慢，不拿來比較。

## 4. 基準（`main@77dd3e58`）

每格是 p50 / p95 / 最大值（ms），括號內是超過 50 ms 的 frame 數。

**縮放 600%**（軌道 7044 px，視窗 1174 px，畫面內約 36,400 列）

| 輪 | audit | scroll | drag | wheel |
|---|---|---|---|---|
| 1 | 8.3 / 30.8 / 56.4 (1) | 14.8 / 16.9 / 39.5 (0) | 14.2 / 15.7 / 17.6 (0) | 14.7 / 30.9 / 46.7 (0) |
| 2 | 8.3 / 40.1 / 54.0 (3) | 15.8 / 20.7 / 40.8 (0) | 15.7 / 19.6 / 70.9 (1) | 15.3 / 19.2 / 40.3 (0) |
| 3 | 8.3 / 36.9 / 54.3 (1) | 16.2 / 27.9 / 65.8 (2) | 15.8 / 20.0 / 48.0 (0) | 14.7 / 17.2 / 23.7 (0) |

**縮放 200%**（畫面內約 99,500 列）

| 輪 | audit | scroll | drag | wheel |
|---|---|---|---|---|
| 1 | 8.3 / 27.6 / 62.0 (3) | 24.1 / 29.0 / 76.1 (1) | 22.5 / 24.3 / 26.0 (0) | 23.0 / 24.9 / 27.3 (0) |
| 2 | 8.3 / 33.4 / 58.3 (4) | 24.8 / 26.7 / 62.1 (1) | 25.1 / 26.6 / 31.0 (0) | 23.8 / 25.5 / 28.5 (0) |
| 3 | 8.3 / 39.3 / 72.6 (4) | 24.8 / 27.2 / 44.8 (0) | 24.5 / 27.7 / 32.9 (0) | 23.8 / 25.9 / 28.6 (0) |

**縮放 100%**（1 輪）：audit 8.3 / 22.3 / 149.1 (4)，long task 6 個共 583 ms；settled 三項 p50 22.4–23.7、p95 24.5–27.1。軌道只能移 1 px，但這 1 px 的來回仍然每個 frame 觸發一次完整的 render。

讀法：

- 全部載入後，畫面內的列數越多，每個 frame 越慢：600% 約 15 ms，200% 約 24 ms，與畫面內的列數同向。每個 frame 都在走一次畫面內的所有列。
- 這台機器的 vsync 是 8.3 ms。settled 的 p50 落在 15 ms 和 24 ms，表示每個 frame 都錯過一到兩個 vsync。
- audit 階段的 p95 與縮放無關，落在 28–40 ms。成因是載入中的 render，不是捲動（§5.2）。

## 5. 原因

### 5.1 捲動中：每個 frame 走一遍畫面內所有列

用 `--profile` 看縮放 600% 的 settled 階段（約 15.7 秒的取樣）。軌道每捲一次，`updateView` 更新 `view`，整個 `TimelinePanelView` 重新 render。其中兩處每次都走過畫面內（加左右各一個視窗緩衝）的每一列：

1. `TimelineMarkers` 為每個 cluster 組出唸給螢幕閱讀器的類型名稱：`new Set(c.events.map(toLane…))`。600% 時一個 cluster 常有數千列，cluster 本身在捲動中不變，名稱卻每個 frame 重算。這一項含 `toLane` 約佔 4.4 秒。focus chain 或搜尋框啟用時，`c.events.some(…)` 的變暗判斷也是同樣的走法。
2. `computeWindowSlice`（卡片欄的「Latest 50 of N」）每個 frame 走過視窗內的每一列，每列都呼叫 `toLane` 檢查車道是否隱藏。standard 模式沒有隱藏的車道，這個檢查永遠成立。約 1.3 秒。

其餘是 commit 之後 `readRowView` 的 layout effect 讀 `clientHeight` 觸發的強制 layout（約 2.3 秒），這是這個 frame 本來就要做的 layout，只是提前。

### 5.2 載入中：每頁讓所有衍生結構重建

`--profile-audit` 看 100% 的 audit 階段：每一頁較舊的資料是接在陣列**前面**，`useTimelineDerived` 只會折入接在後面的列，前面多了列就整個重建。每次發布都重建 20 個衍生結構（`build`），各為 O(全部已載入列)。這是 long task 的來源，與捲動無關。

## 6. 目標

在這台機器上，縮放 600% 與 200% 的 settled 三項：

- p95 ≤ 16.7 ms（p95 的 frame 不慢於 60 fps）。
- 超過 50 ms 的 frame：0 個。

基準兩個縮放都不合格。audit 階段（載入中）不在這個目標內，見 §5.2。

## 7. 在 Windows 重跑

在 [RERUN-198K.md](../2026-11-01/perf-audit-2026-11/RERUN-198K.md) 的 PowerShell 變數下，第 1 節建好專案之後：

```powershell
node $D\measure-scroll.mjs $H perf198k $OUT\scroll-z6-1 6
node $D\measure-scroll.mjs $H perf198k $OUT\scroll-z6-2 6
node $D\measure-scroll.mjs $H perf198k $OUT\scroll-z6-3 6
node $D\measure-scroll.mjs $H perf198k $OUT\scroll-z2-1 2
node $D\measure-scroll.mjs $H perf198k $OUT\scroll-z2-2 2
node $D\measure-scroll.mjs $H perf198k $OUT\scroll-z2-3 2
```

每輪最後一行是摘要，完整結果在各資料夾的 `scroll.json`。視窗要留在前景。改前改後要在同一台機器、同一份專案上各跑一次，才能比較。
