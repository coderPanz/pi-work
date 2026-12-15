import { useCallback, useEffect, useRef, useState } from "react"
import type { KnowledgeOrganizeJob } from "@pi/shared-types"
import { invoke } from "../ipc.ts"

export function useKnowledgeOrganizer() {
  const [enabled, setEnabled] = useState(false)
  const [jobs, setJobs] = useState<readonly KnowledgeOrganizeJob[]>([])
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string>()
  const generation = useRef(0)
  const refresh = useCallback(async () => {
    const current = ++generation.current
    try {
      const result = await invoke("knowledge.organizer.list", {})
      if (generation.current === current) { setEnabled(result.enabled); setJobs(result.jobs) }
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
    enabled, jobs, busy, error, refresh,
    enable: (value: boolean) => run(() => invoke("knowledge.organizer.enable", { enabled: value })),
    enqueue: (id: string) => run(() => invoke("knowledge.organizer.enqueue", { id })),
    apply: (id: string) => run(() => invoke("knowledge.organizer.apply", { id })),
    dismiss: (id: string) => run(() => invoke("knowledge.organizer.dismiss", { id })),
  }
}
