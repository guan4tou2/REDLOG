/// <reference types="vite/client" />

declare const __APP_VERSION__: string
declare const __APP_BUILD__: string

// This file is a global script (no top-level import/export), so the Window
// augmentation belongs at the top level. Wrapped in `declare global` it is
// silently inert here. The contract itself is a module: src/preload/api-contract.ts.
interface Window {
  redlog: import('../../preload/api-contract').RedLogAPI
}
