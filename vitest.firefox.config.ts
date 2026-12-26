import { defineConfig } from 'vitest/config'

// CI only (.github/workflows/ci.yml, job `firefox-isolation`): a real headless
// Firefox through a real proxy and a real mitmdump. Not part of `npm test`,
// whose include pattern does not match `*.ci.ts`, and never run on a
// developer's machine: it starts a browser.
export default defineConfig({
  test: {
    include: ['test/ci/*.ci.ts'],
    testTimeout: 120_000,
    hookTimeout: 60_000,
    pool: 'forks'
  }
})
