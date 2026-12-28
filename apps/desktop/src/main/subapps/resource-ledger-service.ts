import { randomUUID } from "node:crypto"
import { existsSync } from "node:fs"
import type { UtilityProcess } from "electron"

import { SubappResourceQuotaError } from "./resource-errors.ts"
import { SubappResourceLedger } from "./resource-ledger.ts"
import type { ResourceJobKey, ResourceJobRow, ResourceLedgerMethod, ResourceLimits, ResourceUsage, ResourceWorkerRequest, ResourceWorkerResponse } from "./resource-ledger-protocol.ts"
import type { SubappJobResource } from "./job-resource-governor.ts"

export interface AsyncResourceLedger {
  charge(input: { installationId: string; jobId?: string; occurrenceId?: string; resource: SubappJobResource; amount: number; consumed?: boolean }, limits: ResourceLimits): Promise<{ installation: number; job: number }>
  usage(installationId: string): Promise<ResourceUsage>
  jobUsage(jobId: string, occurrenceId: string): Promise<ResourceJobRow | undefined>
  jobKeys(after?: { jobId: string; occurrenceId: string }): Promise<readonly ResourceJobKey[]>
  releaseJob(jobId: string, occurrenceId?: string): Promise<void>
  removeInstallation(installationId: string): Promise<void>
  close(): Promise<void>
}

const buildCheck = (input: { amount: number; consumed?: boolean; resource: SubappJobResource }, limits: ResourceLimits): ((installation: number, job: number) => void) => (installation, job) => {
  const exceeded = (current: number, limit: number): boolean => input.amount === 0 ? current >= limit : current + input.amount > limit
  if (!input.consumed && limits.installation !== undefined && exceeded(installation, limits.installation)) throw new SubappResourceQuotaError(`Subapp installation ${input.resource} 配额不足。`)
  if (!input.consumed && limits.job !== undefined && exceeded(job, limits.job)) throw new SubappResourceQuotaError(`Subapp Job ${input.resource} 配额不足。`)
}

const createLocalLedger = (dataRoot: string): AsyncResourceLedger => {
  const ledger = new SubappResourceLedger(dataRoot)
  return {
    charge: async (input, limits) => ledger.charge(input, buildCheck(input, limits)),
    usage: async installationId => ledger.usage(installationId),
    jobUsage: async (jobId, occurrenceId) => ledger.jobUsage(jobId, occurrenceId),
    jobKeys: async after => ledger.jobKeys(after),
    releaseJob: async (jobId, occurrenceId) => ledger.releaseJob(jobId, occurrenceId),
    removeInstallation: async installationId => ledger.removeInstallation(installationId),
    close: async () => ledger.close(),
  }
}

const reviveError = (error: { name: string; message: string }): Error =>
  error.name === "SubappResourceQuotaError" ? new SubappResourceQuotaError(error.message) : new Error(error.message)

class UtilityResourceLedger implements AsyncResourceLedger {
  readonly #dataRoot: string
  readonly #workerPath: string
  readonly #pending = new Map<string, { resolve: (value: unknown) => void; reject: (error: Error) => void; timer: ReturnType<typeof setTimeout> }>()
  #child: UtilityProcess | undefined
  #spawned: Promise<void> | undefined
  #closing = false

  constructor(input: { dataRoot: string; workerPath: string }) {
    this.#dataRoot = input.dataRoot
    this.#workerPath = input.workerPath
  }

