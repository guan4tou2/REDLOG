// The App tests stand each old Targets page in for itself. Since UI v2 PR 3a
// App mounts one TargetsView for all six view ids; this stand-in for it
// renders the page a view id names, through whatever the test mocked that
// page as, with the props App used to pass it. What those tests check is
// App's side: one origin, kept or dropped, active or not.

import { TargetView } from '../../src/renderer/src/components/TargetView'
import { ScopeStatus } from '../../src/renderer/src/components/ScopeStatus'
import { LootPanel } from '../../src/renderer/src/components/LootPanel'
import { ScreenshotsView } from '../../src/renderer/src/components/ScreenshotsView'
import { EvidencePage } from '../../src/renderer/src/components/EvidencePage'
import type { TargetsViewProps } from '../../src/renderer/src/components/targets/TargetsView'

// The rules strip's Scope settings link, which TargetsView shows over every place.
export function TargetsViewStandIn(p: TargetsViewProps): JSX.Element {
  return (
    <>
      <button data-testid="targets-scope-settings" onClick={() => p.onOpenScopeSettings()}>scope settings</button>
      <TargetsPlace {...p} />
    </>
  )
}

function TargetsPlace(p: TargetsViewProps): JSX.Element {
  switch (p.view) {
    case 'http_history': return p.renderHttp(p.active)
    case 'scope': return <ScopeStatus onOpenInTimeline={p.onOpenInTimeline} onOpenSettings={p.onOpenScopeSettings} />
    case 'loot': return <LootPanel projectId={p.projectId} active={p.active} onOpenInTimeline={p.onOpenInTimeline} />
    case 'screenshots': return <ScreenshotsView />
    case 'evidence': return <EvidencePage onNavigate={p.onNavigate} onOpenActivityKind={p.onOpenActivityKind} onOpenEvent={p.onOpenEvent} />
    default: return <TargetView onOpenInTimeline={(ts, id?: string) => p.onOpenInTimeline(id ?? '', ts)} onOpenActivity={p.onOpenActivity} />
  }
}
