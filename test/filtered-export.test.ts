import { executeExportTask } from '../src/core/export-task'
import { ExportPlanRegistry } from '../src/core/export-plan'
import type { ExportTaskRunner } from '../src/main/services/export-runner'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
vi.mock('electron', () => ({ shell: { showItemInFolder: vi.fn() } }))
import { initDB, closeDB, getDB } from '../src/core/db/index'
import { queryByFlowId } from '../src/core/db/events'
import { queryActivityPage } from '../src/core/db/activity-queries'
import { parseQuery } from '../src/core/query/contract'
import { closeHttpBodyIndex } from '../src/core/http-body-index'
import { registerEventsIpc } from '../src/main/ipc/events'
import { registerDataExportIpc } from '../src/main/ipc/data-export'
import { addExportEvent as insertRaw } from './helpers/export-fixtures'
// `deliver` reads a row's target from the stamp ingest leaves on it.
const insertFixture: typeof insertRaw = (table, id, ts, options = {}) => insertRaw(table, id, ts, {
 ...options, data: { _ingest: { target_via: options.targetId === null ? 'none' : 'explicit' }, ...(options.data ?? {}) } })
import { storeBody } from '../src/core/http-body-store'
import { exportBundle } from '../src/core/bundle-export'
import crypto from 'node:crypto'
import { writeDeliveryMark } from '../src/core/delivery/marks'
import { directScope } from './helpers/delivered-fixtures'
import { directActivityRead } from './helpers/direct-activity-read'
function addExportEvent(table: 'events' | 'events_logged', id: string, ts: number, targetId: string, data: Record<string, unknown> = {}): void {
 // `agentType` is the row's kind, not part of its data: a screenshot row is
 // `agentType: 'screenshot'`, which is how the listing and the counts find one.
 const { agentType, ...rest } = data as { agentType?: string }
 insertFixture(table, id, ts, { targetId, agentType: agentType ?? (String(data.subtype ?? '').startsWith('http_') ? 'scanner' : 'shell'), subtype: String(data.subtype ?? 'command_end'), data: rest })
}
// The operator's "do not include": one chained delivery mark, which the planned
// and the direct bundle both read through `deliver`.
function markWithheld(...ids: string[]): void {
 writeDeliveryMark({ decision: 'withhold', reason: 'operator-excluded', selector: { t: 'ids', ids } }, { engagementId: 'eng-1', operatorId: 'op' })
}
let dir: string
let handlers: Map<string, (...args: any[]) => any>
let registry: ExportPlanRegistry
function registerBridge(runTask?: ExportTaskRunner): void {
 registerDataExportIpc({ handle: (name: string, fn: any) => handlers.set(name, fn) } as never,
 { getActiveProject: () => ({ id: 'eng-1', path: dir }) } as never, { planRegistry: registry, runTask })
}
beforeEach(() => {
 dir = fs.mkdtempSync(path.join(os.tmpdir(), 'filtered-export-')); initDB(dir)
 // A scope that covers the targets these cases name, so their rows are answered.
 fs.writeFileSync(path.join(dir, 'config.yaml'), ['engagement:', '  id: eng-1', 'scope:', '  targets:', ...['a.test', 'b.test', 'example.com', 'work.test', 'in.test', 'client.example'].map(t => `    - ${t}`)].join('\n'))
 handlers = new Map()
 registry = new ExportPlanRegistry()
 registerBridge()
})
// closeDB() does not close the body index — it holds its own handle, and on
// Windows that keeps http-body-index.db locked, so the rmSync below throws
// EBUSY and fails a test whose assertions all passed.
afterEach(() => { closeHttpBodyIndex(); closeDB(); fs.rmSync(dir, { recursive: true, force: true }) })
const resolve = async (request: unknown) => await handlers.get('data:resolveExportPlan')!({}, request)
const execute = (id: string) => handlers.get('data:executeExportPlan')!({}, { planId: id })
it('exports all matching rows beyond the screen page and freezes preview membership', async () => {
 getDB().transaction(() => {
  for (let i = 0; i < 520; i++) addExportEvent('events_logged', `match-${i}`, 1000+i, 'EXAMPLE.COM', { subtype: 'command', command: 'canary' })
 })()
 addExportEvent('events', 'wrong', 1300, 'other.test')
 const r=await resolve({format:'json',subset:{kind:'selection',projection:'events',filter:{targetId:'example.com'},query:'canary'}})
 expect(r.ok).toBe(true); expect(r.plan.counts.included).toBe(520)
 addExportEvent('events_logged','late',1200,'example.com',{command:'canary'})
 const result=(await execute(r.plan.id)); expect(result.ok).toBe(true)
 expect(JSON.parse(fs.readFileSync(result.artifactPath,'utf8')).events).toHaveLength(520)
})
it('invalid typed query and unknown selection kind fail rather than export everything', async () => {
 expect((await resolve({format:'json',subset:{kind:'selection',projection:'events',filter:{},query:'session:'}})).ok).toBe(false)
 expect((await resolve({format:'json',subset:{kind:'typo'}})).ok).toBe(false)
})
it('HTTP predicates select complete exchanges before pagination and response-time bounds', async () => {
 getDB().transaction(() => {
 for(let i=0;i<505;i++) {
  addExportEvent('events_logged',`req-${i}`,1000+i,'example.com',{subtype:'http_request_start',flow_id:`f-${i}`,method:'GET',url:'https://example.com/needle',host:'example.com'})
  addExportEvent('events_logged',`res-${i}`,9000+i,'example.com',{subtype:'http_response',flow_id:`f-${i}`,status:404,content_type:'text/plain'})
 }
 })()
 addExportEvent('events_logged','unrelated',1200,'example.com',{subtype:'http_request_start',flow_id:'no',method:'POST',url:'https://example.com/needle'})
 const r=await resolve({format:'har',subset:{kind:'selection',projection:'http',filter:{since:1000,before:1600},http:{method:'GET',statusPrefix:'4',host:'example.com',text:'needle'}}})
 expect(r.ok).toBe(true); expect(r.plan.counts.included).toBe(1010)
 const result=(await execute(r.plan.id)); expect(result.ok).toBe(true)
 const entries=JSON.parse(fs.readFileSync(result.artifactPath,'utf8')).log.entries
 expect(entries).toHaveLength(505); expect(entries.every((e:any)=>e.response.status===404)).toBe(true)
})
it('retains response-only provenance and rejects incompatible HTTP tier/type without widening', async () => {
 addExportEvent('events_logged','response',1000,'example.com',{subtype:'http_response',flow_id:'orphan',status:503,method:'GET',host:'example.com',url:'https://example.com/orphan'})
 const subset={kind:'selection',projection:'http',filter:{},http:{statusPrefix:'5'}}
 const r=await resolve({format:'har',subset}); expect(r.plan.counts.exchanges).toBe(1)
 const file=(await execute(r.plan.id)).artifactPath
 const entry=JSON.parse(fs.readFileSync(file,'utf8')).log.entries[0]
 expect(entry._redlog).toMatchObject({requestEventId:null,responseEventId:'response',incomplete:true})
 for (const filter of [{tier:'chained'},{agentType:'shell'}]) {
  const empty=await resolve({format:'har',subset:{...subset,filter}})
  expect(empty.ok).toBe(true); expect(empty.plan.counts.included).toBe(0)
 }
})
it('chooses latest response for HTTP status and freezes late response updates', async () => {
 addExportEvent('events_logged','request',1000,'example.com',{subtype:'http_request_start',flow_id:'repeat',method:'GET',host:'example.com',url:'https://example.com/'})
 addExportEvent('events_logged','old-response',2000,'example.com',{subtype:'http_response',flow_id:'repeat',status:302})
 addExportEvent('events_logged','new-response',3000,'example.com',{subtype:'http_response',flow_id:'repeat',status:200})
 const r=await resolve({format:'har',subset:{kind:'selection',projection:'http',filter:{},http:{statusPrefix:'2'}}})
 expect(r.ok).toBe(true)
 addExportEvent('events_logged','after-preview',4000,'example.com',{subtype:'http_response',flow_id:'repeat',status:500})
 const entry=JSON.parse(fs.readFileSync((await execute(r.plan.id)).artifactPath,'utf8')).log.entries[0]
 expect(entry.response.status).toBe(200)
 expect(entry._redlog.responseEventId).toBe('new-response')
})

