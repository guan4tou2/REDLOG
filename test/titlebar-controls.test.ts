// B5: the title bar holds the project name, export and the capture browser,
// and is one row at every width. The evidence verbs it used to carry are a
// shortcut and a palette action each, and a button on their own page.
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

const src = (p: string): string => readFileSync(join(__dirname, '..', p), 'utf8')
const app = src('src/renderer/src/App.tsx')
const strip = app.slice(app.indexOf('data-testid="titlebar-leave-project"') - 2000, app.indexOf('{/* Body */}'))

describe('the title bar (B5)', () => {
  it('carries the project, export and the capture browser, and nothing else', () => {
    expect(strip).toContain('<ExportMenu')
    expect(strip).toContain('<LaunchBrowserButton')
    for (const gone of ['titlebar-screenshot', 'titlebar-add-file', "t('app.mark')"]) expect(strip, gone).not.toContain(gone)
  })

  it('is one row: nothing in it wraps', () => {
    expect(strip).not.toContain('flex-wrap')
    expect(strip).toContain('h-10')
  })

  it('leaves each evidence verb a way in without it', () => {
    const palette = src('src/renderer/src/components/CommandPalette.tsx')
    for (const id of ['action:marker', 'action:screenshot', 'action:addArtifact']) expect(palette, id).toContain(`id: '${id}'`)
    expect(app).toContain("addEventListener('redlog:open-marker'")
    expect(src('src/renderer/src/components/EvidencePage.tsx')).toContain('data-testid="evidence-add-file"')
  })
})
