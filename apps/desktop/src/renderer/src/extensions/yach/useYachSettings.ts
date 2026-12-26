/** 知音楼本机 CLI 的状态与桌面配置 IPC。 */
import { useCallback, useEffect, useState } from "react"
import type { IpcResponse } from "@pi/shared-types"

import { invoke } from "../../ipc.ts"

type Status = IpcResponse<"yach.status">

export function useYachSettings() {
  const [status, setStatus] = useState<Status>()
  const [mode, setMode] = useState<"user" | "app">("user")
  const [executablePath, setExecutablePath] = useState("")
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string>()

  const refresh = useCallback(async (): Promise<void> => {
    const next = await invoke("yach.status", {})
    setStatus(next)
    setMode(next.mode)
    setExecutablePath(next.configuredExecutablePath ?? "")
  }, [])

  useEffect(() => {
    void refresh().catch(() => setError("无法读取知音楼连接状态。"))
  }, [refresh])

  const configure = useCallback(async (enabled: boolean, nextMode = mode): Promise<void> => {
    setBusy(true)
    setError(undefined)
    try {
      await invoke("yach.configure", { enabled, mode: nextMode, executablePath: executablePath.trim() })
      await refresh()
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "无法更新知音楼连接，请重试。")
    } finally {
      setBusy(false)
    }
  }, [executablePath, mode, refresh])

  const refreshStatus = useCallback(async (): Promise<void> => {
    setBusy(true)
    setError(undefined)
    try {
      await refresh()
    } catch {
      setError("无法读取知音楼连接状态。")
    } finally {
      setBusy(false)
    }
  }, [refresh])

  return { status, mode, setMode, executablePath, setExecutablePath, busy, error, configure, refreshStatus }
}