it('exports every long-command companion beyond the preview limit, at the approved snapshot', async () => {
 addExportEvent('events','long-end',100,'example.com',{subtype:'command_end',command:'long-canary',command_id:'long-command',late_output:true})
 // Seed one immutable dataset; independent fsyncs are not the export contract.
 getDB().transaction(() => {
  for(let seq=1;seq<=2005;seq++) addExportEvent(seq%2?'events':'events_logged',`chunk-${seq}`,100+seq,'example.com',{subtype:'command_output',command_id:'long-command',late:true,seq,stdout:`line-${seq}\n`})
 })()
 const r=await resolve({format:'json',subset:{kind:'selection',projection:'events',filter:{},query:'long-canary',excludeHousekeeping:true}})
 expect(r.ok).toBe(true)
 expect(r.plan.counts.included).toBe(2006)
 addExportEvent('events','after-preview-duplicate',1,'example.com',{subtype:'command_output',command_id:'long-command',late:true,seq:1,stdout:'must not replace the approved chunk'})
 addExportEvent('events','after-preview',9999,'example.com',{subtype:'command_output',command_id:'long-command',late:true,seq:2006,stdout:'not approved'})
 const result=(await execute(r.plan.id)); expect(result.ok).toBe(true)
 const exported=JSON.parse(fs.readFileSync(result.artifactPath,'utf8')).events
 expect(exported).toHaveLength(2006)
 expect(exported.some((e:any)=>e.id==='chunk-2005')).toBe(true)
 expect(exported.some((e:any)=>e.id==='after-preview')).toBe(false)
})

function activityFixture() {
 const payload={shell:'zsh',terminalId:'term-one',command_id:'command-one',command:'unique-op'}
 addExportEvent('events','begin',10,'a.test',{...payload,subtype:'command_start'})
 addExportEvent('events','end',20,'a.test',{...payload,subtype:'command_end',stdout:'saved output',io:{ref:'casts/session.cast'}})
 addExportEvent('events_logged','chunk',21,'a.test',{...payload,subtype:'command_output',stdout:'late output'})
 addExportEvent('events','same-session',30,'b.test',{...payload,command_id:'command-two',subtype:'command_end',io:{ref:'casts/session.cast'}})
 addExportEvent('events','other-session',40,'a.test',{...payload,terminalId:'term-two',subtype:'command_end'})
 const parsed=parseQuery('unique-op'); if(!parsed.ok) throw new Error('query')
 const page=queryActivityPage({projectId:'eng-1',parsed:parsed.parsed})
 return {snapshot:page.snapshot,anchorEventId:'begin',projectId:'eng-1'}
}
it('exports an Activity with all companions, freezing late arrivals before preview', async () =>{
 const selected=activityFixture()
 addExportEvent('events','after-list',5,'a.test',{shell:'zsh',terminalId:'term-one',command_id:'command-one',subtype:'command_output',stdout:'not reviewed'})
 const r=await resolve({format:'json',includeOutOfScope:true,subset:{kind:'activity',...selected}})
 expect(r.ok).toBe(true); expect(r.plan.counts.included).toBe(3)
 const out=(await execute(r.plan.id)); expect(out.ok).toBe(true)
 expect(JSON.parse(fs.readFileSync(out.artifactPath,'utf8')).events.map((e:any)=>e.id).sort()).toEqual(['begin','chunk','end'])
})
it('exports only the anchored source Session within the capture namespace', async () =>{
 const selected=activityFixture()
 const r=await resolve({format:'json',includeOutOfScope:true,subset:{kind:'session',...selected}})
 expect(r.ok).toBe(true); expect(r.plan.counts.included).toBe(4)
 const out=(await execute(r.plan.id));expect(out.ok).toBe(true)
 expect(JSON.parse(fs.readFileSync(out.artifactPath,'utf8')).events.some((e:any)=>e.id==='other-session')).toBe(false)
 const nd=await resolve({format:'ndjson',includeOutOfScope:true,subset:{kind:'session',...selected}})
 const ndOut=(await execute(nd.plan.id)); expect(ndOut.ok).toBe(true)
 const lines=fs.readFileSync(ndOut.artifactPath,'utf8').trim().split('\n').slice(0,-1).map(line=>JSON.parse(line))
 expect(lines.map(e=>e.id).sort()).toEqual(['begin','chunk','end','same-session'])
 expect((await resolve({format:'json',subset:{kind:'session',...selected,projectId:'different'}})).ok).toBe(false)
})
// Decision 2026-11-15 §2: a clean scope verdict is a source event of the
// activity it judged, so exporting that activity, or its source session,
// delivers it. A verdict at any other distance stays an activity of its own.
function verdictFixture() {
 const verdict=(id:string,ts:number,cause:string,distance:string)=>insertFixture('events',id,ts,{agentType:'system',subtype:'scope_violation',targetId:'a.test',
  data:{target:'a.test',action:'unique-op',source:'shell',distance,authority:'fact',severity:distance==='in_scope'?'info':'critical',_causes:[cause]}})
 getDB().transaction(()=>{
  verdict('clean',11,'begin','in_scope')
  verdict('excluded',12,'begin','excluded')
  verdict('clean-other',31,'same-session','in_scope')
  verdict('clean-elsewhere',41,'other-session','in_scope')
 })()
 return activityFixture()
}
it('exports an Activity with the clean scope verdict it judged, and not an excluded one', async () =>{
 const selected=verdictFixture()
 const r=await resolve({format:'json',includeOutOfScope:true,subset:{kind:'activity',...selected}})
 expect(r.ok).toBe(true)
 expect([r.plan.counts.examined,r.plan.counts.included]).toEqual([4,4])
 const out=(await execute(r.plan.id)); expect(out.ok).toBe(true)
 expect(JSON.parse(fs.readFileSync(out.artifactPath,'utf8')).events.map((e:any)=>e.id).sort()).toEqual(['begin','chunk','clean','end'])
})
it('exports a source Session with the clean verdicts of its rows', async () =>{
 const selected=verdictFixture()
 const r=await resolve({format:'ndjson',includeOutOfScope:true,subset:{kind:'session',...selected}})
 expect(r.ok).toBe(true)
 expect([r.plan.counts.examined,r.plan.counts.included]).toEqual([6,6])
 const out=(await execute(r.plan.id)); expect(out.ok).toBe(true)
 const lines=fs.readFileSync(out.artifactPath,'utf8').trim().split('\n').slice(0,-1).map(line=>JSON.parse(line))
 expect(lines.map(e=>e.id).sort()).toEqual(['begin','chunk','clean','clean-other','end','same-session'])
})
it('does not silently add cross-target casts or unrelated screenshots to a bounded bundle', async () =>{
 const selected=activityFixture()
 fs.mkdirSync(path.join(dir,'casts'));fs.mkdirSync(path.join(dir,'screenshots'),{recursive:true})
 fs.writeFileSync(path.join(dir,'casts','session.cast'),'{}\n[0,"o","content"]\n')
 fs.writeFileSync(path.join(dir,'screenshots','private.jpg'),'unrelated')
 // The capture reference was present when the operator opened the operation.
 const subset={kind:'activity',...selected}
 const r=await resolve({format:'bundle',includeOutOfScope:true,subset})
 expect(r.ok).toBe(true)
 expect(r.plan.attachments.some((a:any)=>a.id==='screenshots/private.jpg')).toBe(false)
 expect(r.plan.attachments.find((a:any)=>a.kind==='cast')).toMatchObject({status:'excluded-by-policy',attribution:'cross-target',targets:['a.test','b.test']})
 const explicit=await resolve({format:'bundle',includeOutOfScope:true,subset,includeAttachments:['casts/session.cast']})
 expect(explicit.ok).toBe(true)
 expect(explicit.plan.attachments.find((a:any)=>a.kind==='cast').status).toBe('included')
 const out=(await execute(r.plan.id)); expect(out.ok).toBe(true)
 expect(fs.existsSync(path.join(out.artifactPath,'casts','session.cast'))).toBe(false)
})