  #ensure(): Promise<void> {
    if (this.#spawned !== undefined) return this.#spawned
    if (this.#closing) return Promise.reject(new Error("SubApp 资源账本进程正在关闭。"))
    this.#spawned = new Promise<void>((resolve, reject) => {
      void import("electron").then(({ utilityProcess }) => {
      let child: UtilityProcess
      try {
        child = utilityProcess.fork(this.#workerPath, [this.#dataRoot], { serviceName: "WorkPi SubApp Resources", stdio: "pipe" })
      } catch (error) { reject(error); return }
      this.#child = child
      child.stderr?.on("data", data => console.error("[subapp-resource-worker]", String(data).trim()))
      child.on("message", message => {
        const response = message as ResourceWorkerResponse
        const pending = this.#pending.get(response.id)
        if (pending === undefined) return
        this.#pending.delete(response.id)
        clearTimeout(pending.timer)
        if (response.ok) pending.resolve(response.value)
        else pending.reject(reviveError(response.error))
      })
      child.on("exit", code => {
        this.#child = undefined
        this.#spawned = undefined
        if (!this.#closing) console.error(`[subapp] SubApp 资源账本进程意外退出（code ${code}），将在下次请求时重建。`)
        const error = new Error(`SubApp 资源账本进程已退出（code ${code}）。`)
        for (const pending of this.#pending.values()) { clearTimeout(pending.timer); pending.reject(error) }
        this.#pending.clear()
      })
      child.once("spawn", () => {
        if (process.env.PI_LOG_LEVEL === "debug") console.log("[subapp] resource ledger worker spawned", { pid: child.pid })
        resolve()
      })
      }).catch(reject)
    })
    return this.#spawned
  }

  async #call(method: ResourceLedgerMethod, args: unknown[], limits?: ResourceLimits): Promise<unknown> {
    await this.#ensure()
    const child = this.#child
    if (child === undefined) throw new Error("SubApp 资源账本进程不可用。")
    const id = randomUUID()
    return await new Promise<unknown>((resolve, reject) => {
      const timer = setTimeout(() => { this.#pending.delete(id); reject(new Error("SubApp 资源账本操作超时。")) }, 30_000)
      this.#pending.set(id, { resolve, reject, timer })
      child.postMessage({ id, type: "call", method, args, ...(limits === undefined ? {} : { limits }) } satisfies ResourceWorkerRequest)
    })
  }

  async charge(input: { installationId: string; jobId?: string; occurrenceId?: string; resource: SubappJobResource; amount: number; consumed?: boolean }, limits: ResourceLimits): Promise<{ installation: number; job: number }> {
    return await this.#call("charge", [input], limits) as { installation: number; job: number }
  }
  async usage(installationId: string): Promise<ResourceUsage> { return await this.#call("usage", [installationId]) as ResourceUsage }
  async jobUsage(jobId: string, occurrenceId: string): Promise<ResourceJobRow | undefined> { return await this.#call("jobUsage", [jobId, occurrenceId]) as ResourceJobRow | undefined }
  async jobKeys(after?: { jobId: string; occurrenceId: string }): Promise<readonly ResourceJobKey[]> { return await this.#call("jobKeys", [after]) as readonly ResourceJobKey[] }
  async releaseJob(jobId: string, occurrenceId?: string): Promise<void> { await this.#call("releaseJob", [jobId, occurrenceId]) }
  async removeInstallation(installationId: string): Promise<void> { await this.#call("removeInstallation", [installationId]) }
  async close(): Promise<void> {
    this.#closing = true
    if (this.#child !== undefined) {
      try { await this.#call("close", []) } catch { /* 忽略关闭阶段错误。 */ }
      try { this.#child.kill() } catch { /* 已退出。 */ }
    }
    this.#child = undefined
    this.#spawned = undefined
  }
}

export const createSubappResourceLedger = (input: { dataRoot: string; workerPath?: string }): AsyncResourceLedger => {
  const available = process.versions.electron !== undefined && input.workerPath !== undefined && existsSync(input.workerPath)
  if (!available) return createLocalLedger(input.dataRoot)
  try { return new UtilityResourceLedger({ dataRoot: input.dataRoot, workerPath: input.workerPath! }) }
  catch (error) {
    console.error("[subapp] 无法启动 SubApp 资源账本 utilityProcess，回退主进程内账本。", error)
    return createLocalLedger(input.dataRoot)
  }
}
