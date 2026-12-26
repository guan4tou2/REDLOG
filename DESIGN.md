---
version: alpha
name: RedLog
description: 本機的紅隊行動紀錄器。深色、高密度、等寬數字；顏色只留給例外。
colors:
  primary: "#d75f63"
  bg: "#121214"
  surface: "#1a1a1d"
  elevated: "#212126"
  elevated-hover: "#2a2a30"
  border-subtle: "#4a4a53"
  border: "#74747c"
  text: "#ececf0"
  text-dim: "#bebec8"
  text-faint: "#a9a9b4"
  muted: "#91919c"
  on-accent: "#16090a"
  on-danger: "#1a0303"
  on-warn: "#1a1203"
  on-safe: "#03150d"
  on-info: "#031215"
  accent: "#d75f63"
  accent-hover: "#e07478"
  danger: "#ff4d4f"
  danger-hover: "#ff6a6c"
  safe: "#5ecf9c"
  warn: "#d4ac5a"
  cyan: "#3fc7d6"
  cyan-dim: "#0e7490"
  lane: "#6e6e78"
typography:
  title:
    fontFamily: Noto Sans TC
    fontSize: 17px
    fontWeight: 600
  body:
    fontFamily: Noto Sans TC
    fontSize: 15px
    lineHeight: 1.7
  section-label:
    fontFamily: Noto Sans TC
    fontSize: 13px
    fontWeight: 600
    letterSpacing: 0.14em
  value:
    fontSize: 22px
    fontWeight: 600
rounded:
  sm: 4px
  md: 8px
  lg: 12px
spacing:
  row-h: 40px
  control-h: 34px
  pad: 16px
  gap: 12px
  section-gap: 24px
motion:
  toast-in:
    duration: 250ms
    timingFunction: ease-out
  spin-slow:
    duration: 2000ms
    timingFunction: linear
components:
  button-primary:
    backgroundColor: "{colors.accent}"
    textColor: "{colors.on-accent}"
    rounded: "{rounded.md}"
    height: "{spacing.control-h}"
  button-secondary:
    backgroundColor: "{colors.elevated}"
    textColor: "{colors.text}"
    rounded: "{rounded.md}"
    height: "{spacing.control-h}"
  button-danger:
    backgroundColor: "{colors.danger}"
    textColor: "{colors.on-danger}"
    rounded: "{rounded.md}"
    height: "{spacing.control-h}"
  card:
    backgroundColor: "{colors.surface}"
    rounded: "{rounded.md}"
  input:
    backgroundColor: "{colors.elevated}"
    textColor: "{colors.text}"
    rounded: "{rounded.sm}"
    height: "{spacing.control-h}"
  dialog:
    rounded: "{rounded.lg}"
---

# RedLog

