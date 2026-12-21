import { randomUUID } from "node:crypto"

import type { SubappAppCall, SubappAppCallResult, SubappAppCaller, SubappAppCallerIdentity, SubappAppCallerTarget, SubappAppJobStatus, SubappAppMethod, SubappAppMethodTarget, SubappDataOperation, SubappDataOperationTarget, SubappDataPage, SubappDataResult, SubappJob, SubappServiceResult } from "@pi/shared-types"

import { DataCursors, dataFields, dataGrantKey, pickDataFields, type DataCall } from "./data-gateway.ts"
import type { SubappDiagnostics } from "./diagnostics.ts"
import { appCallerInstallationId, appCallerTarget, appMethodGrant, sameAppCaller, type StoredInstallation, type SubappInstallationStore } from "./installation-store.ts"
import type { SubappJobSchedulerApi } from "./job-scheduler.ts"
import { SubappPackageError } from "./package-store.ts"
import type { SubappRuntimeManager } from "./runtime-manager.ts"
import { isServiceJson, isServiceObject, matchesServiceSchema } from "./service-schema.ts"

const failure = (code: string, message: string): Extract<SubappServiceResult, { ok: false }> => ({ ok: false, code, message })
const unavailable = () => failure("runtime_unavailable", "应用或公开方法当前不可用。")
const denied = () => failure("denied", "此调用方未获该应用操作的授权。")
const cancelled = () => failure("cancelled", "应用调用已取消。")

type OperationTarget = SubappAppMethodTarget | SubappDataOperationTarget
type Operation = SubappAppMethod | SubappDataOperation

const grantKey = (target: OperationTarget): string => "resource" in target ? dataGrantKey(target) : target.method

export class SubappAppRpc {
  readonly #cursors = new DataCursors()
  readonly #active = new Map<string, { target: OperationTarget; caller?: SubappAppCallerIdentity; controller: AbortController }>()
  readonly #paused = new Set<string>()
  readonly #submissions = new Map<string, { targetId: string; callerId?: string; pending: Promise<SubappJob> }>()

  constructor(private readonly deps: {
    installations: SubappInstallationStore
    runtimes: SubappRuntimeManager
    jobs: SubappJobSchedulerApi
    diagnostics: SubappDiagnostics
    available: (installationId: string) => boolean
    serialize: <T>(installationId: string, operation: () => Promise<T>) => Promise<T>
    /** 授权变化后由 Host 刷新主对话工具；返回的 Promise 会被等待，保证撤权立即生效。 */
    onAccessChanged?: (installationId: string) => Promise<void>
  }) {}