// Spec 077 FR-046: an attachment follows the rows an export leaves out. A
// recording that holds a marked command does not travel, and the manifest says
// why; a marked screenshot's file is not copied either.
function recordedTerminalFixture(markTerminalRow = true): void {
 addExportEvent('events','term-session',10,'a.test',{subtype:'session_end',terminalId:'term-one',castPath:'casts/session.cast'})
 addExportEvent('events','term-clean',20,'a.test',{subtype:'command_end',terminalId:'term-one',command_id:'clean-command',command:'ls'})
 addExportEvent('events','term-marked',30,'a.test',{subtype:'command_end',terminalId:'term-one',command_id:'marked-command',command:'secret-op'})
 fs.mkdirSync(path.join(dir,'casts'),{recursive:true})
 fs.writeFileSync(path.join(dir,'casts','session.cast'),'{}\n[0,"o","ls"]\n[1,"o","secret-op"]\n')
 fs.mkdirSync(path.join(dir,'screenshots'),{recursive:true})
 fs.writeFileSync(path.join(dir,'screenshots','marked.jpg'),'marked-image')
 addExportEvent('events','shot-marked',40,'a.test',{agentType:'screenshot',subtype:'screenshot',filename:'marked.jpg'})
 if (markTerminalRow) markWithheld('term-marked')
 markWithheld('shot-marked')
}
it('holds back the recording and the screenshot of a marked row, and declares the recording', async () =>{
 recordedTerminalFixture()
 const r=await resolve({format:'bundle',includeOutOfScope:true,subset:{kind:'all'}})
 expect(r.ok).toBe(true)
 expect(r.plan.attachments.find((a:any)=>a.id==='casts/session.cast')).toMatchObject({status:'contains-withheld',withheldRows:1})
 expect(r.plan.attachments.some((a:any)=>a.id==='screenshots/marked.jpg')).toBe(false)
 expect(r.plan.counts.attachmentsIncluded).toBe(0)
 const out=(await execute(r.plan.id)); expect(out.ok).toBe(true)
 expect(fs.existsSync(path.join(out.artifactPath,'casts','session.cast'))).toBe(false)
 expect(fs.existsSync(path.join(out.artifactPath,'screenshots','marked.jpg'))).toBe(false)
 const manifest=JSON.parse(fs.readFileSync(path.join(out.artifactPath,'manifest.json'),'utf8'))
 expect(manifest.omittedAttachments).toContainEqual({path:'casts/session.cast',reason:'contains-withheld'})
})
// Spec 077 FR-046, one decision: a screenshot follows its own row. A row withheld
// as out of scope (tick off) or unanswered (no determined target) takes its file
// with it, in the preview and in the bundle, and the manifest says why. With the
// tick on, the out-of-scope row is delivered and so is its file.
function screenshotsFixture(): void {
 fs.mkdirSync(path.join(dir,'screenshots'),{recursive:true})
 for (const name of ['in.jpg','out.jpg','none.jpg']) fs.writeFileSync(path.join(dir,'screenshots',name),name)
 addExportEvent('events','shot-in',10,'a.test',{agentType:'screenshot',subtype:'screenshot',filename:'in.jpg'})
 addExportEvent('events','shot-out',20,'out.test',{agentType:'screenshot',subtype:'screenshot',filename:'out.jpg'})
 insertFixture('events','shot-none',30,{agentType:'screenshot',subtype:'screenshot',targetId:null,data:{filename:'none.jpg'}})
}
it('a screenshot whose row is out of scope or unanswered does not travel, and the manifest says why', async () =>{
 screenshotsFixture()
 const r=await resolve({format:'bundle',subset:{kind:'all'}})
 expect(r.ok).toBe(true)
 const status=(id:string)=>r.plan.attachments.find((a:any)=>a.id===id)?.status
 expect(status('screenshots/in.jpg')).toBe('included')
 expect(status('screenshots/out.jpg')).toBeUndefined()
 expect(status('screenshots/none.jpg')).toBeUndefined()
 const out=await execute(r.plan.id); expect(out.ok).toBe(true)
 const has=(n:string)=>fs.existsSync(path.join(out.artifactPath,'screenshots',n))
 expect([has('in.jpg'),has('out.jpg'),has('none.jpg')]).toEqual([true,false,false])
 const manifest=JSON.parse(fs.readFileSync(path.join(out.artifactPath,'manifest.json'),'utf8'))
 expect(manifest.omittedAttachments).toEqual([])
 expect(manifest.attachmentScopePolicy.screenshots).toMatchObject({included:1,excludedOutOfScope:1})
})
it('with the tick on, the out-of-scope screenshot travels with its row', async () =>{
 screenshotsFixture()
 const r=await resolve({format:'bundle',includeOutOfScope:true,subset:{kind:'all'}})
 expect(r.ok).toBe(true)
 expect(r.plan.attachments.find((a:any)=>a.id==='screenshots/out.jpg')).toMatchObject({status:'included'})
 const out=await execute(r.plan.id); expect(out.ok).toBe(true)
 const has=(n:string)=>fs.existsSync(path.join(out.artifactPath,'screenshots',n))
 expect([has('in.jpg'),has('out.jpg'),has('none.jpg')]).toEqual([true,true,false])
})
// The direct path (POST /api/export/bundle, and an export task with no
// attachment rows) has no approved preview to consult, so the writer holds the
// same files back itself.
it('holds the same files back on the direct path, with no approved preview', async () =>{
 recordedTerminalFixture()
 const out=exportBundle('eng-1',{outRoot:path.join(dir,'direct'),scope:{targets:['a.test'],excludeTargets:[],personalDomains:[]}})
 expect(fs.existsSync(path.join(out.outDir,'casts','session.cast'))).toBe(false)
 expect(fs.existsSync(path.join(out.outDir,'screenshots','marked.jpg'))).toBe(false)
 expect(out.manifest.omittedAttachments).toContainEqual({path:'casts/session.cast',reason:'contains-withheld'})
})
// A body is the bytes of the row that carries its ref, so a marked row takes
// its body with it — and a body another delivered row still refs stays.
// The direct path holds the same rule; see the two tests below.
it('lists the body of a marked row nowhere, and keeps one another delivered row still refs', async () =>{
 const bytes=crypto.randomBytes(200)
 const ref=storeBody({data:bytes.toString('base64'),encoding:'base64',size:bytes.length,sha256:''})!
 const shared=storeBody({data:Buffer.from('shared').toString('base64'),encoding:'base64',size:6,sha256:''})!
 addExportEvent('events_logged','marked-response',1000,'a.test',{subtype:'http_response',flow_id:'f1',status:200,response_body_ref:ref})
 addExportEvent('events_logged','kept-response',1001,'a.test',{subtype:'http_response',flow_id:'f2',status:200,response_body_ref:shared})
 addExportEvent('events_logged','also-refs',1002,'a.test',{subtype:'http_response',flow_id:'f3',status:200,response_body_ref:shared})
 markWithheld('marked-response')
 markWithheld('also-refs')
 const r=await resolve({format:'bundle',includeOutOfScope:true,subset:{kind:'all'}})
 expect(r.ok).toBe(true)
 expect(r.plan.attachments.some((a:any)=>a.id===`http-bodies/${ref.file}`)).toBe(false)
 expect(r.plan.attachments.find((a:any)=>a.id===`http-bodies/${shared.file}`)).toMatchObject({status:'included'})
 const out=(await execute(r.plan.id)); expect(out.ok).toBe(true)
 expect(fs.existsSync(path.join(out.artifactPath,'http-bodies',ref.file))).toBe(false)
 expect(fs.existsSync(path.join(out.artifactPath,'http-bodies',shared.file))).toBe(true)
})