這一頁是 [`docs/UIUX-STANDARD.md`](docs/UIUX-STANDARD.md) 的摘要，寫給要改畫面的人與 agent，格式是 [DESIGN.md](https://github.com/google-labs-code/design.md)（alpha）。標準只有那一份：兩者不一致時以標準為準，並回報差異。括號裡的 § 是標準的章節。

上面的色彩、字型、間距與動畫取自 [`src/renderer/src/styles/index.css`](src/renderer/src/styles/index.css)，由 `test/design-md.test.ts` 逐項比對。改 token 時兩邊一起改。字級取自標準 §2，沒有測試比對。

## Overview

產品只做三件事：記錄操作、找到紀錄、驗證證據。不直接服務其中一件的功能，先考慮刪除（§26）。不服務「錄得完整」也不服務「不用手動記筆記」的功能不做；不新增頂層頁面或設定頁（§26 的 2026-12-25 註記）。

- **首屏 3 秒看懂。** 第一次進來的人說得出：我在哪裡、能做什麼、下一步按哪裡。
- **一頁一個主動作。** 次要入口收進選單或設定頁。
- **例外報告，不是清單。** 預設只顯示異常，正常收成一行加「顯示全部（N）」（§5）。
- **不靠文字解釋畫面。** 少了說明就看不懂的頁面，改的是版面。
- 不在刪減之列的是操作事實：擷取失敗、證據不完整、匯出含敏感內容、破壞性動作的確認、空狀態。

只有深色主題。介面以 `body { zoom }` 繪製，預設 0.9。

## Colors

灰階共三層表面與四階文字。彩色都是中亮度，只用來標示狀態。

| token | 用在 | 不用在 |
|---|---|---|
| `{colors.bg}` | 視窗底、側欄、標題列 | 卡片 |
| `{colors.surface}` | 卡片、面板。卡片底色不因狀態改變 | — |
| `{colors.elevated}` | 輸入框、chip、次要按鈕、hover | 用填色表示控制項的邊界：它離 `bg` 只有 1.17:1 |
| `{colors.border}` | 控制項的邊界（對 `bg` 至少 3:1） | — |
| `{colors.border-subtle}` | 清單內的列間分隔 | 可點控制項的唯一邊界 |
| `{colors.text}` | 主要內容、數值 | — |
| `{colors.text-dim}`、`{colors.text-faint}` | 標籤與說明、分區標題 | — |
| `{colors.muted}` | placeholder、停用、裝飾符號 | 需要閱讀的文字 |
| `{colors.accent}` | 主要按鈕的填色；其餘只做文字或細線 | 徽章、chip 選取態、分類 |
| `{colors.danger}` | 危險與違規：實心徽章或實心按鈕 | 數字（結束碼、計數、HTTP 狀態碼） |
| `{colors.warn}` | 未知與閒置；所有數值型狀態 | — |
| `{colors.safe}` | 正常與安全：圓點加文字，不填底 | — |
| `{colors.cyan}` | 連結、資訊、連線與拓樸 | 狀態判定 |
| `{colors.lane}` | 時間軸所有泳道，同一色 | — |

- **實心色塊一律配深色字**（`on-accent`、`on-danger`、`on-warn`、`on-safe`、`on-info`）。白字在這個色盤上都不過 AA。
- **灰階文字的下限是 6:1**，不是 4.5:1：字級下限 13px 再乘 0.9 的縮放（§1）。
- **分類不上色。** 事件類型、HTTP 方法一律 dim。HTTP 2xx／3xx dim，4xx 與 5xx 都是 `warn`（§25.7）。
- **狀態不只靠顏色。** 圓點配文字或形狀。
- `primary` 與 `accent` 是同一個值；`primary` 是格式要求的名稱。

## Typography

- 介面字 Noto Sans TC（隨 app 打包），等寬字 JetBrains Mono。
- IP、hash、exit code、時間、事件數一律等寬加 `tabular-nums`。
- 字級下限 13px。HUD 是唯一例外，下限 11px。
- 畫面標題 `{typography.title}`，不全大寫；內文 `{typography.body}`；分區標題 `{typography.section-label}`；主要數值 `{typography.value}`（§2）。

## Layout

- **每一頁全寬**，不設 `max-width`、不置中；內容從同一條左緣開始（§27）。頁面寬度只有 `lib/pageLayout.ts` 的 `PAGE_BODY` 與 `PROSE_WIDTH`（72ch，只給說明文字）。
- **UI v2 外殼**（§28）：44px 主列（專案選單、`Feed`／`Targets`／`Timeline`、Omnibar ⌘K、對外 IP、錄製狀態、標記、匯出、設定 ⌘,）加 34px 語境列。沒有側欄。數字鍵保留原意（§28.1）。
- **共用右側 Inspector**：預設不畫；視圖認領時出現在右側，Esc 關閉，視窗小於 960px 時覆蓋在視圖上。其餘頁面仍是列表 → 單欄詳情 → 返回（UX-001）。設定是首頁加詳情（UX-003）。
- **終端機**是視圖下方的抽屜（⌃`），原件承接 `TerminalView`。
- **清單**是 1px 細線分隔的全寬列，不用圓角浮動卡片；正常狀態用灰色等寬字，顏色只給例外。
- **本機隱私**　儲存位置預設收合，路徑變更時重新收合。展開後才可複製，複製保留鍵盤焦點，失敗可原處重試。診斷只複製已預覽的結構化摘要，省略原始錯誤訊息、路徑與網址（§9）。
- **密度**有寬（預設）與緊密兩組，由 CSS 變數切換：`--row-h` 40／32px、`--control-h` 34／30px、`--pad` 16／10px、`--gap` 12／8px、`--section-gap` 24／14px。頁面級容器用 `p-pad`、`gap-gap`、`space-y-section`（§3）。
- 介面縮放達 125% 自動切到緊密，手動密度優先，可從命令面板恢復自動。「重設版面」只影響本機縮放與密度。緊密模式的點擊區仍不低於 32px。 縮放選項直接列出百分比。
- 量版面時 `getBoundingClientRect()` 是裝置像素，`offset*` 是 CSS 像素；兩者差一個縮放倍數，不要混用。

## Elevation & Depth

深度靠表面色與邊框，不靠陰影：`bg` → `surface` → `elevated`，控制項再加 1px `{colors.border}`。元件用到的陰影只有 `shadow-card`。

## Shapes

- 面板與輸入框 `{rounded.sm}`，卡片與按鈕 `{rounded.md}`，對話框 `{rounded.lg}`，狀態點是圓形（§3）。
- 圖示用 Phosphor（`@phosphor-icons/react`），一律 regular 粗細（筆畫等同原本的 1.5px），尺寸只用 16／20／24px。不用 Unicode 符號當圖示（§4）。不 import `lucide-react`；遷移期間尚未改完的檔案列在 `test/design-rules.test.ts` 的 `LUCIDE_REMAINING`，清單只減不增。

## Motion

- 動畫只有兩種：toast 進場與 spinner。不用脈動：載入骨架是靜止的，高度與載入後相同；狀態圓點用顏色或外圈（ring）強調，錄製狀態用靜止圓點加文字。
- 載入：300ms 內不顯示，2 秒內行內 spinner，超過 2 秒骨架屏加進度文字（§4）。
- 尊重 `prefers-reduced-motion`。

## Voice & Content Strategy

- 介面有繁體中文與英文，跟著系統語言。每個字串兩個語系檔都要有。
- **預設不加文字。** 標題、控制項或版面已經說清楚時，不加副標、說明、caption、tooltip（§25、`AGENTS.md`）。
- 每句從動詞開始。按鈕用動詞。標題不加句號。不用「我們」（§25.5）。
- 只描述開啟時會發生什麼，不寫關了會怎樣。
- **錯誤訊息三段**：發生什麼事、為什麼、一顆動作；原始錯誤收在「詳細」（§9）。
- **空狀態三件**：會出現什麼、為什麼現在沒有、一顆按鈕（§5）。
- 時間一律 24 小時。相對時間只用在新鮮度欄位；事件、軸標、匯出用絕對時間（§9）。
- 狀態不寫得比已知的更確定：讀不到就寫讀不到，不預設為正常（§8）。
- 新顯示在設定頁的字串要重新產生搜尋索引：`npm run gen:settings-search`。

## Components

- 專案選擇器沒有專案時隱藏搜尋。清單只讓選取列的名稱與「⋯」進入 Tab 順序，保留改名快捷鍵與刪除確認。名稱按鈕未完整入鏡時，Enter 先捲回，長按不開啟。
- 標準時間軸由事件列和各終端軌組成。← → 依時間移動，Alt／Option + ← → 留在同列，↑ ↓ 選取相鄰列時間最接近的一筆（§6）。
- 設定搜尋的跳轉位置與一般瀏覽的閱讀位置分開。窄窗優先顯示完整頁名，摘要換行。

先找有沒有現成的，再決定要不要寫新的。

| 需要 | 用 |
|---|---|
| 有文字的動作 | `components/Button.tsx`，四級：`primary`、`secondary`、`quiet`、`danger` |
| 只有圖示的動作 | `components/IconButton.tsx`，`label` 必填 |
| 整列可點、tab、option、chip、行內文字連結 | 原生 `<button type="button">`，只限 §4.1 列的四種情形 |
| 選取中的 chip | `SELECTED_CHIP`：`elevated` 加 1px 邊框，不用紅色 |

- **同一畫面最多一個主要按鈕。** `{components.button-primary}` 是品牌紅唯一可以填色的地方。
- 不加入裝飾性光暈、漸層、圖示、假資料或填版卡片。檢查長文字、慢速與失敗時的畫面（§26）。
- 按鈕最小高度 `{spacing.control-h}`，長標籤換行時增高；compact 28px。
- 可點、可選的東西都有可見邊界。對焦環畫在邊框外：2px，偏移 2px（§25.4）。
- 按鈕、欄位與側欄使用 2px 不透明焦點環（`#d75f63`），外偏移 2px，四邊對比至少 3:1。狀態列單列高 28px，空間不足時換行，焦點環向內畫。強制色彩模式保留系統輪廓。觸控文字按鈕至少 44 × 44 畫面像素。顏色過渡 150ms，遵循減少動態偏好（§25.4）。
- 卡片底色永遠是 `{colors.surface}`。徽章是 12% 底色加同色文字加圓點；只有危險用實心。
- **危險操作分三級**：可逆的直接執行，toast 附復原；不可逆的用對話框加勾選框；影響證據鏈的要輸入專案名並列出後果（§5）。
- 破壞性動作永遠有文字標籤。
- 大量資料用無限捲動加虛擬列表，底部顯示「已載入 N／共 M」。有上限的結果不能看起來像全部（§9）。
- **不在元件函式裡宣告另一個元件。** 每次 render 都是新型別，子樹會整個重掛（`CLAUDE.md`）。

## Do's and Don'ts

- **Do** 用 token 類別（`bg-redlog-surface`、`text-redlog-text-dim`）。**Don't** 寫十六進位色碼，或新增 Tailwind 原色（red、amber、emerald、blue…）。
- **Do** 加任何控制項、說明或設定前先過 §25.2 的四題。**Don't** 為一場行動裡只發生 0–1 次的動作做常駐控制項。
- **Do** 刪掉不需要的功能。**Don't** 用折疊把它留著（§26）。
- **Do** 讓 app 在視窗重新取得焦點時自己重探環境。**Don't** 到處放「重新檢查」（§25.6）。
- **Don't** 用 `danger` 標示數字，或替每個分類配一個顏色。
- **Don't** 在頁面層級加 `max-w-*` 或 `mx-auto`：`test/page-width.test.ts` 會擋下。
- **Don't** 新增原生 `<button>` 而不調整 `test/raw-button-ratchet.test.ts` 的基準並說明屬於哪一種。
- **Don't** 把已確認的設計決定默默改回。標準的附錄（UX-001 到 UX-011）列了哪些已經定案。
- **Don't** 把這一頁當成規則的來源去擴寫。新規則寫進標準，這裡只跟著更新摘要。
