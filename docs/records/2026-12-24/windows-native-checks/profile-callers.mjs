import fs from 'node:fs'
const prof = JSON.parse(fs.readFileSync(process.argv[2], 'utf8'))
const byId = new Map(prof.nodes.map((n) => [n.id, n])); const parent = new Map()
for (const n of prof.nodes) for (const c of n.children ?? []) parent.set(c, n.id)
const name = (n) => `${n.callFrame.functionName || '(anonymous)'}@${n.callFrame.url.split(/[\\/]/).slice(-1)[0]}:${n.callFrame.lineNumber + 1}`
const self = new Map()
prof.samples.forEach((id, i) => self.set(id, (self.get(id) ?? 0) + (prof.timeDeltas[i] ?? 0)))
const stacks = new Map()
for (const [id, t] of self) {
  const n = byId.get(id)
  if (n.callFrame.url !== '' || n.callFrame.functionName !== '') continue
  const chain = []; let p = parent.get(id)
  while (p !== undefined && chain.length < 7) { const pn = byId.get(p); if (pn.callFrame.functionName !== '(root)') chain.push(name(pn)); p = parent.get(p) }
  const k = chain.join(' < ')
  stacks.set(k, (stacks.get(k) ?? 0) + t)
}
for (const [k, v] of [...stacks.entries()].sort((a, b) => b[1] - a[1]).slice(0, 6)) console.log(`${(v / 1000).toFixed(0)}ms  ${k}`)
