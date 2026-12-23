import { contentState, streamedCommandId } from '../../../core/content-contract'
import { useFocusTrap } from '../lib/useFocusTrap'
import { useEffect, useRef, useState } from 'react'
import type { CommandOutputState, ContentAnchor, ContentDescriptor, ContentFindCursor, ContentWindow, ContentUnavailable } from '../../../core/content-contract'
import { OUTPUT_NOTE_KEY } from '../lib/commandOutputNote'
import { safeDisplay, hasUnsafeText } from '../lib/evidenceText'
import { useI18n } from '../i18n'
import { useReadState } from '../lib/readState'
import { Button } from './Button'
import { CopyButton } from './CopyButton'
import { toast } from './Toast'
import { isComposing } from '../lib/ime'
import { commandStreamText, useCommandStream } from '../lib/lateOutput'
import { ansiClass, parseAnsi, viewLines } from '../lib/contentView'

/** A display option's pressed state, as the first-run route choice draws it. */
const PRESSED = 'aria-pressed:border-redlog-accent aria-pressed:bg-redlog-accent/10'

const STREAM_STATUS_KEY = {
  running: 'timeline.detail.lateRunning',
  done: 'timeline.detail.lateDone',
  incomplete: 'timeline.detail.lateTruncated',
  preview: 'content.streamPreview'
} as const

/** `text` with each literal occurrence of `needle` marked. */
function Highlighted({ text, needle, markClass }: { text: string; needle: string; markClass?: string }): JSX.Element {
  if (!needle) return <span className={markClass}>{safeDisplay(text)}</span>
  const parts: JSX.Element[] = []
  let at = 0
  for (let i = text.indexOf(needle); i >= 0; i = text.indexOf(needle, i + needle.length)) {
    if (i > at) parts.push(<span key={`t${at}`} className={markClass}>{safeDisplay(text.slice(at, i))}</span>)
    parts.push(<mark key={`m${i}`} className={`bg-redlog-accent/25 text-redlog-text ${markClass ?? ''}`.trim()}>{safeDisplay(needle)}</mark>)
    at = i + needle.length
  }
  if (at < text.length) parts.push(<span key={`t${at}`} className={markClass}>{safeDisplay(text.slice(at))}</span>)
  return <>{parts}</>
}

/** The section drawn line by line, for the reader's display options (A3). */
function LineView({ text, needle, grep, numbers, ansi }: { text: string; needle: string; grep: boolean; numbers: boolean; ansi: boolean }): JSX.Element {
  const lines = viewLines(text, grep ? needle : undefined, ansi)
  const width = String(lines.at(-1)?.n ?? 1).length
  return <>{lines.map((line) => (
    <div key={line.n} data-line={line.n} className="flex min-w-0">
      {/* Not part of what is selected or copied from the page. */}
      {numbers && <span aria-hidden="true" className="mr-3 shrink-0 select-none text-right tabular-nums text-redlog-text-faint" style={{ minWidth: `${width}ch` }}>{line.n}</span>}
      <span className="min-w-0 flex-1">{ansi
        ? parseAnsi(line.text).map((run, i) => <Highlighted key={i} text={run.text} needle={needle} markClass={ansiClass(run) || undefined} />)
        : <Highlighted text={line.text} needle={needle} />}{line.text === '' ? '\u00a0' : null}</span>
    </div>
  ))}</>
}

