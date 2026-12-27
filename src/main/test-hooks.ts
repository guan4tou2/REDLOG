// The one place that reads RedLog's test-only switches (REDLOG_E2E and every
// REDLOG_E2E_*). Everything else asks the TestHooks value index.ts resolves
// here once; test/test-hooks-scan.test.ts fails on a read anywhere else.
//
// Honoured in dev and in an unpackaged e2e launch (app.isPackaged false), and
// in a packaged SMOKE build, which the install-smoke workflows drive through
// Playwright. Inert in a packaged RELEASE build, whatever the environment says.
// The variant is compiled in (electron.vite.config.ts); there is deliberately
// no run-time switch, because that switch would be the way back in.

/** True only in a main bundle built with REDLOG_SMOKE_BUILD=1. */
export const SMOKE_BUILD: boolean = typeof __REDLOG_SMOKE_BUILD__ === 'boolean' && __REDLOG_SMOKE_BUILD__

export interface TestHooks {
  /** e2e harness behaviour: temp userData, no quit prompt, the /api/events/seed route. */
  e2e: boolean
  /** Start with the HUD hidden. Implies e2e. */
  hideHud: boolean
  /** How the harness's windows appear (e2e-window-policy.ts). 'hidden' unless
   *  REDLOG_E2E_SHOW says otherwise: '1' is a real show with focus, for a spec
   *  that needs OS focus; 'inactive' is on screen without taking focus.
   *  'normal' outside the harness. */
  windows: 'normal' | 'hidden' | 'inactive'
  /** The integrity worker pauses this long before each phase, so the picker's
   *  checking state can be seen. Implies e2e; 0 otherwise. */
  integrityHoldMs: number
  /** The external address every IP read answers in an e2e launch, without a
   *  lookup, so CI's screenshots, traces and visual artefacts never show the
   *  runner's real egress address. null outside e2e, and in an e2e launch with
   *  REDLOG_E2E_REAL_IP=1, which only a spec about the lookup itself sets; such
   *  a spec saves no screenshot and no trace. */
  fixedExternalIp: string | null
}

/** TEST-NET-3 (RFC 5737). Not 203.0.113.9, which specs put on a blacklist. */
const E2E_EXTERNAL_IP = '203.0.113.254'

export function resolveTestHooks(env: NodeJS.ProcessEnv, isPackaged: boolean, smokeBuild: boolean): TestHooks {
  const e2e = (!isPackaged || smokeBuild) && env.REDLOG_E2E === '1'
  const hold = Number(env.REDLOG_E2E_INTEGRITY_HOLD_MS)
  const show = env.REDLOG_E2E_SHOW
  const windows = !e2e || show === '1' ? 'normal' : show === 'inactive' ? 'inactive' : 'hidden'
  return {
    e2e,
    hideHud: e2e && env.REDLOG_E2E_HIDE_HUD === '1',
    windows,
    integrityHoldMs: e2e && Number.isFinite(hold) && hold > 0 ? Math.min(hold, 60_000) : 0,
    fixedExternalIp: e2e && env.REDLOG_E2E_REAL_IP !== '1' ? E2E_EXTERNAL_IP : null,
  }
}
