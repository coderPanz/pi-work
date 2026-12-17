import { useCallback, useEffect, useRef, useState } from "react"
import type { SubappInstallReview } from "@pi/shared-types"

export function useSubappInstallReview(candidateId: string) {
  const [review, setReview] = useState<SubappInstallReview>()
  const [error, setError] = useState<string>()
  const [busy, setBusy] = useState(false)
  const generation = useRef(0)
  const updating = review?.preferredUpgradeTargetId !== undefined

  const reload = useCallback((): void => {
    const current = ++generation.current
    setReview(undefined)
    setError(undefined)
    const bridge = window.pi?.subapps
    if (bridge === undefined) { setError("安装确认桥不可用。"); return }
    void bridge.getInstallReview(candidateId).then(value => {
      if (current !== generation.current) return
      setReview(value)
    }).catch(reason => { if (current === generation.current) setError(reason instanceof Error ? reason.message : String(reason)) })
  }, [candidateId])

  useEffect(() => {
    reload()
    return () => { generation.current += 1 }
  }, [reload])

  const confirm = async (): Promise<boolean> => {
    setBusy(true)
    setError(undefined)
    try {
      const bridge = window.pi?.subapps
      if (bridge === undefined) throw new Error("安装确认桥不可用。")
      await bridge.confirmInstall({ candidateId })
      return true
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason))
      return false
    } finally { setBusy(false) }
  }
  return { review, updating, error, busy, confirm, reload }
}