// The direct path has no approved preview, so the writer decides by itself.
// A body no delivered row refs is not copied.
it('does not copy the body of a marked row on the direct path', async () =>{
 const marked=storeBody({data:crypto.randomBytes(120).toString('base64'),encoding:'base64',size:120,sha256:''})!
 const kept=storeBody({data:Buffer.from('delivered body').toString('base64'),encoding:'base64',size:14,sha256:''})!
 addExportEvent('events_logged','marked-response',1000,'a.test',{subtype:'http_response',flow_id:'f1',status:200,response_body_ref:marked})
 addExportEvent('events_logged','kept-response',1001,'a.test',{subtype:'http_response',flow_id:'f2',status:200,response_body_ref:kept})
 markWithheld('marked-response')
 const out=exportBundle('eng-1',{ ...directScope('a.test'),outRoot:path.join(dir,'direct')})
 expect(fs.existsSync(path.join(out.outDir,'http-bodies',marked.file))).toBe(false)
 expect(fs.existsSync(path.join(out.outDir,'http-bodies',kept.file))).toBe(true)
 // `omittedAttachments` declares the attachments a delivered row refers to and
 // the bundle does not carry. No delivered row refers to this body — the row
 // that did was dropped whole — so there is nothing to declare, and nothing
 // claims it was out of scope.
 expect(out.manifest.omittedAttachments.some((a:{path:string})=>a.path===`http-bodies/${marked.file}`)).toBe(false)
})

// Spec 077 FR-046: a recording is declared `contains-withheld` when this bundle
// would otherwise have carried or listed it. The direct path carries every
// cast; an approved plan lists the ones it approved. A bounded export of one
// activity never listed another terminal's recording, so it must not name it —
// a sealed manifest that does tells the recipient it holds something withheld
// when the export never went near it.
it('does not declare a recording a bounded export never listed', async () =>{
 const payload={shell:'zsh',terminalId:'term-a',command_id:'a-command',command:'unique-op'}
 addExportEvent('events','a-session',9,'a.test',{subtype:'session_end',terminalId:'term-a',castPath:'casts/a.cast'})
 addExportEvent('events','a-begin',10,'a.test',{...payload,subtype:'command_start'})
 addExportEvent('events','a-end',20,'a.test',{...payload,subtype:'command_end',io:{ref:'casts/a.cast'}})
 // A second terminal: its own session row, its own recording, and a marked
 // command the selection never reaches.
 addExportEvent('events','b-session',30,'a.test',{subtype:'session_end',terminalId:'term-b',castPath:'casts/b.cast'})
 addExportEvent('events','b-clean',40,'a.test',{subtype:'command_end',terminalId:'term-b',command_id:'b-clean',command:'ls'})
 addExportEvent('events','b-marked',50,'a.test',{subtype:'command_end',terminalId:'term-b',command_id:'b-marked',command:'secret-op'})
 fs.mkdirSync(path.join(dir,'casts'),{recursive:true})
 fs.writeFileSync(path.join(dir,'casts','a.cast'),'{}\n[0,"o","unique-op"]\n')
 fs.writeFileSync(path.join(dir,'casts','b.cast'),'{}\n[0,"o","ls"]\n[1,"o","secret-op"]\n')
 markWithheld('b-marked')
 const parsed=parseQuery('unique-op'); if(!parsed.ok) throw new Error('query')
 const page=queryActivityPage({projectId:'eng-1',parsed:parsed.parsed})
 const r=await resolve({format:'bundle',includeOutOfScope:true,subset:{kind:'activity',snapshot:page.snapshot,anchorEventId:'a-begin',projectId:'eng-1'}})
 expect(r.ok).toBe(true)
 expect(r.plan.attachments.some((a:any)=>a.id==='casts/b.cast')).toBe(false)
 const out=(await execute(r.plan.id)); expect(out.ok).toBe(true)
 const manifest=JSON.parse(fs.readFileSync(path.join(out.artifactPath,'manifest.json'),'utf8'))
 expect(manifest.omittedAttachments.some((a:any)=>a.path==='casts/b.cast')).toBe(false)
})

// The case the early check was protecting, and it still has to work: the
// session row that names the recording is itself the marked row, so no
// delivered row names the recording at all. The plan lists it
// `contains-withheld`, and the manifest has to say so.
it('declares a recording whose own session row is the marked row', async () =>{
 addExportEvent('events','term-session',10,'a.test',{subtype:'session_end',terminalId:'term-one',castPath:'casts/session.cast'})
 addExportEvent('events','term-clean',20,'a.test',{subtype:'command_end',terminalId:'term-one',command_id:'clean-command',command:'ls'})
 fs.mkdirSync(path.join(dir,'casts'),{recursive:true})
 fs.writeFileSync(path.join(dir,'casts','session.cast'),'{}\n[0,"o","ls"]\n')
 markWithheld('term-session')
 const r=await resolve({format:'bundle',includeOutOfScope:true,subset:{kind:'all'}})
 expect(r.ok).toBe(true)
 expect(r.plan.attachments.find((a:any)=>a.id==='casts/session.cast')).toMatchObject({status:'contains-withheld',withheldRows:1})
 const out=(await execute(r.plan.id)); expect(out.ok).toBe(true)
 const manifest=JSON.parse(fs.readFileSync(path.join(out.artifactPath,'manifest.json'),'utf8'))
 expect(manifest.omittedAttachments).toContainEqual({path:'casts/session.cast',reason:'contains-withheld'})
})