/** The field owns its byte position; switching sources cannot reuse a cursor. */
function ContentFieldReader({ descriptor, onReload, initialOffset = 0, initialFind, expanded = false, onMark, fragment, emptyKey = 'content.empty' }: { descriptor: ContentDescriptor; onReload: () => void; initialOffset?: number; initialFind?: string; expanded?: boolean; onMark: () => void; fragment?: ContentAnchor
  /** What zero saved bytes mean for this field, when the event says. */
  emptyKey?: string }): JSX.Element {
  const { t } = useI18n()
  const [window, setWindow] = useState<ContentWindow | null>(null)
  const [history, setHistory] = useState<number[]>([])
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [unavailable, setUnavailable] = useState<ContentUnavailable | null>(null)
  const [changed, setChanged] = useState(false)
  const [needle, setNeedle] = useState(initialFind ?? '')
  const [findCursor, setFindCursor] = useState<ContentFindCursor | undefined>()
  const [notFound, setNotFound] = useState(false)
  // The saved bytes Find matched: an escaped run is longer than the needle.
  const [found, setFound] = useState<{ offset: number; bytes: number } | null>(null)
  const pre=useRef<HTMLPreElement>(null)
  const [selection,setSelection]=useState<{start:number;end:number}|null>(null)
  const [delivery,setDelivery]=useState<'copy'|'save'|null>(null)
  const [deliveryError,setDeliveryError]=useState<string|null>(null)
  // Display options (A3). Off by default: the plain view is the recorded text
  // as stored, and the only one a selection can be marked on.
  const [grep,setGrep]=useState(false)
  const [numbers,setNumbers]=useState(false)
  const [ansi,setAnsi]=useState(false)
  const shaped=(grep&&needle!=='')||numbers||ansi
  useEffect(()=>{if(shaped)setSelection(null)},[shaped])
  const deliver=async(action:'copy'|'save'):Promise<void>=>{
    if(!descriptor.ref||delivery)return
    setDelivery(action);setDeliveryError(null)
    try{
      const reply=action==='copy' ? await globalThis.window.redlog.content.copySaved(descriptor.ref) : await globalThis.window.redlog.content.save(descriptor.ref)
      if(!alive.current)return
      if(!reply.ok){
        const key=reply.message==='clipboard-limit'?'content.clipboardLimit':reply.message==='destination-exists'?'content.destinationExists':reply.message==='project-destination'?'content.projectDestination':reply.status==='failed'?(action==='save'?'content.saveFailed':'common.copyFailed'):`content.status.${reply.status}`
        setDeliveryError(t(key));return
      }
      if(reply.value)toast(action==='copy'?t('common.copied'):t('content.savedTo',{path:'path' in reply.value?reply.value.path:''}),'success')
    }catch(error){if(alive.current)setDeliveryError(String(error))}
    finally{if(alive.current)setDelivery(null)}
  }
  const captureSelection=():void=>{
    // #549: when the stored text carries direction/zero-width controls the
    // <pre> does not show them verbatim, so a selection's character offsets no
    // longer map onto the stored bytes. Refuse to mark rather than write byte
    // offsets that would be wrong — copy and save still hand back the original.
    if (window && hasUnsafeText(window.text)) return
    // A transformed view (grep, numbers, colour) is not the stored text.
    if (shaped) { setSelection(null); return }
    const selected=globalThis.window.getSelection(),root=pre.current
    if(!selected||!root||!window||selected.isCollapsed||!selected.rangeCount){setSelection(null);return}
    const range=selected.getRangeAt(0)
    if(!root.contains(range.startContainer)||!root.contains(range.endContainer)){setSelection(null);return}
    const prefix=range.cloneRange();prefix.selectNodeContents(root);prefix.setEnd(range.startContainer,range.startOffset)
    const before=prefix.toString(),text=range.toString()
    if(window.text.slice(0,before.length)!==before||window.text.slice(before.length,before.length+text.length)!==text){setSelection(null);return}
    const start=window.offset+new TextEncoder().encode(before).length,end=start+new TextEncoder().encode(text).length
    setSelection(end>start?{start,end}:null)
  }
  const mark=async():Promise<void>=>{
    if(!selection||selection.end-selection.start>16384||!descriptor.ref)return
    const mine=generation.current
    setBusy(true);setError(null)
    try{
      const reply=await globalThis.window.redlog.content.anchor({ref:descriptor.ref,...selection})
      if(!alive.current||mine!==generation.current)return
      if(!reply.ok){setError(t(`content.status.${reply.status}`));return}
      onMark()
      globalThis.window.dispatchEvent(new CustomEvent('redlog:mark-content',{detail:reply.value}))
    }catch(e){if(alive.current&&mine===generation.current)setError(String(e))}finally{if(alive.current&&mine===generation.current)setBusy(false)}
  }
  const generation = useRef(0)
  const input = useRef(initialFind ?? '')
  const alive = useRef(true)
  useEffect(() => { alive.current = true; return () => { alive.current = false; generation.current++ } }, [])
  const read = async (offset = 0, direction: 'next' | 'previous' | 'initial' = 'initial'): Promise<void> => {
    if (!descriptor.ref) return
    const seq = ++generation.current
    setBusy(true); setError(null); setUnavailable(null); setChanged(false)
    try {
      const reply = await globalThis.window.redlog.content.read({ ref: descriptor.ref,
        ...(direction === 'next' && window?.nextCursor ? { cursor: window.nextCursor } : { offset }) })
      if (!alive.current || seq !== generation.current) return
      if (!reply.ok) { setError(t(`content.status.${reply.status}`)); setUnavailable(reply.status); setChanged(reply.status === 'changed'); return }
      setHistory(prev => direction === 'next' && window ? [...prev, window.offset] : direction === 'previous' ? prev.slice(0, -1) : [])
      setWindow(reply.value)
      setSelection(null)
    } catch (e) { if (alive.current && seq === generation.current) { setError(String(e)); setUnavailable('failed') } }
    finally { if (alive.current && seq === generation.current) setBusy(false) }
  }
  /** `opening`: the first read is this search, so a miss still opens the start. */
  const find = async (opening = false): Promise<void> => {
    if (!descriptor.ref || !needle) return
    const seq = ++generation.current
    const query = needle
    let cursor = findCursor
    setBusy(true); setError(null); setUnavailable(null); setChanged(false); setNotFound(false)
    try {
      // A scan budget is a continuation, never a negative search result.
      while (alive.current && seq === generation.current) {
        const reply = await globalThis.window.redlog.content.find({ ref: descriptor.ref, needle: query, ...(cursor ? { cursor } : {}) })
        if (!alive.current || seq !== generation.current || query !== input.current) return
        if (!reply.ok) { setError(t(`content.status.${reply.status}`)); setUnavailable(reply.status); setChanged(reply.status === 'changed'); return }
        if (reply.value.match) {
          setFound(reply.value.match)
          setFindCursor(reply.value.nextCursor ?? undefined)
          await read(reply.value.match.offset)
          return
        }
        if (!reply.value.hasMore || !reply.value.nextCursor) {
          setNotFound(true); setFindCursor(undefined); setFound(null)
          if (opening) await read(initialOffset)
          return
        }
        cursor = reply.value.nextCursor
      }
    } catch (e) { if (alive.current && seq === generation.current) { setError(String(e)); setUnavailable('failed') } }
    finally { if (alive.current && seq === generation.current) setBusy(false) }
  }
  // Opened at a hit (a loot row names the line it matched): the reader's own
  // Find takes it there and marks it, as if the operator had typed it.
  useEffect(() => { void (initialFind && descriptor.format !== 'binary' ? find(true) : read(initialOffset)) }, [descriptor.ref?.version, initialOffset])
  const raw=window?new TextEncoder().encode(window.text):null
  // A saved byte range, as characters of this window, when the two overlap.
  const inWindow=(start:number,end:number):[number,number]|null=>{
    if(!window||!raw)return null
    const a=Math.max(0,start-window.offset),b=Math.min(raw.length,end-window.offset)
    return b>a?[new TextDecoder().decode(raw.subarray(0,a)).length,new TextDecoder().decode(raw.subarray(a,b)).length]:null
  }
  // With a needle: the range Find matched, else (typed, not yet found, or
  // another window) its first occurrence as written. Without: the fragment.
  const span=needle?(found?inWindow(found.offset,found.offset+found.bytes):null):fragment?inWindow(fragment.start,fragment.end):null
  const literalAt=needle&&!span?window?.text.indexOf(needle)??-1:-1
  const highlightAt=span?span[0]:literalAt
  const highlightLength=span?span[1]:literalAt>=0?needle.length:0
  const state = contentState(unavailable ? { ...descriptor, status: unavailable } : descriptor)
  if (!descriptor.ref) return <p role="status" data-content-state={state} className="text-xs text-redlog-warn">{t(descriptor.status === 'not-captured' && emptyKey !== 'content.empty' ? emptyKey : `content.status.${descriptor.status}`)}</p>
  return <div data-content-state={state} className="min-w-0 space-y-2">
    <div className="flex flex-wrap items-center gap-2">
      <input type="search" aria-label={t('content.find')} value={needle} disabled={descriptor.format === 'binary'}
        onChange={e => { input.current = e.target.value; setNeedle(e.target.value); setFindCursor(undefined); setFound(null); setNotFound(false); generation.current++; setBusy(false) }}
        onKeyDown={e => { if (e.key === 'Enter' && !busy && !isComposing(e)) void find() }}
        className="min-w-0 flex-1 rounded border border-redlog-border bg-redlog-elevated px-2 py-1 text-sm" />
      <Button disabled={busy || !needle || descriptor.format === 'binary'} onClick={() => void find()}>{t('content.find')}</Button>
      {busy && <Button onClick={() => { generation.current++; setBusy(false) }}>{t('content.cancel')}</Button>}
      {selection && <Button disabled={busy||selection.end-selection.start>16384} onClick={()=>void mark()}>{t('content.markSelection')}</Button>}
      {window && <CopyButton text={window.text} label={t(window.offset > 0 || window.hasMore ? 'content.copyWindow' : 'firstRun.copy')} />}
      {window && (window.offset>0||window.hasMore) && descriptor.format!=='binary' && <Button disabled={busy||delivery!==null} aria-busy={delivery==='copy'} onClick={()=>void deliver('copy')}>{t('content.copySaved')}</Button>}
      <Button disabled={busy||delivery!==null} aria-busy={delivery==='save'} onClick={()=>void deliver('save')}>{t(delivery==='save'?'marker.saving':'content.saveSaved')}</Button>
    </div>
    {descriptor.format !== 'binary' && <div role="group" aria-label={t('content.view.label')} className="flex flex-wrap items-center gap-2">
      <Button level="secondary" size="compact" className={PRESSED} aria-pressed={grep} disabled={!needle} title={needle ? undefined : t('content.view.grepNeedsFind')} data-testid="content-view-grep" onClick={() => setGrep(v => !v)}>{t('content.view.grep')}</Button>
      <Button level="secondary" size="compact" className={PRESSED} aria-pressed={numbers} data-testid="content-view-numbers" onClick={() => setNumbers(v => !v)}>{t('content.view.numbers')}</Button>
      <Button level="secondary" size="compact" className={PRESSED} aria-pressed={ansi} data-testid="content-view-ansi" onClick={() => setAnsi(v => !v)}>{t('content.view.ansi')}</Button>
    </div>}
    <p className="text-xs text-redlog-text-dim">{t('content.saveBoundary')}</p>
    {window && shaped && <p role="status" data-testid="content-view-note" className="text-xs text-redlog-text-dim">{
      [grep && needle ? t('content.view.grepCount', { n: viewLines(window.text, needle, ansi).length }) : null,
       window.offset > 0 || window.hasMore ? t('content.view.sectionOnly') : null,
       t('content.view.noMark')].filter(Boolean).join(' ')}</p>}
    {selection && selection.end-selection.start>16384 && <p role="status" className="text-xs text-redlog-warn">{t('content.selectionTooLarge')}</p>}
    {deliveryError && <p role="alert" className="text-xs text-redlog-warn">{deliveryError}</p>}
    {error && <div role="alert" className="text-xs text-redlog-warn break-words">{error} <Button onClick={() => changed ? onReload() : void read(window?.offset ?? 0)}>{t('common.retry')}</Button></div>}
    {notFound && <p role="status" className="text-xs text-redlog-text-dim">{t('content.notFound')}</p>}
    {state === 'truncated' && <p role="status" className="text-xs text-redlog-warn">{t('content.partial')}</p>}
    {descriptor.format === 'binary' && <p className="text-xs text-redlog-text-dim">{t('content.binary')}</p>}
    {window && <>
      <pre ref={pre} onMouseUp={captureSelection} onKeyUp={captureSelection} tabIndex={0} className={`${expanded ? 'max-h-[70vh]' : 'max-h-80'} overflow-auto whitespace-pre-wrap break-words bg-redlog-elevated p-3 text-xs font-mono`}>{shaped ? <LineView text={window.text} needle={needle} grep={grep && needle !== ''} numbers={numbers} ansi={ansi} /> : highlightAt >= 0 ? <>{safeDisplay(window.text.slice(0, highlightAt))}<mark className="bg-redlog-accent/25 text-redlog-text">{safeDisplay(window.text.slice(highlightAt, highlightAt + highlightLength))}</mark>{safeDisplay(window.text.slice(highlightAt + highlightLength))}</> : safeDisplay(window.text) || (state === 'empty' ? t(emptyKey) : '')}</pre>
      <div className="flex flex-wrap items-center gap-2 text-xs text-redlog-text-dim">
        <span className="font-mono">{window.offset}–{window.end} / {window.total} B</span>
        <Button disabled={busy || window.offset === 0} onClick={() => void read(history.at(-1) ?? Math.max(0, window.offset - 65536), 'previous')}>{t('content.previous')}</Button>
        <Button disabled={busy || !window.hasMore} onClick={() => void read(0, 'next')}>{t('content.next')}</Button>
      </div>
    </>}
  </div>
}

