import { useState } from 'react'
import type { ContentAnchor } from '../../../core/content-contract'
import { useReadState } from '../lib/readState'
import { isAgentEvent } from '../lib/timelineEvents'
import { useI18n } from '../i18n'
import { Button } from './Button'
import { EventContentReader } from './EventContentReader'

export function ContentAnchorView({anchor}:{anchor:ContentAnchor}): JSX.Element {
  const {t}=useI18n(),[open,setOpen]=useState(false)
  const check=useReadState(async()=>{
    const reply=await window.redlog.content.resolveAnchor(anchor)
    if(!reply.ok)throw new Error(t(`content.status.${reply.status}`))
    // The anchor stores no agent type; a failed label lookup must not block the evidence.
    const agent=await window.redlog.events.getById([anchor.ref.eventId]).then(events=>events[0]?isAgentEvent(events[0]):false,()=>false)
    return {value:reply.value,agent}
  },open,[anchor])
  return <div className="min-w-0 space-y-2">
    <Button size="compact" level="quiet" aria-expanded={open} onClick={()=>setOpen(value=>!value)}>{t('content.openFragment')}</Button>
    {open && <>
      {check.state.phase==='loading' && <span role="status">{t('search.loading')}</span>}
      {check.state.phase==='failed' && <p role="alert" className="text-xs text-redlog-warn">{check.state.error} <Button onClick={check.retry}>{t('common.retry')}</Button></p>}
      {check.state.phase==='loaded' && <><span className="font-mono text-xs text-redlog-text-dim">{anchor.start}–{anchor.end} B</span><EventContentReader projectId={anchor.ref.projectId} eventId={anchor.ref.eventId} anchor={anchor} agentSource={check.state.value.agent} /></>}
    </>}
  </div>
}