// A pane outlives a project switch, so after A → B → A it holds two recordings
// under one `terminalId` (test/terminal-session-rotation.test.ts). A marked
// `command_start` carries no `io.ref`, so it used to be attributed through the
// pane — last-write-wins — and the recording that actually held the command
// travelled while another one was held back. It names its own recording now.
//
// `markedIn` is the recording the marked command was typed into. Both
// arrangements are tested because the pane lookup's answer depends on the order
// the snapshot is walked in, and only one of them was wrong.
function twoRecordingsFixture(markedIn: 'first' | 'second'): void {
 // The session rows are the terminal's own, written in process: only those
 // say which cast a recording id names (#328).
 const own={source:'builtin-terminal',_ingest:{target_via:'explicit',producer:'in-process'}}
 addExportEvent('events','rec-1-end',10,'a.test',{subtype:'session_end',terminalId:'term-one',recordingId:'rec-1',castPath:'casts/first.cast',...own})
 addExportEvent('events','rec-2-end',30,'a.test',{subtype:'session_end',terminalId:'term-one',recordingId:'rec-2',castPath:'casts/second.cast',...own})
 const marked=markedIn==='first'?{recordingId:'rec-1',ts:20}:{recordingId:'rec-2',ts:40}
 addExportEvent('events','marked-start',marked.ts,'a.test',{subtype:'command_start',terminalId:'term-one',recordingId:marked.recordingId,command_id:'secret-command',command:'secret-op'})
 addExportEvent('events','clean-end',markedIn==='first'?40:20,'a.test',{subtype:'command_end',terminalId:'term-one',recordingId:markedIn==='first'?'rec-2':'rec-1',command_id:'clean-command',command:'ls'})
 fs.mkdirSync(path.join(dir,'casts'),{recursive:true})
 fs.writeFileSync(path.join(dir,'casts','first.cast'),'{}\n[0,"o","secret-op"]\n')
 fs.writeFileSync(path.join(dir,'casts','second.cast'),'{}\n[0,"o","ls"]\n')
 markWithheld('marked-start')
}
for (const [markedIn,held,kept] of [['first','first.cast','second.cast'],['second','second.cast','first.cast']] as const)
 it(`holds back the recording a marked command was typed into, not the pane's other one (${markedIn})`, async () =>{
 twoRecordingsFixture(markedIn)
 const r=await resolve({format:'bundle',includeOutOfScope:true,subset:{kind:'all'}})
 expect(r.ok).toBe(true)
 expect(r.plan.attachments.find((a:any)=>a.id===`casts/${held}`)).toMatchObject({status:'contains-withheld',withheldRows:1})
 expect(r.plan.attachments.find((a:any)=>a.id===`casts/${kept}`)).toMatchObject({status:'included'})
 const out=(await execute(r.plan.id)); expect(out.ok).toBe(true)
 expect(fs.existsSync(path.join(out.artifactPath,'casts',held))).toBe(false)
 expect(fs.existsSync(path.join(out.artifactPath,'casts',kept))).toBe(true)
 const manifest=JSON.parse(fs.readFileSync(path.join(out.artifactPath,'manifest.json'),'utf8'))
 expect(manifest.omittedAttachments).toContainEqual({path:`casts/${held}`,reason:'contains-withheld'})
})

// A command on a host the scope does not list (`curl http://127.0.0.1:8000/admin`)
// is out of scope and left out of the export, and the recording it was typed
// into still travels: only a withhold mark holds a recording back.
function defaultScopeTerminalFixture(): void {
 addExportEvent('events','term-session',10,'client.example',{subtype:'session_end',terminalId:'term-one',castPath:'casts/t.cast'})
 addExportEvent('events','term-client',20,'client.example',{subtype:'command_end',terminalId:'term-one',command_id:'client-command',command:'ls'})
 addExportEvent('events','term-loopback',30,'127.0.0.1',{subtype:'command_end',terminalId:'term-one',command_id:'loopback-command',command:'curl http://127.0.0.1:8000/admin'})
 fs.mkdirSync(path.join(dir,'casts'),{recursive:true})
 fs.writeFileSync(path.join(dir,'casts','t.cast'),'{}\n[0,"o","ls"]\n[1,"o","curl http://127.0.0.1:8000/admin"]\n')
}
it('carries the recording of a terminal that also ran an out-of-scope command', async () =>{
 defaultScopeTerminalFixture()
 // 127.0.0.1 is not in the scope's targets: its command is out of scope and withheld.
 const r=await resolve({format:'bundle',subset:{kind:'all'}})
 expect(r.ok).toBe(true)
 expect(r.plan.attachments.find((a:any)=>a.id==='casts/t.cast')).toMatchObject({status:'included'})
 expect(r.plan.counts.outOfScope).toBe(1)
 const out=(await execute(r.plan.id)); expect(out.ok).toBe(true)
 expect(fs.existsSync(path.join(out.artifactPath,'casts','t.cast'))).toBe(true)
 const manifest=JSON.parse(fs.readFileSync(path.join(out.artifactPath,'manifest.json'),'utf8'))
 expect(manifest.omittedAttachments.some((a:any)=>a.path==='casts/t.cast')).toBe(false)
})

it('counts only the marked command of a terminal that also ran one on a personal domain', async () =>{
 defaultScopeTerminalFixture()
 markWithheld('term-client')
 const r=await resolve({format:'bundle',includeOutOfScope:true,subset:{kind:'all'}})
 expect(r.ok).toBe(true)
 expect(r.plan.attachments.find((a:any)=>a.id==='casts/t.cast')).toMatchObject({status:'contains-withheld',withheldRows:1})
})

// A mark that lands inside an approved recording after the preview is refused
// for what it is. It used to surface as `attachment-content`, which names the
// wrong cause.
//
// This case is the marked row being itself in the selection; a delivery mark
// written after the plan's basis is refused before anything is re-delivered. The case the recording rule exists
// for — a mark on a row the selection never reached — is the test below.
it('refuses with policy-changed/delivery-mark when a mark lands inside an approved recording', async () =>{
 recordedTerminalFixture(false)
 const r=await resolve({format:'bundle',includeOutOfScope:true,subset:{kind:'all'}})
 expect(r.ok).toBe(true)
 expect(r.plan.attachments.find((a:any)=>a.id==='casts/session.cast')).toMatchObject({status:'included'})
 markWithheld('term-marked')
 expect(await execute(r.plan.id)).toMatchObject({ok:false,error:'policy-changed',check:'delivery-mark'})
})

// A bounded export can add a recording explicitly, and that recording holds
// every command typed in its terminal — including one the selection never
// reached. A mark on that one is still a mark inside a recording the plan
// approved as included, so it is refused for that reason and not as a changed
// attachment.
it('refuses with policy-changed/delivery-mark when a mark lands inside a recording the plan included', async () =>{
 const payload={shell:'zsh',terminalId:'term-one',command_id:'clean-command',command:'unique-op'}
 addExportEvent('events','begin',10,'a.test',{...payload,subtype:'command_start'})
 addExportEvent('events','term-session',11,'a.test',{subtype:'session_end',terminalId:'term-one',castPath:'casts/session.cast'})
 addExportEvent('events','end',20,'a.test',{...payload,subtype:'command_end',io:{ref:'casts/session.cast'}})
 // Outside the activity's selection: a second command in the same terminal.
 addExportEvent('events','other-command',40,'a.test',{subtype:'command_end',terminalId:'term-one',command_id:'other-command',command:'unrelated'})
 fs.mkdirSync(path.join(dir,'casts'),{recursive:true})
 fs.writeFileSync(path.join(dir,'casts','session.cast'),'{}\n[0,"o","unique-op"]\n')
 const parsed=parseQuery('unique-op'); if(!parsed.ok) throw new Error('query')
 const page=queryActivityPage({projectId:'eng-1',parsed:parsed.parsed})
 const r=await resolve({format:'bundle',includeOutOfScope:true,subset:{kind:'activity',snapshot:page.snapshot,anchorEventId:'begin',projectId:'eng-1'},includeAttachments:['casts/session.cast']})
 expect(r.ok).toBe(true)
 expect(r.plan.attachments.find((a:any)=>a.id==='casts/session.cast')).toMatchObject({status:'included'})
 markWithheld('other-command')
 expect(await execute(r.plan.id)).toMatchObject({ok:false,error:'policy-changed',check:'delivery-mark'})
})

