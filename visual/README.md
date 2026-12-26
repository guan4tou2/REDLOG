# 桌面控制項驗收

產品規則以 [UIUX-STANDARD](../docs/UIUX-STANDARD.md) 為準。此目錄只供開發與測試。預覽載入正式 React 元件、字型、樣式和翻譯。「關於」的更新、日誌和剪貼簿使用合成回應，沒有 Electron、實際資料或外部服務。字型選擇畫面是共用元件樣本，沒有新增產品設定頁。

## 看畫面與重現問題

沿用專案的 Node 22、package-lock.json 與本機依賴。乾淨的驗收環境可用 `npm ci --ignore-scripts --no-audit --no-fund`，請勿在有人使用的工作目錄重裝。用 `node node_modules/playwright/cli.js install --only-shell chromium` 安裝對應瀏覽器。

| 指令 | 結果 |
| --- | --- |
| `npm run visual:preview` | 獨立預覽。開啟下方任一畫面，完成後關閉伺服器。 |
| `node node_modules/typescript/bin/tsc -p visual/tsconfig.json` | 檢查預覽及測試型別。 |
| `npm run test:visual` | 獨立啟動 Chromium，檢查互動、幾何、焦點與已核准畫面。缺少基準也會失敗。 |
| `npm run test:clear-cache` | 在目前工作目錄停止測試後，按需清除 Vitest 結果與模組快取。下次測試會重建快取。 |
| `npm run visual:compare -- origin/main` | 在同一瀏覽器渲染指定 Git 版本與工作目錄。開啟 `test-results/visual-comparison/index.html` 檢視六組對照。 |

