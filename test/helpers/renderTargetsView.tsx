// UI v2 PR 3a: the Targets view as App mounts it, for tests of its rules
// strip, fixed rows and places. The detail's HTTP history is a stand-in;
// everything else is the real component.

import { render } from '@testing-library/react'
import { vi } from 'vitest'
import { I18nProvider } from '../../src/renderer/src/i18n'
import { TargetsView, type TargetsViewProps } from '../../src/renderer/src/components/targets/TargetsView'
import type { TargetsViewId } from '../../src/renderer/src/lib/targetsRoute'

export function targetsViewProps(view: TargetsViewId = 'targets', over: Partial<TargetsViewProps> = {}): TargetsViewProps {
  return {
    view, active: true, projectId: 'p',
    onNavigate: vi.fn(), onOpenInTimeline: vi.fn(), onOpenActivity: vi.fn(), onOpenActivityKind: vi.fn(),
    onOpenEvent: vi.fn(), onOpenScopeSettings: vi.fn(),
    renderHttp: (active, targetId) => <div data-testid="http-standin" data-active={String(active)} data-target={targetId ?? ''} />,
    ...over
  }
}

export function renderTargetsView(view: TargetsViewId = 'targets', over: Partial<TargetsViewProps> = {}): { props: TargetsViewProps; rerender: (next: Partial<TargetsViewProps>) => void } {
  let props = targetsViewProps(view, over)
  const r = render(<I18nProvider><TargetsView {...props} /></I18nProvider>)
  return {
    props,
    rerender: (next) => { props = { ...props, ...next }; r.rerender(<I18nProvider><TargetsView {...props} /></I18nProvider>) }
  }
}