it('invalidates a reviewed operation when an event is marked private before execution', async () =>{
 const selected=activityFixture()
 const r=await resolve({format:'json',subset:{kind:'activity',...selected}})
 expect(r.ok).toBe(true)
 markWithheld('end')
 expect((await execute(r.plan.id))).toMatchObject({ok:false,error:'policy-changed'})
})
it('freezes selected cast prefixes and parts while a source session keeps recording', async () =>{
 const selected=activityFixture()
 fs.mkdirSync(path.join(dir,'casts'))
 const first=path.join(dir,'casts','session.cast')
 fs.writeFileSync(first,'{}\n[0,"o","reviewed"]\n')
 const reviewed=fs.readFileSync(first,'utf8')
 const r=await resolve({format:'bundle',includeOutOfScope:true,subset:{kind:'session',...selected},includeAttachments:['casts/session.cast']})
 expect(r.ok).toBe(true)
 fs.appendFileSync(first,'[1,"o","not reviewed"]\n')
 fs.writeFileSync(path.join(dir,'casts','session.part000001.cast'),'{}\n[2,"o","new part"]\n')
 const out=(await execute(r.plan.id));expect(out.ok).toBe(true)
 expect(fs.readFileSync(path.join(out.artifactPath,'casts','session.cast'),'utf8')).toBe(reviewed)
 expect(fs.existsSync(path.join(out.artifactPath,'casts','session.part000001.cast'))).toBe(false)
})

it('rejects bytes changed during bundle copying rather than declaring a successful delivery', async () =>{
 const selected=activityFixture()
 fs.mkdirSync(path.join(dir,'casts'))
 fs.writeFileSync(path.join(dir,'casts','session.cast'),'{}\n[0,"o","reviewed"]\n')
 const r=await resolve({format:'bundle',includeOutOfScope:true,subset:{kind:'activity',...selected},includeAttachments:['casts/session.cast']})
 expect(r.ok).toBe(true)
 // Corrupt the copy at the core kernel seam; mocks cannot cross a Worker.
 registerBridge(async task => executeExportTask(task))
 const original=fs.copyFileSync
 const copy=vi.spyOn(fs,'copyFileSync').mockImplementation((source,destination,mode)=>{
   original(source,destination,mode)
   if(String(source).endsWith('session.cast')) fs.writeFileSync(destination,fs.readFileSync(destination,'utf8').replace('reviewed','MODIFIED'))
 })
 try { expect((await execute(r.plan.id))).toMatchObject({ok:false,error:'source-unavailable'}) }
 finally { copy.mockRestore() }
})

it('keeps Claude Code and Codex sessions separate even when their session names collide', async () =>{
 for(const [id,provider,subtype] of [
  ['claude-prompt','claude-code','user_message'],['claude-answer','claude-code','assistant_message'],['codex-prompt','codex','user_message']
 ]) insertFixture('events',id,10,{agentType:'agent',subtype,targetId:'a.test',data:{agent:provider,session_id:'shared-name',message:'synthetic'}})
 const parsed=parseQuery('');if(!parsed.ok) throw new Error('query')
 const snapshot=queryActivityPage({projectId:'eng-1',parsed:parsed.parsed}).snapshot
 const r=await resolve({format:'json',subset:{kind:'session',projectId:'eng-1',anchorEventId:'claude-prompt',snapshot}})
 expect(r.ok).toBe(true);expect(r.plan.counts.included).toBe(2)
 const out=(await execute(r.plan.id));expect(out.ok).toBe(true)
 expect(JSON.parse(fs.readFileSync(out.artifactPath,'utf8')).events.map((e:any)=>e.id).sort()).toEqual(['claude-answer','claude-prompt'])
})
it('freezes SSE companions with their approved HTTP exchange', async () => {
 addExportEvent('events_logged','sse-request',1000,'example.com',{subtype:'http_request_start',flow_id:'sse',method:'GET',url:'https://example.com/events'})
 addExportEvent('events_logged','sse-part-1',1001,'example.com',{subtype:'http_response_chunk',flow_id:'sse',seq:1,response_body:{data:'first',encoding:'text',size:5}})
 const r=await resolve({format:'json',subset:{kind:'selection',projection:'http',filter:{}}})
 expect(r.ok).toBe(true);expect(r.plan.counts.included).toBe(2)
 addExportEvent('events_logged','sse-part-2',1002,'example.com',{subtype:'http_response_chunk',flow_id:'sse',seq:2})
 const result=(await execute(r.plan.id))
 expect(result.ok).toBe(true)
 const text=fs.readFileSync(result.artifactPath,'utf8')
 expect(text).toContain('sse-part-1');expect(text).not.toContain('sse-part-2')
})

