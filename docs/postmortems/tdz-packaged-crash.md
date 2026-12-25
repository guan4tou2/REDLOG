# TDZ：只在打包後才出現的崩潰

> **狀態**：current（已結）  
> **範圍**：renderer 的 hook 宣告順序  
> **最後核對**：2026-12-25 於 `main@fa46fbfb` 讀 `Timeline.tsx`、`TargetView.tsx`、`useVisibility.ts` 的契約註解與 `e2e/timeline-evidence.spec.ts`

## 發生了什麼

畫面在打包後的 app 裡崩潰，單元測試全綠。發生過三次：`TargetView` 的 `listNav`、`Timeline` 的 `collapsedBands`、`App` 的 visibility memo（[Architecture](../ARCHITECTURE.md#tdz只在打包後才出現的崩潰)）。`TargetView` 那次只在有目標可篩選時才觸發。

## 根因

React hook 的 dep array 在 render 時求值。hook 引用**宣告在它下面**的 `const`，esbuild 打包後就是 temporal-dead-zone 錯誤。Vitest 逐檔轉譯原始碼，看不到這個錯誤；`TargetView` 的鍵盤契約測試是 grep，也看不到。

## 守衛

- **e2e 是唯一的守衛**：[e2e/timeline-evidence.spec.ts](../../e2e/timeline-evidence.spec.ts) 跑打包後的 bundle，接住過其中兩次。動過 hook 順序就跑 `npm run build && npm run e2e`。
- 契約註解寫在出事的位置：`Timeline.tsx` 的 view store 載入在 `projectIdForKeys` 宣告之後；`useMarkerWords` 之前的程式不得引用 `foldById` 或 `titleOf`；`TargetView.tsx` 的篩選清單在鍵盤 hook 讀它長度之前建完；[useVisibility.ts](../../src/renderer/src/hooks/useVisibility.ts) 的 memo 順序。

## 牽涉的模組

- [Timeline.tsx](../../src/renderer/src/components/Timeline.tsx) 與 #198–#227 拆出的 `lib/timeline*Store.ts`、`hooks/useTimeline*`、`components/timeline/`
- [App.tsx](../../src/renderer/src/App.tsx)、[useVisibility.ts](../../src/renderer/src/hooks/useVisibility.ts)
- [TargetView.tsx](../../src/renderer/src/components/TargetView.tsx)

同一類的另一個形狀：在元件內宣告元件，見 [CLAUDE.md](../../CLAUDE.md) §React。
