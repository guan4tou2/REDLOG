# 本機 API 的跨站請求與 DNS rebinding

> **狀態**：current（已結：#284）  
> **範圍**：`127.0.0.1` 上的 REST API 對瀏覽器頁面的防線  
> **最後核對**：2026-12-25 於 `main@7870fa4e` 讀 `src/core/api-server.ts`、`test/api-cross-site.test.ts` 與 #284

## 發生了什麼

本機 API 只綁 `127.0.0.1`，但操作者瀏覽器裡開著的任何網頁都能向它送請求：目標的頁面，或把自己的網域經 DNS rebinding 解析到 `127.0.0.1` 的頁面。v0.6.93 的 P0-E 加了 Host allowlist。2026-12-25 的審查找到其餘缺口，#284 修正：

- 空的 Host 被接受；`[::1]:<port>` 因解析在第一個 `:` 切斷而被誤拒。
- 伺服器對任何 `http://localhost:*`、`app://`、`file://` 的 Origin 回寫 `Access-Control-Allow-Origin`，所以另一個本機 web app 能通過 preflight。
- OPTIONS 對每個來源都回 `204`，且略過 token 檢查。
- 在 #284 之前，網頁與 API 之間只剩 bearer token 一道防線。

## 根因

綁定 loopback 只限制連線的位址，不限制發出請求的網頁。防線必須放在請求本身：Host、Origin、`Sec-Fetch-Site` 與 token。RedLog 自己的 client（hook 的 curl、PowerShell、relay、proxy addon、CLI、外掛）都不送 Origin（#284 逐一讀過），所以任何 Origin 都代表網頁。

## 守衛

- [api-server.ts](../../src/core/api-server.ts) 的入口檢查，先於 `/api/health` 與 token：
  - Host 必須是 `127.0.0.1`、`localhost` 或 `[::1]`，否則 `400 bad host`。缺少 Host 也拒絕；port 不比對。
  - 有任何 `Origin` 就回 `403`。
  - `Sec-Fetch-Site` 不是 `none` 或 `same-origin` 就回 `403`，擋 `<img>`、表單等 no-cors 請求。
  - 回應不送任何 `Access-Control-*` 標頭，OPTIONS 沒有特別路徑。
- [test/api-cross-site.test.ts](../../test/api-cross-site.test.ts)：真的 HTTP 對真的 server，手寫 socket 送出瀏覽器會送的 Host、Origin、`Sec-Fetch-Site`；RedLog 自己的 client 的請求仍須通過。
- [test/api-entry-contract.test.ts](../../test/api-entry-contract.test.ts)：每條路由的入口順序；[test/route-capabilities.test.ts](../../test/route-capabilities.test.ts)：每條路由的能力（Spec 071，#256）。
- Bearer token：除 `/api/health` 外都要求 `Authorization: Bearer`，網頁拿不到 token。

## 牽涉的模組

- [src/core/api-server.ts](../../src/core/api-server.ts)（入口檢查順序、能力表）
- [src/core/api-request.ts](../../src/core/api-request.ts)（請求大小與形狀）
- 每個呼叫 API 的 client：`hooks/`、relay、proxy addon、CLI、外掛。新增一個時，它不得送 Origin
- [docs/api-reference.md](../api-reference.md)、[威脅模型](../SECURITY.md)
