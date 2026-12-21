import { randomUUID } from "node:crypto"
import { existsSync } from "node:fs"
import path from "node:path"
import type { UtilityProcess } from "electron"
import type { SubappJob, SubappServiceResult } from "@pi/shared-types"

import { SubappEventDeliveryCancelled, SubappJobScheduler, type SubappJobExecutor, type SubappJobSchedulerApi } from "./job-scheduler.ts"
import type { JobRpcMessage } from "./job-scheduler-protocol.ts"

export type SubappJobSchedulerOptions = {
  dataRoot: string
  executor: SubappJobExecutor
  concurrency?: number
  perInstallationConcurrency?: number
  maxQueuedPerInstallation?: number
  maxStoredSubappJobsPerInstallation?: number
  maxRuntimeMs?: number
  maxAttempts?: number
  canExecute?: (installationId: string, job: SubappJob) => Promise<boolean>
  canDelete?: (job: SubappJob) => Promise<boolean>
  onEvent?: (event: { jobId: string; occurrenceId: string; installationId: string; state: SubappJob["state"] }) => void
  onOccurrenceFinished?: (event: { jobId: string; occurrenceId: string; installationId: string }) => void
}

const reviveError = (error: { name: string; message: string }): Error => {
  if (error.name === "SubappEventDeliveryCancelled") return new SubappEventDeliveryCancelled(error.message)
  const revived = new Error(error.message)
  revived.name = error.name
  return revived
}

class RemoteJobScheduler implements SubappJobSchedulerApi {
  readonly #workerPath: string
  readonly #input: SubappJobSchedulerOptions
  readonly #pending = new Map<string, { resolve: (value: unknown) => void; reject: (error: Error) => void }>()
  readonly #executions = new Map<string, AbortController>()
  #child: UtilityProcess | undefined
  #spawned: Promise<void> | undefined
  #closing = false
  #needsRecover = false

  constructor(workerPath: string, input: SubappJobSchedulerOptions) {
    this.#workerPath = workerPath
    this.#input = input
  }

