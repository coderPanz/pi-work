import { useEffect, useState } from "react"
import type { SubappAppCallResult, SubappAppCaller, SubappAppJobStatus, SubappAppMethod, SubappDataOperation, SubappDataQuery, SubappHostBridge, SubappInstallation } from "@pi/shared-types"

type Operation = SubappAppMethod | SubappDataOperation

export const operationKey = (operation: Operation): string =>
  "resource" in operation ? `${operation.resource} · data.${operation.operation} · API v${operation.apiVersion}` :
    `${operation.method} · API v${operation.apiVersion}`

const listOperations = async (bridge: SubappHostBridge, installationId: string): Promise<readonly Operation[]> => {
  const [methods, resources] = await Promise.all([bridge.listAppMethods(installationId), bridge.data.list(installationId)])
  return [...methods, ...resources]
}

/** 由安装实例和包版本标记的应用工坊方法面板使用。 */
export function useSubappMethods(installationId: string, catalog: readonly SubappInstallation[], selected?: string) {
  const [methods, setMethods] = useState<readonly Operation[]>([])
  const [candidates, setCandidates] = useState<{ method: Operation; callers: readonly SubappAppCaller[] }>()
  const [calling, setCalling] = useState(false)
  const [changingAccess, setChangingAccess] = useState(false)
  const [result, setResult] = useState<SubappAppCallResult>()
  const [job, setJob] = useState<SubappAppJobStatus | null>()
  const [error, setError] = useState<string>()
  const method = methods.find(item => operationKey(item) === selected) ?? methods[0]

  useEffect(() => {
    let active = true
    const bridge = window.pi?.subapps
    if (bridge === undefined) return
    void listOperations(bridge, installationId).then(value => {
      if (active) setMethods(value)
    }).catch(cause => {
      if (active) setError(cause instanceof Error ? cause.message : "读取公开方法失败。")
    })
    return () => { active = false }
  }, [installationId, catalog])

  useEffect(() => {
    if (method === undefined || !method.allowedCallers.includes("subapp")) return
    let active = true
    void window.pi?.subapps.listAppMethodCallers(method).then(callers => {
      if (active) setCandidates({ method, callers })
    }).catch(cause => {
      if (active) setError(cause instanceof Error ? cause.message : "读取调用方失败。")
    })
    return () => { active = false }
  }, [method])

  const clearResult = (): void => { setResult(undefined); setJob(undefined); setError(undefined) }
  const changeAccess = async (method: Operation, caller?: SubappAppCaller | "agent"): Promise<void> => {
    const bridge = window.pi?.subapps
    if (changingAccess || bridge === undefined) return
    setChangingAccess(true)
    clearResult()
    try {
      const granted = caller === "agent" ? !("resource" in method) && method.agentGranted : caller?.granted ?? method.granted
      if (await bridge.setAppMethodAccess(method, !granted, caller))
        setMethods(await listOperations(bridge, installationId))
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "更新方法授权失败。")
    } finally { setChangingAccess(false) }
  }

  const call = async (method: Operation, value: string): Promise<void> => {
    const bridge = window.pi?.subapps
    if (calling || changingAccess || bridge === undefined) return
    clearResult()
    let input: unknown
    try { input = JSON.parse(value) }
    catch { setError("请输入有效的 JSON。"); return }
    setCalling(true)
    try {
      const { installationId, packageHash, apiVersion } = method
      if ("resource" in method) {
        if (typeof input !== "object" || input === null || Array.isArray(input) || !Object.hasOwn(input, "input") ||
            Object.keys(input).some(key => !["input", "fields", "cursor"].includes(key))) {
          setError("请输入含 input 的数据请求。")
          return
        }
        const request = { ...input, installationId, packageHash, resource: method.resource, apiVersion } as SubappDataQuery
        setResult(await bridge.data[method.operation](request))
      } else {
        setResult(await bridge.callAppMethod({ installationId, packageHash, method: method.method, apiVersion, input }))
      }
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "调用应用方法失败。")
    } finally { setCalling(false) }
  }

  const readJob = async (jobId: string, cancel = false): Promise<void> => {
    const bridge = window.pi?.subapps
    if (calling || changingAccess || bridge === undefined) return
    setCalling(true)
    setError(undefined)
    try {
      if (cancel) await bridge.cancelAppJob(jobId)
      setJob(await bridge.getAppJobStatus(jobId))
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "操作应用任务失败。")
    } finally { setCalling(false) }
  }

  return { methods, method, callers: candidates !== undefined && candidates.method === method ? candidates.callers : [],
    busy: calling || changingAccess, changingAccess, result, job, error, changeAccess, call, readJob, clearResult }
}