/** Reader state held by a parent that wants to open it from elsewhere. */
export type ReaderMode = 'closed' | 'inline' | 'expanded'
export interface ReaderControl { mode: ReaderMode; setMode: (mode: ReaderMode) => void }

export function EventContentReader({ projectId, eventId, active = true, anchor, find, expanded: expandedProp, onExpandedChange, outputState, commandData, agentSource }: { projectId: string; eventId: string; active?: boolean; anchor?: ContentAnchor
  /** Text to open each field at, through the reader's own Find. */
  find?: string
  expanded?: boolean; onExpandedChange?: (expanded: boolean) => void
  /** A shell command's output state: an empty stdout/stderr is only "no
   *  content" when the producer said so (report 10, A.4 #1). */
  outputState?: CommandOutputState; commandData?: Record<string, unknown>
  /** The event is an AI agent's. Its `output` is what the agent's transcript
   *  says the tool returned, and the label says so. */
  agentSource?: boolean }): JSX.Element {
  const { t } = useI18n()
  const outputEmptyKey = outputState && !['inline', 'saved', 'recorded'].includes(outputState) ? OUTPUT_NOTE_KEY[outputState] : undefined
  const streamId = commandData && streamedCommandId(commandData)
  const stream = useCommandStream(streamId)
  const streamOutput = stream.state.value
  const fields = useReadState(async () => {
    const reply = await window.redlog.content.list({ projectId, eventId })
    if (!reply.ok) throw new Error(t(`content.status.${reply.status}`))
    return reply.value
  }, true, [projectId, eventId])
  const [selected, setSelected] = useState<string | null>(anchor?.ref.field ?? null)
  const [ownExpanded,setOwnExpanded]=useState(false)
  const expanded=expandedProp??ownExpanded
  const setExpanded=(next:boolean):void=>{if(onExpandedChange)onExpandedChange(next);else setOwnExpanded(next)}
  const root=useRef<HTMLDivElement>(null)
  useFocusTrap(root,expanded&&active)
  useEffect(()=>{if(!active)setExpanded(false)},[active])
  const [visited, setVisited] = useState<Set<string>>(new Set())
  const visibleFields = fields.state.value?.filter(field => {
    const output = field.field === 'stdout' || field.field === 'stderr'
    if (output && streamId && (contentState(field) === 'empty' || field.status === 'not-captured')) return false
    return field.field !== 'stderr' || (contentState(field) !== 'empty' && field.status !== 'not-captured')
  })
  const current = visibleFields?.find(f => f.field === selected)
    ?? visibleFields?.find(f => f.status === 'available' && ['stdout', 'output', 'full', 'response_body', 'output_body'].includes(f.field))
    ?? visibleFields?.[0]
  useEffect(() => {
    if (current) setVisited(prev => prev.has(current.field) ? prev : new Set([...prev, current.field]))
  }, [current?.field])
  if(anchor && current?.field===anchor.ref.field && current.ref?.version!==anchor.ref.version)return <p role="alert">{t('content.status.changed')}</p>
  return <div ref={root} role={expanded?'dialog':undefined} aria-modal={expanded||undefined} aria-label={expanded?t('content.savedContent'):undefined}
    onKeyDown={e=>{
      if(!expanded)return
      if(e.key==='Escape'){e.preventDefault();e.stopPropagation();setExpanded(false)}
      if((e.metaKey||e.ctrlKey)&&e.key.toLowerCase()==='f'){
        e.preventDefault();e.stopPropagation()
        const field=[...root.current!.querySelectorAll<HTMLInputElement>('input[type="search"]')].find(input=>!input.disabled&&!input.closest('[hidden]'))
        field?.focus();field?.select()
      }
    }}
    className={expanded?'fixed inset-3 z-[60] rounded-xl border border-redlog-border bg-redlog-bg p-pad overflow-auto space-y-2 shadow-xl':'min-w-0 space-y-2'} aria-busy={fields.state.phase === 'loading'}>
    {fields.state.phase === 'loading' && <span role="status">{t('search.loading')}</span>}
    {fields.state.phase === 'failed' && <div role="alert" className="text-redlog-warn text-xs">{fields.state.error} <Button onClick={fields.retry}>{t('common.retry')}</Button></div>}
    {(current || streamId) && <div className="flex flex-wrap gap-2 items-center">
      <Button size="compact" level="quiet" onClick={()=>setExpanded(!expanded)}>{t(expanded?'content.collapseReader':'content.expandReader')}</Button>
      {current && <select aria-label={t('content.field')} value={current.field} onChange={e => setSelected(e.target.value)} className="max-w-full bg-redlog-elevated border border-redlog-border rounded px-2 py-1 text-sm">
        {visibleFields?.map(f => <option key={f.field} value={f.field}>{f.storage === 'terminal-cast' || f.merged ? t('content.terminalOutput') : t(agentSource && f.field === 'output' ? 'content.field.output_agent' : `content.field.${f.field}`)}</option>)}
      </select>}
    </div>}
    {streamId && <div className="min-w-0 space-y-2" aria-busy={stream.state.phase === 'loading'}>
      {stream.state.phase === 'loading' && <span role="status">{t('search.loading')}</span>}
      {stream.state.phase === 'failed' && <div role="alert" className="text-xs text-redlog-warn">
        {t('content.status.failed')} <Button onClick={stream.retry}>{t('common.retry')}</Button>
      </div>}
      {streamOutput && <>
        <p className="text-xs text-redlog-text-dim">
          {t(STREAM_STATUS_KEY[streamOutput.state])}
          {streamOutput.lostBytes > 0 && <> · {t('timeline.detail.lateLost', { bytes: `${streamOutput.lostBytes.toLocaleString()} B` })}</>}
        </p>
        <pre tabIndex={0} className={`${expanded ? 'max-h-[70vh]' : 'max-h-80'} overflow-auto whitespace-pre-wrap break-words bg-redlog-elevated p-3 text-xs font-mono`}>{safeDisplay(commandStreamText(streamOutput, t('content.outputGap')))}</pre>
      </>}
    </div>}
    {fields.state.phase === 'loaded' && !current && !streamId && <p className="text-xs text-redlog-text-dim">{t('content.noText')}</p>}
    {current && visibleFields?.filter(field => visited.has(field.field) || field.field === current.field).map(field =>
        <div key={`${projectId}:${eventId}:${field.field}:${field.ref?.version}`} hidden={field.field !== current.field}>
          <ContentFieldReader descriptor={field} onReload={fields.retry} expanded={expanded} fragment={anchor?.ref.field===field.field?anchor:undefined} initialOffset={anchor?.ref.field===field.field?anchor.start:0} initialFind={anchor?undefined:find} onMark={()=>setExpanded(false)}
            emptyKey={outputEmptyKey && (field.field === 'stdout' || field.field === 'stderr') ? outputEmptyKey : undefined} />
        </div>)}
  </div>
}
