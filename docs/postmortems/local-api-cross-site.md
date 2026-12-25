# 本機 API 的跨站請求與 DNS rebinding

> **狀態**：current（未結：審查進行中）  
> **範圍**：`127.0.0.1` 上的 REST API 對瀏覽器頁面的防線  
> **最後核對**：2026-12-25 於 `main@fa46fbfb` 讀 `src/core/api-server.ts` 與 `test/api-entry-contract.test.ts`；審查結果尚未合併

## 發生了什麼

本機 API 只綁 `127.0.0.1`，但瀏覽器裡的任何網頁都能向它送請求。攻擊者的網域經 DNS rebinding 解析到 `127.0.0.1` 後，瀏覽器把請求當成同源，帶著攻擊者的 Origin 送到 RedLog。v0.6.93 的 P0-E 加了嚴格的 Host allowlist 擋這一類（`api-server.ts` 的註解）。

2026-12-25 另有一次針對跨站與 DNS rebinding 的審查正在進行，結果與 PR 尚未合併。審查有結論後在本節補記，並連到那個 PR。

## 根因

綁定 loopback 只限制了連線來源的位址，不限制發出請求的網頁。防線必須在請求內容上：Host、Origin 與 token。

## 守衛

- **Host allowlist**（[api-server.ts](../../src/core/api-server.ts)）：只收 `localhost`、`127.0.0.1`、`[::1]`、`::1` 或空的 Host，其他一律 `400 bad host`，在每條路由、說任何專案資訊之前（[test/api-entry-contract.test.ts](../../test/api-entry-contract.test.ts) 的 `400 \`bad host\` on a rebinding Host`）。
- **Origin**：CORS 只反射本機 app 與 loopback 來源，`localhost.evil` 不通過；不反射 `null`（同一測試檔的 `Origin and OPTIONS`）。
- **Bearer token**：除 `/api/health` 外都要求 `Authorization: Bearer`，網頁拿不到 token（[records/2026-11-12 trust boundaries](../records/2026-11-12/root-cause/05-trust-boundaries.md)）。
- **每條路由的能力**：[test/route-capabilities.test.ts](../../test/route-capabilities.test.ts)（Spec 071，#256）。

## 牽涉的模組

- [src/core/api-server.ts](../../src/core/api-server.ts)（入口檢查順序、CORS、能力表）
- [src/core/api-request.ts](../../src/core/api-request.ts)（請求大小與形狀）
- [docs/api-reference.md](../api-reference.md)