  #ready(installation: StoredInstallation | undefined): installation is StoredInstallation {
    return installation?.state === "ready" && installation.upgrade === undefined && installation.recovery === undefined &&
      !this.#paused.has(installation.installationId) && this.deps.available(installation.installationId)
  }

  #published(installation: StoredInstallation): SubappAppMethod[] {
    if (!this.#ready(installation)) return []
    const { installationId, packageId, packageHash } = installation
    return this.deps.runtimes.publicMethods(installationId).flatMap(method => method.exposure === undefined ? [] : [{
      installationId, packageId, packageHash, displayName: installation.displayName ?? packageId,
      method: method.name, apiVersion: method.exposure.apiVersion, description: method.exposure.description,
      allowedCallers: method.allowedCallers, inputSchema: method.inputSchema, outputSchema: method.outputSchema,
      requiredCapabilities: method.requiredCapabilities, effect: method.exposure.effect,
      ...(method.exposure.writeCollection === undefined ? {} : { writeCollection: method.exposure.writeCollection }),
      execution: method.exposure.execution,
      granted: method.allowedCallers.includes("host") && appMethodGrant(installation, method.name) !== undefined,
      agentGranted: method.allowedCallers.includes("agent") && appMethodGrant(installation, method.name, "agent") !== undefined,
    }])
  }

  #publishedData(installation: StoredInstallation): SubappDataOperation[] {
    if (!this.#ready(installation)) return []
    const { installationId, packageId, packageHash } = installation
    return (this.deps.runtimes.interop(installationId)?.resources ?? []).flatMap(resource => resource.operations.map(operation => {
      const target = { installationId, packageHash, resource: resource.name, apiVersion: resource.apiVersion, operation: operation.operation }
      return {
        ...target, packageId, displayName: installation.displayName ?? packageId, description: operation.description,
        allowedCallers: operation.allowedCallers, inputSchema: operation.inputSchema, fields: dataFields(operation),
        granted: operation.allowedCallers.includes("host") && appMethodGrant(installation, grantKey(target)) !== undefined,
      }
    }))
  }

  #requested<T extends Operation>(caller: StoredInstallation, operation: T): T | undefined {
    if (!this.#ready(caller) || caller.installationId === operation.installationId || !operation.allowedCallers.includes("subapp")) return undefined
    for (const request of this.deps.runtimes.interop(caller.installationId)?.requests ?? []) {
      if (request.packageId !== operation.packageId || request.apiVersion !== operation.apiVersion) continue
      if ("method" in operation && "method" in request && request.method === operation.method) return operation
      if ("resource" in operation && "resource" in request && request.resource === operation.resource && request.operation === operation.operation &&
          (request.fields === undefined || request.fields.every(field => operation.fields?.includes(field))))
        return { ...operation, fields: request.fields }
    }
    return undefined
  }

  async list(installationId?: string, caller?: SubappAppCallerTarget): Promise<readonly SubappAppMethod[]> {
    return await this.#list(installationId, caller, installation => this.#published(installation))
  }

  /** 仅返回主对话 Agent 已获授权、且所需能力已授予的公开方法。 */
  async listAgentMethods(installationId?: string): Promise<readonly SubappAppMethod[]> {
    const installations = installationId === undefined ? await this.deps.installations.list() : [await this.deps.installations.get(installationId)]
    return installations.flatMap(installation => {
      if (installation === undefined || !this.#ready(installation)) return []
      const granted = new Set(installation.grant.capabilities)
      return this.#published(installation).filter(method => method.allowedCallers.includes("agent") && method.agentGranted &&
        method.requiredCapabilities.every(capability => capability === "network.fetch" || capability === "network.directFetch" || granted.has(capability)))
    })
  }

  async listData(installationId?: string, caller?: SubappAppCallerTarget): Promise<readonly SubappDataOperation[]> {
    return await this.#list(installationId, caller, installation => this.#publishedData(installation))
  }

  async #list<T extends Operation>(installationId: string | undefined, caller: SubappAppCallerTarget | undefined, published: (installation: StoredInstallation) => readonly T[]): Promise<T[]> {
    const installations = installationId === undefined ? await this.deps.installations.list() : [await this.deps.installations.get(installationId)]
    const source = caller === undefined ? undefined : installationId === undefined ?
      installations.find(item => item?.installationId === caller.installationId) : await this.deps.installations.get(caller.installationId)
    if (caller !== undefined && (!this.#ready(source) || !sameAppCaller(appCallerTarget(source), caller))) return []
    return installations.flatMap(installation => !this.#ready(installation) ? [] : published(installation).flatMap(operation => {
      if (source === undefined) return [operation]
      const requested = this.#requested(source, operation)
      if (requested === undefined || appMethodGrant(installation, grantKey(operation), caller) === undefined) return []
      return [{ ...requested, granted: true }]
    }))
  }

  async listCallers(target: OperationTarget): Promise<readonly SubappAppCaller[]> {
    const installations = await this.deps.installations.list()
    const destination = installations.find(item => item.installationId === target.installationId)
    const operation = this.#find(destination, target)
    if (destination === undefined || operation === undefined || !operation.allowedCallers.includes("subapp")) return []
    return installations.flatMap(caller => {
      const identity = appCallerTarget(caller)
      const granted = appMethodGrant(destination, grantKey(operation), identity) !== undefined
      const requested = this.#requested(caller, operation)
      return granted || requested !== undefined
        ? [{ ...identity, packageId: caller.packageId, displayName: caller.displayName ?? caller.packageId, granted,
            ...(requested !== undefined && "resource" in requested ? { fields: requested.fields } : {}) }]
        : []
    })
  }

  #find(installation: StoredInstallation | undefined, target: OperationTarget): Operation | undefined {
    if (!this.#ready(installation) || installation.packageHash !== target.packageHash) return undefined
    if ("resource" in target) return this.#publishedData(installation).find(operation =>
      operation.resource === target.resource && operation.operation === target.operation && operation.apiVersion === target.apiVersion)
    return this.#published(installation).find(method => method.method === target.method && method.apiVersion === target.apiVersion)
  }

  async #resolve(target: OperationTarget, caller?: SubappAppCallerIdentity, revoking = false) {
    const [installation, source] = await Promise.all([
      this.deps.installations.get(target.installationId),
      caller === undefined || caller === "agent" ? undefined : this.deps.installations.get(caller.installationId),
    ])
    const operation = this.#find(installation, target)
    if (installation === undefined || operation === undefined) return undefined
    const grantId = appMethodGrant(installation, grantKey(operation), caller)
    if (caller === undefined) return operation.allowedCallers.includes("host") ? { operation, grantId, callerName: "主窗口", caller: undefined } : undefined
    if (caller === "agent") {
      if ("resource" in operation || !operation.allowedCallers.includes("agent")) return undefined
      return { operation, grantId, callerName: "主对话 Agent", caller: "agent" as const }
    }
    if (source === undefined || !sameAppCaller(appCallerTarget(source), caller)) return undefined
    const requested = this.#requested(source, operation)
    if (requested === undefined && !(revoking && grantId !== undefined)) return undefined
    return { operation: requested ?? operation, grantId, caller: appCallerTarget(source), callerName: source.displayName ?? source.packageId }
  }

  async setAccess(target: OperationTarget, approval: false | ((operation: Operation, callerName: string) => Promise<boolean>),
    caller?: SubappAppCallerIdentity, signal?: AbortSignal): Promise<boolean> {
    if (approval !== false) {
      const current = await this.#resolve(target, caller)
      if (current === undefined) throw new SubappPackageError("应用版本、调用方或公开操作已变更。")
      if (current.grantId === undefined && !await approval(current.operation, current.callerName)) return false
    }
    return await this.deps.serialize(target.installationId, async () => {
      const current = await this.#resolve(target, caller, approval === false)
      if (signal?.aborted) return false
      if (current === undefined) throw new SubappPackageError("应用版本、调用方或公开操作已变更。")
      await this.deps.installations.setAppMethodAccess(target.installationId, target.packageHash, grantKey(target), approval !== false, current.caller)
      if (approval === false && current.grantId !== undefined) {
        for (const active of this.#active.values())
          if (active.target.installationId === target.installationId && grantKey(active.target) === grantKey(target) && sameAppCaller(active.caller, caller))
            active.controller.abort()
        await this.deps.jobs.cancelRpcJobs(rpc => rpc.target.installationId === target.installationId && rpc.grantId === current.grantId)
      }
      await this.deps.onAccessChanged?.(target.installationId)
      return true
    })
  }

  async call(request: SubappAppCall, signal?: AbortSignal, caller?: SubappAppCallerIdentity): Promise<SubappAppCallResult> {
    const requestId = randomUUID()
    const startedAt = Date.now()
    const { installationId, packageHash, method, apiVersion, timeoutMs, input } = request
    const target = { installationId, packageHash, method, apiVersion }
    const { result, pending } = await this.deps.serialize(installationId, async (): Promise<{
      result?: SubappAppCallResult; pending?: Promise<SubappServiceResult>
    }> => {
      const current = await this.#resolve(target, caller)
      if (signal?.aborted) return { result: { requestId, ...cancelled() } }
      if (current?.grantId === undefined || "resource" in current.operation) {
        const installation = await this.deps.installations.get(installationId)
        const reason = this.#ready(installation) ? denied() : unavailable()
        return { result: { requestId, ...reason } }
      }
      if (!isServiceJson(input) || !matchesServiceSchema(input, current.operation.inputSchema))
        return { result: { requestId, ...failure("invalid_argument", "应用方法输入不符合声明。") } }
      if (current.operation.execution !== "job" && timeoutMs !== undefined && timeoutMs > 30_000)
        return { result: { requestId, ...failure("invalid_argument", "即时应用调用最多运行 30 秒。") } }
      if (current.operation.execution === "job") {
        const pending = this.deps.jobs.enqueue({ installationId, trigger: "manual", input: { value: input }, rpc: { target, caller, grantId: current.grantId, timeoutMs } })
        this.#submissions.set(requestId, { targetId: installationId, callerId: appCallerInstallationId(caller), pending })
        try {
          const job = await pending
          return { result: { requestId, ok: true, jobId: job.jobId } }
        } catch {
          return { result: { requestId, ...failure("busy", "应用任务无法排队，请稍后重试。") } }
        } finally { this.#submissions.delete(requestId) }
      }
      return { pending: this.#invoke({ ...target, input, timeoutMs }, requestId, signal, caller, false) }
    })
    const outcome = result ?? { requestId, ...await pending! }
    await this.#audit(target, caller, outcome.requestId, startedAt, outcome)
    return outcome
  }

  async callData(request: DataCall, signal?: AbortSignal, caller?: SubappAppCallerTarget): Promise<SubappDataResult> {
    const requestId = randomUUID()
    const startedAt = Date.now()
    const { installationId, packageHash, resource, apiVersion, operation, input, timeoutMs, cursor } = request
    const target = { installationId, packageHash, resource, apiVersion, operation }
    const { result, pending } = await this.deps.serialize(installationId, async (): Promise<{
      result?: SubappServiceResult; pending?: Promise<SubappServiceResult>
    }> => {
      const current = await this.#resolve(target, caller)
      if (signal?.aborted) return { result: cancelled() }
      if (current?.grantId === undefined || !("resource" in current.operation)) return { result: denied() }
      if (!isServiceObject(input) || !isServiceJson(input) || !matchesServiceSchema(input, current.operation.inputSchema))
        return { result: failure("invalid_argument", "数据操作输入不符合声明。") }
      const allowed = current.operation.fields ?? []
      const fields = [...(request.fields ?? allowed)].sort()
      if (fields.some(field => !allowed.includes(field))) return { result: failure("denied", "此调用方未获所选字段的授权。") }
      const scope = { installationId, grantId: current.grantId, key: grantKey(target), fields, input }
      const after = cursor === undefined ? undefined : this.#cursors.read(cursor, scope)
      if (cursor !== undefined && after === undefined) return { result: failure("invalid_argument", "分页游标已失效或与本次请求不匹配。") }
      const invoke = this.#invoke({ ...target, input: after === undefined ? input : { ...input, after }, timeoutMs }, requestId, signal, caller, false)
      return { pending: invoke.then(outcome => {
        if (!outcome.ok || operation === "write") return outcome
        // The runtime validates the full provider output before the gateway projects it.
        if (operation === "query") {
          const page = outcome.value as SubappDataPage
          return { ok: true, value: { items: page.items.map(item => pickDataFields(item, fields)),
            ...(page.nextCursor === undefined ? {} : { nextCursor: this.#cursors.issue(scope, page.nextCursor) }) } }
        }
        const { item } = outcome.value as { item?: Record<string, unknown> }
        return { ok: true, value: item === undefined ? {} : { item: pickDataFields(item, fields) } }
      }) }
    })
    const outcome = { requestId, ...(result ?? await pending!) }
    await this.#audit(target, caller, requestId, startedAt, outcome)
    return outcome
  }

  async #invoke(request: SubappAppCall | DataCall, requestId: string, signal: AbortSignal | undefined, caller: SubappAppCallerIdentity | undefined,
    queued: boolean): Promise<SubappServiceResult> {
    const { installationId } = request
    const controller = new AbortController()
    this.#active.set(requestId, { target: request, caller, controller })
    const executionSignal = signal === undefined ? controller.signal : AbortSignal.any([signal, controller.signal])
    try {
      if (executionSignal.aborted) return cancelled()
      const callerInstallationId = appCallerInstallationId(caller)
      if (this.#paused.has(installationId) || (callerInstallationId !== undefined && this.#paused.has(callerInstallationId))) return unavailable()
      const source = caller === undefined ? "host" : caller === "agent" ? "agent" : "subapp"
      const outcome = "resource" in request ?
        await this.deps.runtimes.callDataOperation(request, request.input, request.timeoutMs, requestId, executionSignal, source) :
        await this.deps.runtimes.callPublicMethod(request, requestId, executionSignal, source, queued)
      return executionSignal.aborted ? cancelled() : outcome
    } finally {
      this.#active.delete(requestId)
    }
  }

  async runJob(job: SubappJob & { rpc: NonNullable<SubappJob["rpc"]> }, signal: AbortSignal): Promise<SubappServiceResult> {
    const startedAt = Date.now()
    const { target, caller, grantId, timeoutMs } = job.rpc
    const current = await this.#resolve(target, caller)
    const result = signal.aborted ? cancelled() :
      current?.grantId !== grantId || "resource" in current.operation || current.operation.execution !== "job" ? denied() :
      await this.#invoke({ ...target, input: job.input["value"], timeoutMs }, job.jobId, signal, caller, true)
    await this.#audit(target, caller, job.jobId, startedAt, result)
    return result
  }

  async jobStatus(jobId: string, caller?: SubappAppCallerIdentity): Promise<SubappAppJobStatus | null> {
    const job = await this.#ownedJob(jobId, caller)
    if (job === undefined) return null
    const result = job.rpcResult ?? (job.error === undefined ? undefined : failure(job.error.code, "应用任务执行失败。"))
    return { jobId, state: job.state, result }
  }

  async cancelJob(jobId: string, caller?: SubappAppCallerIdentity): Promise<boolean> {
    if (await this.#ownedJob(jobId, caller) === undefined) return false
    await this.deps.jobs.cancel(jobId)
    return true
  }

  async #ownedJob(jobId: string, caller?: SubappAppCallerIdentity): Promise<SubappJob | undefined> {
    const job = await this.deps.jobs.get(jobId)
    if (job?.rpc === undefined || !sameAppCaller(job.rpc.caller, caller)) return undefined
    return (await this.#resolve(job.rpc.target, caller))?.grantId === job.rpc.grantId ? job : undefined
  }

  async suspend(installationId: string): Promise<void> {
    this.#paused.add(installationId)
    for (const active of this.#active.values())
      if (active.target.installationId === installationId || appCallerInstallationId(active.caller) === installationId) active.controller.abort()
    await Promise.allSettled([...this.#submissions.values()].filter(item =>
      item.targetId === installationId || item.callerId === installationId).map(item => item.pending))
    await this.deps.jobs.cancelRpcJobs(rpc => rpc.target.installationId === installationId || appCallerInstallationId(rpc.caller) === installationId)
  }

  resume(installationId: string): void { this.#paused.delete(installationId) }

  async #audit(target: OperationTarget, caller: SubappAppCallerIdentity | undefined, requestId: string, startedAt: number,
    outcome: SubappServiceResult | SubappAppCallResult): Promise<void> {
    await this.deps.diagnostics.recordAppCall({ installationId: target.installationId, method: grantKey(target), requestId,
      operation: "resource" in target ? `data.${target.operation}` : "app.rpc.call",
      source: caller === undefined ? "host" : caller === "agent" ? "agent" : "subapp",
      ...(appCallerInstallationId(caller) === undefined ? {} : { callerInstallationId: appCallerInstallationId(caller) }),
      durationMs: Date.now() - startedAt, ...(outcome.ok ? {} : { code: outcome.code }) })
  }
}