it('keeps the response pair reachable after more than ten SSE segments', async () => {
 addExportEvent('events_logged','pair-request',1000,'example.com',{subtype:'http_request_start',flow_id:'long-sse'})
 for(let n=0;n<20;n++) addExportEvent('events_logged',`pair-part-${n}`,1001+n,'example.com',{subtype:'http_response_chunk',flow_id:'long-sse',seq:n+1})
 addExportEvent('events_logged','pair-response',1030,'example.com',{subtype:'http_response',flow_id:'long-sse'})
 expect(queryByFlowId('long-sse').map(event=>event.id)).toEqual(['pair-request','pair-response'])
})
// #461, through a real plan: a time-range HAR carries every logged scanner
// row in the range, so segments whose request and response were never saved
// reach the exporter. They used to be dropped there; the file now holds them,
// and a segment saved after the preview stays out.
it('delivers a stream-only flow in the HAR it previewed, and nothing saved after', async () => {
 addExportEvent('events_logged','lone-1',1000,'example.com',{subtype:'http_response_chunk',flow_id:'lone',seq:1,offset:0,url:'https://example.com/events',response_body:{data:'ZGF0YQ==',encoding:'base64',size:4}})
 insertFixture('events_logged','lone-ws',1001,{targetId:'example.com',agentType:'scanner',subtype:'ws_message',data:{flow_id:'lone-socket',message_count:1,direction:'server',message_type:'binary',size:2,ws_body:{data:'AP8=',encoding:'base64',size:2}}})
 const r=await resolve({format:'har',subset:{kind:'time-range',since:900,before:2000}})
 expect(r.ok).toBe(true); expect(r.plan.counts.included).toBe(2)
 addExportEvent('events_logged','lone-2',1002,'example.com',{subtype:'http_response_chunk',flow_id:'lone',seq:2,offset:4,response_body:{data:'eA==',encoding:'base64',size:1}})
 const result=(await execute(r.plan.id)); expect(result.ok).toBe(true)
 const log=JSON.parse(fs.readFileSync(result.artifactPath,'utf8')).log
 expect(log.entries).toEqual([])
 const flows=Object.fromEntries(log._redlog.partialFlows.map((f:any)=>[f.flowId,f]))
 expect(flows.lone.streamChunks.map((c:any)=>[c.eventId,c.body.text])).toEqual([['lone-1','ZGF0YQ==']])
 expect(Buffer.from(flows['lone-socket'].webSocketMessages[0].body.text,'base64')).toEqual(Buffer.from([0,255]))
})
// #461: the preview of such a HAR names the stream-only flows, and the same
// exclusions hold for them as for any exchange — a withheld segment is not in
// the file, and neither is an out-of-scope one.
it('previews stream-only flows and leaves out a marked segment and an out-of-scope one', async () => {
 fs.writeFileSync(path.join(dir,'config.yaml'),'scope:\n  targets: [in.test]\n')
 const chunk=(id:string,ts:number,flow:string,host:string,seq:number,data:string)=>insertFixture('events_logged',id,ts,{targetId:host,agentType:'scanner',subtype:'http_response_chunk',
  data:{flow_id:flow,seq,offset:0,url:`https://${host}/events`,response_body:{data,encoding:'base64',size:3}}})
 chunk('in-1',1000,'in-flow','in.test',1,'aW4x')
 chunk('in-2',1001,'in-flow','in.test',2,'aW4y')
 chunk('out-1',1002,'out-flow','out.test',1,'T1VU')
 chunk('kept-1',1004,'kept-flow','in.test',1,'a2VwdA==')
 addExportEvent('events_logged','req',1003,'in.test',{subtype:'http_request_start',flow_id:'whole',method:'GET',url:'https://in.test/'})
 markWithheld('in-2')
 const r=await resolve({format:'har',subset:{kind:'time-range',since:900,before:2000}})
 expect(r.ok).toBe(true)
 // A mark on one segment withholds its whole flow (FR-008): in-1 and in-2 both.
 expect(r.plan.counts).toMatchObject({examined:5,included:2,operatorExcluded:2,outOfScope:1,partialHttpFlows:1})
 const log=JSON.parse(fs.readFileSync((await execute(r.plan.id)).artifactPath,'utf8')).log
 const flows=Object.fromEntries(log._redlog.partialFlows.map((f:any)=>[f.flowId,f]))
 expect(flows['in-flow']).toBeUndefined()
 expect(flows['kept-flow'].streamChunks.map((c:any)=>c.eventId)).toEqual(['kept-1'])
 expect(flows['kept-flow'].streamChunks[0].body.text).toBe('a2VwdA==')
 expect(flows['out-flow']).toBeUndefined()
 expect(JSON.stringify(log)).not.toContain('T1VU')
 expect(log.entries).toHaveLength(1)
})
// #461: the HAR the HTTP view offers is built from requests and responses, so
// a stream-only flow is not in it. The preview counts the ones its filter
// would have reached instead of leaving them out silently.
it('counts the stream-only flows an HTTP-view HAR leaves out, by the filter they can answer', async () => {
 const chunk=(id:string,ts:number,flow:string,host:string)=>insertFixture('events_logged',id,ts,{targetId:host,agentType:'scanner',subtype:'http_response_chunk',
  data:{flow_id:flow,seq:1,offset:0,url:`https://${host}/events`,response_body:{data:'eA==',encoding:'base64',size:1}}})
 chunk('a-1',1000,'a-flow','a.test'); chunk('a-2',1001,'a-flow','a.test'); chunk('b-1',1002,'b-flow','b.test')
 addExportEvent('events_logged','req',1003,'a.test',{subtype:'http_request_start',flow_id:'whole',method:'GET',url:'https://a.test/'})
 addExportEvent('events_logged','res',1004,'a.test',{subtype:'http_response',flow_id:'whole',method:'GET',url:'https://a.test/',status:200})
 const view=async (http:Record<string,string>)=>await resolve({format:'har',subset:{kind:'selection',projection:'http',filter:{},http:{text:'',...http}}})
 expect((await view({})).plan.counts).toMatchObject({exchanges:1,partialHttpFlows:0,partialHttpFlowsOutside:2})
 expect((await view({host:'b.test'})).plan.counts.partialHttpFlowsOutside).toBe(1)
 expect((await view({text:'a.test/ev'})).plan.counts.partialHttpFlowsOutside).toBe(1)
 expect((await view({method:'GET'})).plan.counts.partialHttpFlowsOutside).toBe(0)
})
// #461: a segment whose bytes live in a sidecar is delivered as the bytes the
// event recorded — checked by their hash — and a sidecar changed on disk after
// the preview fails the export rather than shipping other bytes under the
// original event's name.
it('delivers sidecar stream segments by their recorded hash, and refuses changed bytes', async () => {
 const bytes=crypto.randomBytes(6000)
 const ref=storeBody({data:bytes.toString('base64'),encoding:'base64',size:bytes.length,sha256:''})!
 insertFixture('events_logged','big-1',1000,{targetId:'example.com',agentType:'scanner',subtype:'http_response_chunk',
  data:{flow_id:'big',seq:1,offset:0,url:'https://example.com/stream',response_body_ref:ref}})
 const intact=await resolve({format:'har',subset:{kind:'time-range',since:900,before:2000}})
 const delivered=JSON.parse(fs.readFileSync((await execute(intact.plan.id)).artifactPath,'utf8')).log._redlog.partialFlows[0].streamChunks[0]
 expect(delivered.eventId).toBe('big-1')
 expect(crypto.createHash('sha256').update(Buffer.from(delivered.body.text,'base64')).digest('hex')).toBe(ref.sha256)
 const changed=await resolve({format:'har',subset:{kind:'time-range',since:900,before:2000}})
 const sidecar=path.join(dir,'http-bodies',ref.file)
 fs.chmodSync(sidecar,0o644); fs.writeFileSync(sidecar,Buffer.alloc(bytes.length))
 const result=(await execute(changed.plan.id))
 expect(result.ok).toBe(false)
 expect(result.error).toBe('source-unavailable')
})

// #291 R14: the capture gaps inside the exported selection are in the plan's
// counts and so in the manifest beside the artifact; one outside it is not.
it('counts the capture gaps inside the selection, and carries them into the manifest', async () => {
 const gap=(id:string,ts:number,agentType:string,data:Record<string,unknown>)=>insertFixture('events_logged',id,ts,{agentType,subtype:'capture_gap',targetId:'a.test',data})
 gap('in-full',1000,'scanner',{reason:'queue-full',skipped_units:12})
 gap('in-unconfirmed',1001,'scanner',{reason:'delivery-unconfirmed',capture_delivery:'unknown'})
 gap('in-nocount',1002,'scanner',{reason:'project-switched'})
 gap('out-full',5000,'scanner',{reason:'queue-full',skipped_units:99})
 const r=await resolve({format:'json',subset:{kind:'time-range',since:900,before:2000}})
 expect(r.ok).toBe(true)
 expect(r.plan.counts.captureGaps).toEqual([
  {reason:'delivery-unconfirmed',gaps:1,skippedUnits:0,unknownAmount:1},
  {reason:'project-switched',gaps:1,skippedUnits:0,unknownAmount:1},
  {reason:'queue-full',gaps:1,skippedUnits:12,unknownAmount:0}
 ])
 const manifest=JSON.parse(fs.readFileSync(`${(await execute(r.plan.id)).artifactPath}.manifest.json`,'utf8'))
 expect(manifest.actualCounts.captureGaps).toEqual(r.plan.counts.captureGaps)
 expect((await resolve({format:'json',subset:{kind:'time-range',since:3000,before:6000}})).plan.counts.captureGaps).toEqual([{reason:'queue-full',gaps:1,skippedUnits:99,unknownAmount:0}])
})
// HAR is offered on every page, so it is planned for the selection any page
// contributes: the whole project carries every exchange, and an event
// selection carries the exchanges among its rows — whole, request and
// response, even when only one of them matched.
it('plans HAR for the whole project and for an event selection, counting exchanges', async () => {
 getDB().transaction(() => {
  addExportEvent('events_logged','req-a',1000,'a.test',{subtype:'http_request_start',flow_id:'fa',method:'GET',url:'https://a.test/needle',host:'a.test'})
  addExportEvent('events_logged','res-a',5000,'a.test',{subtype:'http_response',flow_id:'fa',status:200,content_type:'text/plain'})
  addExportEvent('events_logged','req-b',1100,'b.test',{subtype:'http_request_start',flow_id:'fb',method:'GET',url:'https://b.test/',host:'b.test'})
  addExportEvent('events_logged','res-b',1200,'b.test',{subtype:'http_response',flow_id:'fb',status:404,content_type:'text/plain'})
  addExportEvent('events_logged','cmd',1050,'a.test',{subtype:'command_end',command:'curl a.test'})
 })()
 const all=await resolve({format:'har',subset:{kind:'all'}})
 expect(all.ok).toBe(true); expect(all.plan.counts.exchanges).toBe(2)
 const subset={kind:'selection',projection:'events',filter:{hidePersonal:true,targetId:'a.test',since:900,before:1500}}
 const r=await resolve({format:'har',subset})
 expect(r.ok).toBe(true)
 expect(r.plan.counts).toMatchObject({exchanges:1,included:2})
 const entries=JSON.parse(fs.readFileSync((await execute(r.plan.id)).artifactPath,'utf8')).log.entries
 expect(entries).toHaveLength(1)
 expect(entries[0].request.url).toBe('https://a.test/needle'); expect(entries[0].response.status).toBe(200)
 const none=await resolve({format:'har',subset:{kind:'selection',projection:'events',filter:{agentType:'shell'}}})
 expect(none.ok).toBe(true); expect(none.plan.counts).toMatchObject({exchanges:0,included:0})
})