  #ensure(): Promise<void> {
    if (this.#spawned !== undefined) return this.#spawned
    if (this.#closing) return Promise.reject(new Error("SubApp Job 调度进程正在关闭。"))
    this.#spawned = new Promise<void>((resolve, reject) => {
      void import("electron").then(({ utilityProcess }) => {
        const options = {
          ...(this.#input.concurrency === undefined ? {} : { concurrency: this.#input.concurrency }),
          ...(this.#input.perInstallationConcurrency === undefined ? {} : { perInstallationConcurrency: this.#input.perInstallationConcurrency }),
          ...(this.#input.maxQueuedPerInstallation === undefined ? {} : { maxQueuedPerInstallation: this.#input.maxQueuedPerInstallation }),
          ...(this.#input.maxStoredSubappJobsPerInstallation === undefined ? {} : { maxStoredSubappJobsPerInstallation: this.#input.maxStoredSubappJobsPerInstallation }),
          ...(this.#input.maxRuntimeMs === undefined ? {} : { maxRuntimeMs: this.#input.maxRuntimeMs }),
          ...(this.#input.maxAttempts === undefined ? {} : { maxAttempts: this.#input.maxAttempts }),
        }
        const child = utilityProcess.fork(this.#workerPath, [this.#input.dataRoot, JSON.stringify(options)], { serviceName: "WorkPi SubApp Jobs", stdio: "pipe" })
        this.#child = child
        child.stderr?.on("data", data => console.error("[subapp-job-worker]", String(data).trim()))
        child.on("message", message => void this.#onMessage(message as JobRpcMessage))
        child.on("exit", code => {
          this.#child = undefined
          this.#spawned = undefined
          if (!this.#closing) {
            console.error(`[subapp] SubApp Job 调度进程意外退出（code ${code}），将在下次请求时重建并恢复 running 任务。`)
            this.#needsRecover = true
          }
          const error = new Error(`SubApp Job 调度进程已退出（code ${code}）。`)
          for (const pending of this.#pending.values()) pending.reject(error)
          this.#pending.clear()
          for (const controller of this.#executions.values()) controller.abort()
          this.#executions.clear()
        })
        child.once("spawn", () => {
          if (process.env.PI_LOG_LEVEL === "debug") console.log("[subapp] job scheduler worker spawned", { pid: child.pid })
          resolve()
        })
      }).catch(reject)
    })
    return this.#spawned
  }

  #post(message: JobRpcMessage): void {
    if (this.#child === undefined) throw new Error("SubApp Job 调度进程不可用。")
    this.#child.postMessage(message)
  }

  async #request<T>(method: string, args: unknown[], timeoutMs: number): Promise<T> {
    const id = randomUUID()
    return await new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => { this.#pending.delete(id); reject(new Error(`SubApp Job 调度操作超时：${method}`)) }, timeoutMs)
      this.#pending.set(id, {
        resolve: value => { clearTimeout(timer); resolve(value as T) },
        reject: error => { clearTimeout(timer); reject(error) },
      })
      try { this.#post({ kind: "call", id, method, args }) }
      catch (error) { this.#pending.delete(id); clearTimeout(timer); reject(error) }
    })
  }

  async #call<T>(method: string, args: unknown[], timeoutMs = 30_000): Promise<T> {
    await this.#ensure()
    if (this.#needsRecover && method !== "recover" && method !== "shutdown" && method !== "beginShutdown") {
      this.#needsRecover = false
      await this.#request("recover", [], 60_000)
    }
    const result = await this.#request<T>(method, args, timeoutMs)
    if (method === "recover") this.#needsRecover = false
    return result
  }

  async #onMessage(message: JobRpcMessage): Promise<void> {
    if (message.kind === "response") {
      const pending = this.#pending.get(message.id)
      if (pending === undefined) return
      this.#pending.delete(message.id)
      if (message.ok) pending.resolve(message.value)
      else pending.reject(reviveError(message.error))
      return
    }
    if (message.kind === "notify") {
      if (message.method === "onEvent") this.#input.onEvent?.(message.args[0] as Parameters<NonNullable<SubappJobSchedulerOptions["onEvent"]>>[0])
      else if (message.method === "onOccurrenceFinished") this.#input.onOccurrenceFinished?.(message.args[0] as Parameters<NonNullable<SubappJobSchedulerOptions["onOccurrenceFinished"]>>[0])
      return
    }
    if (message.kind === "call") {
      try {
        const value = await this.#handleCall(message.method, message.args)
        try { this.#post({ kind: "response", id: message.id, ok: true, value }) } catch { /* worker 已退出，响应无法送达。 */ }
      } catch (error) {
        try { this.#post({ kind: "response", id: message.id, ok: false, error: { name: error instanceof Error ? error.name : "Error", message: error instanceof Error ? error.message : String(error) } }) } catch { /* worker 已退出，响应无法送达。 */ }
      }
    }
  }

  async #handleCall(method: string, args: unknown[]): Promise<unknown> {
    if (method === "canExecute") {
      const [installationId, job] = args as [string, SubappJob]
      return this.#input.canExecute === undefined ? true : await this.#input.canExecute(installationId, job)
    }
    if (method === "canDelete") {
      const [job] = args as [SubappJob]
      return this.#input.canDelete === undefined ? true : await this.#input.canDelete(job)
    }
    if (method === "abortExecution") {
      const [jobId] = args as [string]
      this.#executions.get(jobId)?.abort()
      return true
    }
    if (method === "execute") {
      const [job] = args as [SubappJob]
      const controller = new AbortController()
      this.#executions.set(job.jobId, controller)
      try {
        return await this.#input.executor.execute(job, controller.signal, async progress => {
          await this.#call("reportProgress", [job.jobId, progress])
        }) as SubappServiceResult | undefined
      } finally { this.#executions.delete(job.jobId) }
    }
    throw new Error(`未知的主进程 Job 回调：${method}`)
  }

  async enqueue(input: Parameters<SubappJobSchedulerApi["enqueue"]>[0]): Promise<SubappJob> {
    const { onAccepted, ...rest } = input
    const job = await this.#call<SubappJob>("enqueue", [rest])
    onAccepted?.(job)
    return job
  }
  async get(jobId: string): Promise<SubappJob | undefined> { return await this.#call("get", [jobId]) }
  async list(input: Parameters<SubappJobSchedulerApi["list"]>[0] = {}): Promise<readonly SubappJob[]> { return await this.#call("list", [input]) }
  async allJobs(): Promise<readonly SubappJob[]> { return await this.#call("allJobs", []) }
  async deleteCompleted(input: Parameters<SubappJobSchedulerApi["deleteCompleted"]>[0]): Promise<void> { await this.#call("deleteCompleted", [input]) }
  async reportProgress(jobId: string, progress: NonNullable<SubappJob["progress"]>): Promise<void> { await this.#call("reportProgress", [jobId, progress]) }
  async cancel(jobId: string): Promise<void> { await this.#call("cancel", [jobId], 90_000) }
  async cancelRpcJobs(matches: (rpc: NonNullable<SubappJob["rpc"]>) => boolean): Promise<void> {
    const jobs = await this.allJobs()
    await Promise.all(jobs.filter(job => (job.state === "queued" || job.state === "running") && job.rpc !== undefined && matches(job.rpc)).map(async job => await this.cancel(job.jobId)))
  }
  async cancelEventJobsBy(match: { installationIds?: readonly string[]; grantIds?: readonly string[] }): Promise<void> {
    const installations = new Set(match.installationIds ?? [])
    const grants = new Set(match.grantIds ?? [])
    await this.cancelEventJobs(delivery => installations.has(delivery.source.publisher.installationId) || installations.has(delivery.subscriber.installationId) || grants.has(delivery.publishGrantId) || grants.has(delivery.subscribeGrantId))
  }
  async cancelEventJobs(matches: (delivery: NonNullable<SubappJob["eventDelivery"]>) => boolean): Promise<void> {
    const jobs = await this.allJobs()
    await Promise.all(jobs.filter(job => (job.state === "queued" || job.state === "running") && job.eventDelivery !== undefined && matches(job.eventDelivery)).map(async job => await this.cancel(job.jobId)))
  }
  async removeInstallation(installationId: string): Promise<void> { await this.#call("removeInstallation", [installationId], 90_000) }
  async suspendInstallation(installationId: string): Promise<void> { await this.#call("suspendInstallation", [installationId], 90_000) }
  async pauseInstallation(installationId: string): Promise<void> { if (this.#child === undefined) return; await this.#call("pauseInstallation", [installationId]) }
  async resumeInstallation(installationId: string): Promise<void> { if (this.#child === undefined) return; await this.#call("resumeInstallation", [installationId]) }
  async beginShutdown(): Promise<void> { if (this.#child === undefined) return; await this.#call("beginShutdown", []) }
  async waitForRunning(): Promise<void> { if (this.#child === undefined) return; await this.#call("waitForRunning", [], 90_000) }
  async recover(): Promise<void> { if (!existsSync(path.join(this.#input.dataRoot, "subapps", "jobs"))) return; await this.#call("recover", []) }
  async drain(): Promise<void> { if (!existsSync(path.join(this.#input.dataRoot, "subapps", "jobs"))) return; await this.#call("drain", []) }
  async terminate(): Promise<void> {
    this.#closing = true
    if (this.#child !== undefined) {
      try { await this.#call("shutdown", [], 10_000) } catch { /* 忽略退出阶段错误。 */ }
      try { this.#child.kill() } catch { /* 已退出。 */ }
    }
    this.#child = undefined
    this.#spawned = undefined
  }
}

/** Electron 主进程优先把 Job 调度器放到 utilityProcess；其他运行环境回退本地实现。 */
export const createSubappJobScheduler = (input: SubappJobSchedulerOptions & { workerPath?: string }): SubappJobSchedulerApi => {
  const available = process.versions.electron !== undefined && input.workerPath !== undefined && existsSync(input.workerPath)
  if (!available) return new SubappJobScheduler(input)
  try { return new RemoteJobScheduler(input.workerPath!, input) }
  catch (error) {
    console.error("[subapp] 无法启动 SubApp Job 调度 utilityProcess，回退主进程内调度器。", error)
    return new SubappJobScheduler(input)
  }
}
