import { useEffect, useRef, useState } from 'react'
import type { PluginEventType } from '../lib/timelineDomain'
import { getOpenVerification, VERIFY_UPDATED_EVENT, type FullVerifyResult } from '../lib/verifyResultCache'

/** #179: what the Timeline reads from the app beside its rows. */

/** Operator id to display name, re-read when a row names an id the list lacks. */
export function useOperatorNames(): Record<string, string> {
  const [operatorNames, setOperatorNames] = useState<Record<string, string>>({})
  // Known operator ids, held in a ref so the event guard below reads the
  // CURRENT set. It used to read the `operatorNames` state, which the []-dep
  // effect captured empty on first render — so `!operatorNames[id]` was always
  // true and every incoming event fired an operators.list() IPC + a full
  // TimelinePanel re-render, bypassing the events:new-batch throttle during a
  // 200 evt/s capture.
  const knownOperatorsRef = useRef<Set<string>>(new Set())
  useEffect(() => {
    // An id the list did not have when it was last read is asked about again
    // at most every few seconds, not on every batch: a row stamped with an
    // operator the list does not carry re-read it, and re-rendered the panel,
    // once per batch of a burst.
    const asked = new Map<string, number>()
    const load = (): void => {
      window.redlog.operators.list().then((ops) => {
        const map: Record<string, string> = {}
        ops.forEach((op) => { map[op.id] = op.name })
        knownOperatorsRef.current = new Set(Object.keys(map))
        setOperatorNames((prev) => {
          const keys = Object.keys(map)
          return keys.length === Object.keys(prev).length && keys.every((k) => prev[k] === map[k]) ? prev : map
        })
      }).catch(() => {})
    }
    load()
    const unsub = window.redlog.events.onNewBatch((events) => {
      let unknown = false
      const now = Date.now()
      for (const e of events) {
        if (!e.operatorId || knownOperatorsRef.current.has(e.operatorId) || now - (asked.get(e.operatorId) ?? -Infinity) < 5000) continue
        asked.set(e.operatorId, now)
        unknown = true
      }
      if (unknown) load()
    })
    return unsub
  }, [])
  return operatorNames
}

/** Plugin-registered event types, read once on mount. */
export function usePluginTypes(): PluginEventType[] {
  // Plugin-registered event types (agent_type → lane/color/label mapping).
  // Previously event-registry.ts was a dead facade — plugin events were all
  // bucketed into `system`. Timeline now queries `plugins.eventTypes()` on
  // mount so a plugin advertising `{ agentType: 'burp', lane: 'scanner' }`
  // will render its rows in the scanner lane with the plugin's colour.
  const [pluginTypes, setPluginTypes] = useState<PluginEventType[]>([])
  useEffect(() => {
    void window.redlog.plugins.eventTypes()
      .then((types) => setPluginTypes(types.map((type) => ({
        agentType: type.agentType,
        label: type.label ?? type.agentType,
        lane: type.lane,
        pluginId: type.pluginId ?? 'unknown'
      }))))
      .catch(() => {})
  }, [])
  return pluginTypes
}

/** The last full-chain verify outcome and whether its badge was dismissed. */
export function useOpenVerification() {
  const [verifyResult, setVerifyResult] = useState<FullVerifyResult | null>(() => getOpenVerification()?.result ?? null)
  const [verifyDismissed, setVerifyDismissed] = useState(false)
  useEffect(() => {
    const onUpdate = (): void => {
      setVerifyResult(getOpenVerification()?.result ?? null)
      setVerifyDismissed(false)
    }
    window.addEventListener(VERIFY_UPDATED_EVENT, onUpdate)
    return () => window.removeEventListener(VERIFY_UPDATED_EVENT, onUpdate)
  }, [])
  return { verifyResult, verifyDismissed, setVerifyDismissed }
}
