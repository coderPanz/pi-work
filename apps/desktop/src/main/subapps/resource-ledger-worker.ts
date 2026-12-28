/** SubApp 资源账本 utilityProcess：独立 SQLite 账本，按 UTC 日/Job 周期记账，不阻塞主进程。 */
import type { ParentPort } from "electron"

import { SubappResourceLedger } from "./resource-ledger.ts"
import type { ResourceLedgerMethod, ResourceLimits, ResourceWorkerRequest } from "./resource-ledger-protocol.ts"
import { SubappResourceQuotaError } from "./resource-errors.ts"

const parentPort = (process as unknown as { parentPort?: ParentPort }).parentPort
if (parentPort === undefined) throw new Error("SubApp 资源账本 worker 必须在 Electron utilityProcess 中运行。")
const dataRoot = process.argv[2]
if (dataRoot === undefined || dataRoot === "") throw new Error("SubApp 资源账本 worker 缺少 dataRoot。")
const ledger = new SubappResourceLedger(dataRoot)

const reply = (message: unknown): void => { parentPort.postMessage(message) }
const serializeError = (error: unknown): { name: string; message: string } => ({
  name: error instanceof Error ? error.name : "Error",
  message: error instanceof Error ? error.message : String(error),
})
const check = (input: { amount: number; consumed?: boolean; resource: string }, limits: ResourceLimits) => (installation: number, job: number): void => {
  const exceeded = (current: number, limit: number): boolean => input.amount === 0 ? current >= limit : current + input.amount > limit
  if (!input.consumed && limits.installation !== undefined && exceeded(installation, limits.installation)) throw new SubappResourceQuotaError(`Subapp installation ${input.resource} 配额不足。`)
  if (!input.consumed && limits.job !== undefined && exceeded(job, limits.job)) throw new SubappResourceQuotaError(`Subapp Job ${input.resource} 配额不足。`)
}

parentPort.on("message", (event: { data: unknown }) => {
  const request = event.data as ResourceWorkerRequest
  void (async () => {
    try {
      if (request.type === "shutdown") { ledger.close(); reply({ id: request.id, ok: true, value: undefined }); return }
      const method = request.method as ResourceLedgerMethod
      let value: unknown
      if (method === "charge") {
        if (request.limits === undefined) throw new Error("资源账本 charge 缺少 limits。")
        const input = request.args[0] as { installationId: string; jobId?: string; occurrenceId?: string; resource: "aiTokens" | "networkBytes" | "blobBytes"; amount: number; consumed?: boolean }
        value = ledger.charge(input, check(input, request.limits))
      } else if (method === "usage") value = ledger.usage(request.args[0] as string)
      else if (method === "jobUsage") value = ledger.jobUsage(request.args[0] as string, request.args[1] as string)
      else if (method === "jobKeys") value = ledger.jobKeys(request.args[0] as { jobId: string; occurrenceId: string } | undefined)
      else if (method === "releaseJob") value = ledger.releaseJob(request.args[0] as string, request.args[1] as string | undefined)
      else if (method === "removeInstallation") value = ledger.removeInstallation(request.args[0] as string)
      else if (method === "close") value = ledger.close()
      else throw new Error("未知的资源账本操作。")
      reply({ id: request.id, ok: true, value })
    } catch (error) {
      reply({ id: request.id, ok: false, error: serializeError(error) })
    }
  })()
})