it('keeps explicitly in-scope loopback in Activity, HTTP, Loot, counts and both export ranges', async () => {
 const scope = { targets: ['127.0.0.0/30'], excludeTargets: ['127.0.0.2'], personalDomains: ['127.0.0.0/8'] }
 fs.writeFileSync(path.join(dir, 'config.yaml'), JSON.stringify({ scope }))
 for (const n of [1, 2, 4]) {
  const targetId = `127.0.0.${n}`
  addExportEvent('events', `cmd-${n}`, 100 + n, targetId, { subtype: 'command_end', command: 'test', command_id: `cmd-${n}` })
  addExportEvent('events_logged', `http-${n}`, 200 + n, targetId, { subtype: 'http_request_start', flow_id: `flow-${n}`, host: targetId })
  insertFixture('events', `loot-${n}`, 300 + n, { targetId, agentType: 'loot', subtype: 'loot_detected', data: { matches: [{}] } })
 }
 registerEventsIpc({ handle: (name: string, fn: (...args: any[]) => any) => handlers.set(name, fn) } as never,
  { getActiveProject: () => ({ id: 'eng-1', path: dir }), getCurrentEngagementId: () => 'eng-1', readActivity: directActivityRead } as never)
 const call = (channel: string, request: unknown) => handlers.get(channel)!({}, request)
 const filter = { hidePersonal: true }
 const parsed = parseQuery('')
 if (!parsed.ok) throw new Error('query')
 const activity = await call('events:activityPage', { projectId: 'eng-1', parsed: parsed.parsed, filter: { ...filter, agentType: 'shell' } })
 expect(activity.totalGroups, 'Activity shows and counts the in-scope command').toBe(1)
 expect(call('events:queryHttpFlowPage', filter)).toMatchObject({ flowCount: 1, items: [{ id: 'http-1' }] })
 expect(call('events:queryPage', { ...filter, agentType: 'loot' })).toMatchObject({ items: [{ id: 'loot-1' }] })
 expect(call('events:count', { filter })).toBe(3)
 expect(call('loot:getCount', {})).toBe(1)

 // Each export leaves a seal row (Spec 077 ruling 25), a system row that every
 // later plan delivers: the second export carries the first one's.
 const subsets = [{ kind: 'all' }, { kind: 'selection', projection: 'events', filter: { hidePersonal: true } }]
 for (const [earlier, subset] of subsets.entries()) {
  const result = await resolve({ format: 'json', subset })
  expect(result.ok).toBe(true)
  // One more: the scope version the first plan wrote (Spec 077 FR-115).
  expect(result.plan.counts.included).toBe(4 + earlier)
  const written = await execute(result.plan.id)
  expect(written.ok).toBe(true)
  const sealIds = new Set((getDB().prepare("SELECT id FROM events WHERE subtype IN ('export_sealed', 'config_changed')").all() as Array<{ id: string }>).map((row) => row.id))
  const ids = JSON.parse(fs.readFileSync(written.artifactPath, 'utf8')).events.map((e: { id: string }) => e.id) as string[]
  expect(ids.filter((id) => !sealIds.has(id)).sort()).toEqual(['cmd-1', 'http-1', 'loot-1'])
  sealIds.clear()
  for (const row of getDB().prepare("SELECT id FROM events WHERE subtype = 'export_sealed'").all() as Array<{ id: string }>) sealIds.add(row.id)
  expect(ids.filter((id) => sealIds.has(id))).toHaveLength(earlier)
 }
})

it.each(['unreadable', 'invalid'] as const)('keeps loopback visible, and delivers nothing but the mark, when the scope file is %s', async state => {
 const scopeFile = path.join(dir, 'scope.json')
 fs.writeFileSync(scopeFile, '["127.0.0.1"]')
 fs.writeFileSync(path.join(dir, 'config.yaml'), JSON.stringify({
  scope: { scopeFile, personalDomains: ['127.0.0.0/8', 'personal.test'] }
 }))
 addExportEvent('events', 'loopback', 101, '127.0.0.1')
 addExportEvent('events', 'private', 102, 'personal.test')
 addExportEvent('events', 'withheld', 103, 'work.test')
 registerEventsIpc({ handle: (name: string, fn: (...args: any[]) => any) => handlers.set(name, fn) } as never,
  { getActiveProject: () => ({ id: 'eng-1', path: dir }) } as never)
 const call = (channel: string, request: unknown) => handlers.get(channel)!({}, request)
 markWithheld('withheld')

 const request = { format: 'json', subset: { kind: 'all' } }
 const readable = await resolve(request)
 expect(readable).toMatchObject({
  // The loopback row, the mark, and the scope version the plan wrote first
  // (Spec 077 FR-115).
  ok: true, plan: { scopeFile, scopeFileState: 'ok', counts: { included: 3, outOfScope: 1, operatorExcluded: 1 } }
 })

 if (state === 'unreadable') fs.unlinkSync(scopeFile)
 else fs.writeFileSync(scopeFile, '{')
 const filter = { hidePersonal: true }
 // The screen's own rows: the mark is a system row beside them.
 expect(call('events:queryPage', filter).items.filter((event: { agentType: string }) => event.agentType !== 'system').map((event: { id: string }) => event.id).sort()).toEqual(['loopback', 'withheld'])
 // The two rows, the mark and the scope version.
 expect(call('events:count', { filter })).toBe(4)

 const failed = await resolve(request)
 expect(failed).toMatchObject({
  // No scope is in force: no row is in scope, so both are asked about and withheld.
  // The file's entries are gone from the effective scope, so the plan wrote a
  // second scope version: the mark and the two versions leave.
  ok: true, plan: { scopeFile, scopeFileState: state, counts: { included: 3, unanswered: 2, outOfScope: 0, operatorExcluded: 1 } }
 })
 const selection = await resolve({ ...request, subset: { kind: 'selection', projection: 'events', filter } })
 expect(selection).toMatchObject({
  // the screen filter hides the personal-domain row before delivery sees it
  ok: true, plan: { scopeFileState: state, counts: { included: 3, unanswered: 1, operatorExcluded: 1 } }
 })
 for (const result of [failed, selection]) {
  const written = await execute(result.plan.id)
  expect(written.ok).toBe(true)
  const events = JSON.parse(fs.readFileSync(written.artifactPath, 'utf8')).events as Array<{ agentType: string; data: { subtype: string } }>
  expect(events.map((event) => `${event.agentType}:${event.data.subtype}`).sort()).toEqual(['system:config_changed', 'system:config_changed', 'system:delivery_mark'])
 }
})
