import { useCallback, useEffect, useRef, useState } from "react"
import type { KnowledgeOrganizeJob, KnowledgeOrganizerUsage } from "@pi/shared-types"
import { invoke } from "../ipc.ts"

export function useKnowledgeOrganizer() {
  const [enabled, setEnabled] = useState(false)
  const [onDemand, setOnDemand] = useState(false)
  const [jobs, setJobs] = useState<readonly KnowledgeOrganizeJob[]>([])
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string>()
  const [modelId, setModelId] = useState<string>()
  const [dailyTokenLimit, setDailyTokenLimit] = useState(0)
  const [usage, setUsage] = useState<KnowledgeOrganizerUsage>()
  const generation = useRef(0)
  const refresh = useCallback(async () => {
    const current = ++generation.current
    try {
      const result = await invoke("knowledge.organizer.list", {})
      if (generation.current === current) { setEnabled(result.enabled); setOnDemand(result.onDemand); setJobs(result.jobs); setModelId(result.modelId); setDailyTokenLimit(result.dailyTokenLimit); setUsage(result.usage) }
    } catch (cause) { if (generation.current === current) setError(cause instanceof Error ? cause.message : "无法读取整理状态。") }
  }, [])
  useEffect(() => {
    void refresh()
    const timer = window.setInterval(() => { void refresh() }, 3000)
    return () => { window.clearInterval(timer); generation.current += 1 }
  }, [refresh])
  const run = async (action: () => Promise<unknown>): Promise<boolean> => {
    setBusy(true); setError(undefined)
    try { await action(); await refresh(); return true }
    catch (cause) { setError(cause instanceof Error ? cause.message : "知识整理操作失败。"); await refresh(); return false }
    finally { setBusy(false) }
  }
  return {
    enabled, onDemand, jobs, busy, error, refresh, modelId, dailyTokenLimit, usage,
    configure: (modelId: string | undefined, dailyTokenLimit: number) => run(() => invoke("knowledge.organizer.configure", { ...(modelId === undefined ? {} : { modelId }), dailyTokenLimit })),
    enable: (value: boolean) => run(() => invoke("knowledge.organizer.enable", { enabled: value })),
    enableOnDemand: (value: boolean) => run(() => invoke("knowledge.organizer.onDemand", { enabled: value })),
    enqueue: (id: string) => run(() => invoke("knowledge.organizer.enqueue", { id })),
    apply: (id: string) => run(() => invoke("knowledge.organizer.apply", { id })),
    dismiss: (id: string) => run(() => invoke("knowledge.organizer.dismiss", { id })),
  }
}
