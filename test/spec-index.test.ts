import { readdirSync, readFileSync } from 'node:fs'
import { expect, it } from 'vitest'

const specs = readdirSync('specs', { withFileTypes: true })
  .filter(entry => entry.isDirectory() && /^\d{3}-/.test(entry.name))
  .map(entry => entry.name)

it('lists each spec once with its current status in the index', () => {
  const index = readFileSync('specs/README.md', 'utf8')
  const rows = [...index.matchAll(/^\| \[(\d{3}) .*?\]\(([^)]+)\/spec\.md\) \| (\w+) \|/gm)]
  const listed = rows.map(([, id, folder, status]) => `${id} ${folder} ${status}`)
  const actual = specs.map(folder => {
    const spec = readFileSync(`specs/${folder}/spec.md`, 'utf8')
    const status = spec.match(/^\*\*Status\*\*:\s*(\w+)/m)?.[1]
    return `${folder.slice(0, 3)} ${folder} ${status}`
  })
  expect(listed.sort()).toEqual(actual.sort())
})

it('uses distinct task IDs within each spec', () => {
  for (const folder of specs) {
    const dir = `specs/${folder}`
    if (!readdirSync(dir).includes('tasks.md')) continue
    const tasks = readFileSync(`${dir}/tasks.md`, 'utf8')
    const ids = [...tasks.matchAll(/^\s*[-*] \[[ xX]\] (T\d+\w*)\b/gm)].map(match => match[1])
    expect(ids, folder).toEqual([...new Set(ids)])
  }
})
