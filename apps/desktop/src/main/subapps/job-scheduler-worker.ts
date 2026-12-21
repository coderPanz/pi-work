/** SubApp Job 调度器 utilityProcess：持久化队列、重试、周期与取消状态在主进程之外。 */
import type { ParentPort } from "electron"
import type { SubappJob, SubappServiceResult } from "@pi/shared-types"

import { SubappEventDeliveryCancelled, SubappJobScheduler, type SubappJobExecutor } from "./job-scheduler.ts"
import type { JobRpcMessage } from "./job-scheduler-protocol.ts"

const parentPort = (process as unknown as { parentPort?: ParentPort }).parentPort
if (parentPort === undefined) throw new Error("SubApp Job 调度 worker 必须在 Electron utilityProcess 中运行。")
const dataRoot = process.argv[2]
const optionsRaw = process.argv[3] ?? "{}"
if (dataRoot === undefined || dataRoot === "") throw new Error("SubApp Job 调度 worker 缺少 dataRoot。")
type WorkerOptions = { concurrency?: number; perInstallationConcurrency?: number; maxQueuedPerInstallation?: number; maxStoredSubappJobsPerInstallation?: number; maxRuntimeMs?: number; maxAttempts?: number }
const options = JSON.parse(optionsRaw) as WorkerOptions

const pending = new Map<string, { resolve: (value: unknown) => void; reject: (error: Error) => void }>()
let nextId = 0

const post = (message: JobRpcMessage): void => { parentPort!.postMessage(message) }
const callMain = async <T>(method: string, args: unknown[]): Promise<T> => {
  const id = `w${++nextId}`
  return await new Promise<T>((resolve, reject) => {
    pending.set(id, { resolve: value => resolve(value as T), reject })
    post({ kind: "call", id, method, args })
  })
}
const notifyMain = (method: string, args: unknown[]): void => { post({ kind: "notify", method, args }) }
const reviveError = (error: { name: string; message: string }): Error => {
  if (error.name === "SubappEventDeliveryCancelled") return new SubappEventDeliveryCancelled(error.message)
  const revived = new Error(error.message)
  revived.name = error.name
  return revived
}

const executor: SubappJobExecutor = {
  settlesCancellation: true,
  async execute(job, signal, reportProgress) {
    const abort = (): void => { void callMain("abortExecution", [job.jobId]).catch(() => {}) }
    if (signal.aborted) abort()
    else signal.addEventListener("abort", abort, { once: true })
    try {
      // 真实执行在 Electron 主进程（WebContentsView / App RPC / EventBus）；progress 通过主进程回调写入本 worker。
      void reportProgress
      return await callMain<SubappServiceResult | undefined>("execute", [job])
    } finally { signal.removeEventListener("abort", abort) }
  },
}

const scheduler = new SubappJobScheduler({
  dataRoot,
  ...options,
  executor,
  canExecute: async (installationId, job) => await callMain<boolean>("canExecute", [installationId, job]),
  canDelete: async job => await callMain<boolean>("canDelete", [job]),
  onEvent: event => notifyMain("onEvent", [event]),
  onOccurrenceFinished: event => notifyMain("onOccurrenceFinished", [event]),
})

const handleCall = async (method: string, args: unknown[]): Promise<unknown> => {
  switch (method) {
    case "enqueue": return await scheduler.enqueue(args[0] as Parameters<SubappJobScheduler["enqueue"]>[0])
    case "get": return await scheduler.get(args[0] as string)
    case "list": return await scheduler.list(args[0] as Parameters<SubappJobScheduler["list"]>[0])
    case "allJobs": return await scheduler.allJobs()
    case "deleteCompleted": return await scheduler.deleteCompleted(args[0] as Parameters<SubappJobScheduler["deleteCompleted"]>[0])
    case "reportProgress": return await scheduler.reportProgress(args[0] as string, args[1] as NonNullable<SubappJob["progress"]>)
    case "cancel": return await scheduler.cancel(args[0] as string)
    case "removeInstallation": return await scheduler.removeInstallation(args[0] as string)
    case "suspendInstallation": return await scheduler.suspendInstallation(args[0] as string)
    case "pauseInstallation": scheduler.pauseInstallation(args[0] as string); return undefined
    case "resumeInstallation": scheduler.resumeInstallation(args[0] as string); return undefined
    case "beginShutdown": scheduler.beginShutdown(); return undefined
    case "waitForRunning": await scheduler.waitForRunning(); return undefined
    case "recover": return await scheduler.recover()
    case "drain": return await scheduler.drain()
    case "shutdown": scheduler.beginShutdown(); await scheduler.waitForRunning(); return undefined
    default: throw new Error("未知的 SubApp Job 调度方法。")
  }
}

parentPort.on("message", (event: { data: unknown }) => {
  const message = event.data as JobRpcMessage
  if (message.kind === "response") {
    const waiting = pending.get(message.id)
    if (waiting === undefined) return
    pending.delete(message.id)
    if (message.ok) waiting.resolve(message.value)
    else waiting.reject(reviveError(message.error))
    return
  }
  if (message.kind === "call") {
    void (async () => {
      try {
        const value = await handleCall(message.method, message.args)
        post({ kind: "response", id: message.id, ok: true, value })
      } catch (error) {
        post({ kind: "response", id: message.id, ok: false, error: { name: error instanceof Error ? error.name : "Error", message: error instanceof Error ? error.message : String(error) } })
      }
    })()
  }
})