預覽可直接打開[鍵盤操作](http://127.0.0.1:4389/?lang=en)、[唯讀欄位](http://127.0.0.1:4389/?lang=en&view=readonly)、[空狀態](http://127.0.0.1:4389/?view=empty&lang=zh-TW&scale=1.4)、[外觀](http://127.0.0.1:4389/?view=general&lang=zh-TW&scale=1.4)、[慢速與重試](http://127.0.0.1:4389/?view=about&lang=en&slow)。預覽使用自己來源的 localStorage。要重現初始狀態，使用新的瀏覽器內容環境。

## 效能對照

每個 PR 的三平台工作都執行 `visual:compare`。在 `test-results/visual-comparison/picker-performance.json` 查看基準提交、各輪時間及 GC 後的 JavaScript 堆積用量。基準與修改版使用同一份合成資料、瀏覽器與依賴。

每次載入 200 筆資料，在 800 × 500 的 100%、140% 及 390 × 500 的 140% 下量測。每次量測先暖機 4 輪，再做 20 輪搜尋。每輪從一筆清空搜尋，計算輸入事件到讀取清單高度所需的時間，包含同步排版。這項量測不涵蓋 GPU 呈現、Electron 全程序記憶體或讀檔時間。

基準與修改版同時提供服務，每種尺寸輪流量測 3 對（基準、修改版、修改版、基準、基準、修改版），每邊合計 60 輪。分開先後量測時，執行器幾秒的忙碌只落在一邊：#421 沒有改動選擇器，卻以「中位數 5.3 ms > 5.1 ms」擋下，各輪 2.3 到 13.7 ms。

較長的對照可用 `PICKER_SOAK=1 npm run visual:compare -- origin/main`。每次量測跑 600 輪，每 100 輪記錄一次回收後的堆積用量，依序存入 `retained`。

判定規則在 `visual/picker-performance.mjs` 的 `judgePicker`，`test/picker-performance.test.ts` 以合成資料驗證：

- 中位數超過基準 1.75 倍，且多出 3 ms 以上，即擋下。3 ms 以下的差距在執行器的雜訊內。基準中位數超過 3 ms 的尺寸，變慢 2 倍會擋下。基準超過 1.5 ms 的尺寸，變慢 3 倍會擋下。
- P90 超過 16.7 ms 與基準 P90 的 1.5 倍兩者中較大的值（上限 100 ms）時，只有尾端超標：同一尺寸重新輪流量測 3 對，以第二組判定，連續兩次超標才擋下。第一組保存在 `attempts`。
- 尾端用 P90，不用 P95。20 輪的 P95 是第二慢的一輪，執行器上兩輪停頓就會擋下（#349：兩輪 22.5、23.4 ms，中位數 3.5 對基準 2.9）。
- 掛載至多 40 列、頁面至多 850 個元素、GC 後相對暖機或基準的堆積增量至多 1 MiB，超過即擋下。

`picker-performance.json` 的每筆量測含依執行順序排列的 `samples`、排序後的 `times`、各次量測 `runs`，以及 `judgement`（判定與理由）。短測無法排除長時間使用的記憶體洩漏。

## 如何判讀

- [專案選擇器](http://127.0.0.1:4389/?view=picker&lang=zh-TW)使用記憶體內的清單。分別加上 `&fail`、`&empty`、`&loading` 或 `&many` 可重現首次讀取失敗、空清單、持續載入和 200 筆資料。開啟後回顯名稱，可用 Back 返回。加 `&recent` 模擬最近開啟的列移到最前面。驗收涵蓋搜尋、改名、焦點返回、新增對話框和草稿。輸入法測試以合成鍵盤事件驗證選字期間的 Esc，系統選字窗與 VoiceOver 仍需在安裝版人工驗收。
- [設定首頁](http://127.0.0.1:4389/?view=settings&lang=zh-TW&scale=1.4) 以合成設定檢查標題、摘要、搜尋與外觀頁。驗收搜尋 → 展開啟動說明 → Esc 收合 → Esc 返回搜尋結果 → Esc 清除 → 開啟外觀 → Tab → 返回原列。
- 搜尋框空白時按 Enter 不開啟專案。選取項捲出畫面後，第一次 Enter 只帶回該項。另驗收右鍵、Shift+F10、F2、觸控操作選單、取消刪除與改名後找回該列。

- [問題分類](http://127.0.0.1:4389/?view=issues&lang=zh-TW)同時呈現首頁與狀態列，使用合成資料。加 `&extra` 令兩組數量不同，加 `&empty` 驗證空狀態。測試比對分類、實際列數與按鈕名稱，並量測窄窗下按鈕是否被裁切。
- 側欄測試在 800 × 720 與 390 × 310 以 Tab 走完每個按鈕。Electron 的 `app-shell.spec.ts` 另在 800 × 720 走訪首頁。每一步取四邊中點的焦點環與相鄰背景（狀態列取外側，其餘取內側留白），記錄對比值至 `tab-order.json`。任一邊缺少強調色或低於 3:1 時附上畫面。此抽樣不能判斷四角是否完整。
- 先看測試失敗的操作步驟，再比較預期、實際與差異圖。PR 對照採用同一份預覽和依賴，僅替換來源版本。差異圖黑色區域代表像素相同，差異數量不代表品質分數。
- Linux 的重設對話框使用 `fonts-arphic-uming` 補齊全形括號與逗號。若畫面出現缺字方框，先用 `fc-match 'sans:charset=ff08'` 核對字型，勿將缺字截圖存成基準。
- 每個平台用 `npm run test:visual` 比對已核准畫面。基準依 Playwright 的平台名稱放在 `visual/baselines/{darwin,win32,linux}`。darwin 的基準只由下方的基準渲染工作流程產生，不在本機 Mac 產生，因為本機的系統色彩與 macOS 版本會改變畫面。強制色彩畫面（`contrast.png`）只在 win32 與 linux 截圖：強制色彩使用作業系統的系統色彩，macOS 沒有這個模式，且色盤隨機器而變。macOS 仍執行該測試的其他檢查。Windows 11 和 Ubuntu 24.04（WSL）使用 Chromium 160.0.8195.19 建立首份基準。macOS 15.8.3 與 27.2.1 的重設對話框繁中換行位置不同，保留兩份基準。若字型或換行不同，先核對執行環境與差異圖。Electron 視窗及實體觸控仍須分開驗收。
- 只有確認預期設計變更後，才在對應平台用 `npm run test:visual -- --grep '測試名稱' --update-snapshots` 更新受影響的圖，再用一般模式檢查。不要把失敗畫面直接覆蓋進基準。
- 手邊沒有某個平台時，用[基準渲染工作流程](../.github/workflows/visual-baselines.yml)一次產生三個平台的圖：
  1. 在 GitHub Actions 選 Render visual baselines，按 Run workflow，在 `ref` 填要渲染的分支（留空則使用執行的分支）。
  2. 工作流程在 macOS 15、Ubuntu 與 Windows 執行 `npm run test:visual -- --update-snapshots=all`。`all` 連差異低於門檻的圖也重新寫入，一般的 `--update-snapshots` 會保留這些舊圖。
  3. 下載 `visual-baselines-darwin`、`-linux`、`-win32` 產物，產物保留 7 天。
  4. 逐張檢視圖片，只把確認為預期變更的圖複製到 `visual/baselines/<平台>/`，由維護者在自己的分支提交。

  工作流程只有 `contents: read` 權限，不提交也不推送。預覽的橋接全部使用合成資料，無頭頁面不顯示網址列，所以圖中不會出現執行器的 IP 或主機名稱。
- [PR 工作流程](../.github/workflows/desktop-visual.yml)保留 14 天的測試與對照產物。一般回歸檢查使用已提交基準，PR 比對另外使用目標提交，兩者互不覆寫。
- 390 × 500 是窄窗，390 × 844 是模擬觸控。雙語矩陣另含 800 × 500、1280 × 800、1440 × 900、1920 × 1080，逐一檢查 100%、110%、125%、140% 以及兩種密度。

## 設計參考與按需工具

| 審查問題 | 參考 | 先在預覽確認 |
| --- | --- | --- |
| 哪些資訊第一次看到就需要？ | [Uizze](https://uizze.com/)、[Inspora](https://www.inspora.design/)、[extract-taste](https://github.com/ibelick/skills) | 隱藏次要入口後是否仍知道下一步 |
| 控制項有無重複實作？ | [shadcn/ui](https://ui.shadcn.com/docs)、[Panelo](https://www.paneloui.com/) | 先找現有 Button、Field、EmptyState、ConfirmDialog |
| 焦點是否可見、操作是否可逆？ | [Vercel](https://vercel.com/design/guidelines)、[Impeccable](https://github.com/pbakaus/impeccable) | Tab、Shift+Tab、Esc、強制色彩、拒絕寫入 |
| 細節是否穩定？ | [Jakub Krehel](https://github.com/jakubkrehel/make-interfaces-feel-better)、[Emil Kowalski](https://aiforui.dev/polish) | 長文字、等寬數字、載入跳動、觸控、減少動態 |

有 Codex skill-installer 時可執行 `sh visual/install-skills.sh`。十份參考依上游提交分目錄快取在 `node_modules/.cache/design-skills`。按當前問題單獨讀取輸出的 SKILL.md 路徑。安裝不執行第三方技能，也不寫入全域規則。CI 與產品啟動均不依賴這些檔案。
