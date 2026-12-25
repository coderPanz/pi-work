import type { JsonValue } from "@earendil-works/chord"
import { RESOURCE_LIMITS } from "@pi/shared-types"
import type { SubappAiToolActivity, SubappInstallation, SubappJob, SubappJobEvent, SubappJobStatus, SubappRecordModel, SubappSdkRequest, SubappWeeklyDraft, SubappWeeklyDraftAttachment, SubappWeeklyDraftResult, SubappTransactionalEvent, ViewSnapshot } from "@pi/shared-types"
import type { SubappJobResource } from "./job-resource-governor.ts"

import { constants } from "node:fs"
import { createHash, randomUUID } from "node:crypto"
import { appendFile, lstat, mkdir, open, opendir, realpath, rename, rm, writeFile } from "node:fs/promises"
import path from "node:path"

import { StorageDeniedError, StorageQuotaError } from "./storage-broker.ts"
import { createSubappStorageProvider, type AsyncStorageBroker, type SubappStorageProvider } from "./storage-service.ts"
import type { SubappEventBusApi } from "./event-bus.ts"
import { appCallerTarget } from "./installation-store.ts"
import type { SubappAiProfile } from "./ai-session-manager.ts"
import type { SubappSdkDispatcher } from "./electron-runtime-adapter.ts"
import type { SubappJobSchedulerApi } from "./job-scheduler.ts"
import { SubappResourceQuotaError } from "./job-resource-governor.ts"
import { SubappPackageError } from "./package-store.ts"
import { isServiceJson, matchesServiceSchema, validateJsonSchema } from "./service-schema.ts"
import type { SubappKnowledgeGateway } from "./knowledge-gateway.ts"
import { applyProposal, createProposal, getProposal, parseKnowledgeDocument, ProjectIntelligenceStore, proposalDiff, readContextLogs, rejectProposal, rollbackProposal, scanProject, validateProject } from "@pi/project-intelligence"
import { dispatchSubappKnowledge, knowledgeOperations } from "./knowledge-sdk.ts"
import { parseProjectCommandLine, ProjectWorkspace, projectCommandPresetNames, type ProjectWorkspaceBinding, type SubappProjectCheckpoints, type SubappProjectWorkspaces } from "./project-workspace.ts"

const maxNetworkRequestsPerInstallation = RESOURCE_LIMITS.subapp.sdkMaxNetworkRequestsPerInstallation
const maxRequestsPerInstallation = RESOURCE_LIMITS.subapp.sdkMaxRequestsPerInstallation
export function subappBrowserUrl(value: unknown): string {
  if (typeof value !== "string" || value.length === 0 || value.length > 8192 || value.trim() !== value) throw new SubappPackageError("浏览器网址无效。")
  let url: URL
  try { url = new URL(value) } catch { throw new SubappPackageError("请输入完整的 HTTP 或 HTTPS 网址。") }
  if ((url.protocol !== "http:" && url.protocol !== "https:") || url.username !== "" || url.password !== "") throw new SubappPackageError("浏览器只支持不含凭据的 HTTP 或 HTTPS 网址。")
  return url.href
}

/** SDK dispatcher：受权限控制的能力每次按 installation grant 重新授权。 */
export class SubappSdkBrokerDispatcher implements SubappSdkDispatcher {
  readonly #storage = new Map<string, Promise<AsyncStorageBroker>>()
  readonly #storageProvider: SubappStorageProvider
  readonly #jobEvents = new Map<string, readonly SubappJobEvent[]>()
  readonly #networkRequests = new Map<string, number>()
  readonly #requests = new Map<string, number>()
  readonly #workspace: { id: string; root: string }
  readonly #auditFile: string
  readonly #aiRun?: (input: { installation: SubappInstallation; sessionName: string; profile: SubappAiProfile; prompt: string; modelId?: string; signal?: AbortSignal; jobId?: string; occurrenceId?: string; onProgress?: (snapshot: ViewSnapshot) => void; projectBindingId?: string }) => Promise<{ output: string; textOutput?: string; chargedTokens: number; activity?: SubappAiToolActivity }>
  readonly #aiModels?: (installation: SubappInstallation) => Promise<{ models: readonly { id: string; name: string }[]; modelId?: string }>
  readonly #saveWeeklyDraft?: (installation: SubappInstallation, draft: SubappWeeklyDraft, signal?: AbortSignal) => Promise<void>
  readonly #browserOpen?: (installation: SubappInstallation, url: string) => void
  readonly #charge?: (input: { installationId: string; jobId?: string; occurrenceId?: string; resource: SubappJobResource; amount: number; consumed?: boolean }) => void | Promise<void>
  readonly #jobs?: { scheduler: SubappJobSchedulerApi; canEnqueue: (installationId: string) => Promise<boolean>; canDeliver?: (installationId: string) => Promise<boolean> }
  readonly #onJobRequest?: (jobId: string, occurrenceId: string) => () => void
  readonly #outboxRunning = new Map<string, Promise<void>>()
  #outboxTimer: ReturnType<typeof setInterval> | undefined
  #closing = false
  #events?: SubappEventBusApi
  readonly #knowledge?: SubappKnowledgeGateway
  readonly #projectWorkspaces?: SubappProjectWorkspaces
  readonly #chooseProjectDirectory?: () => Promise<string | undefined>
  readonly #confirmProjectOperation?: (input: { installation: SubappInstallation; binding: ProjectWorkspaceBinding; action: "revert" | "commit" | "branch" | "command" | "rollback"; detail: string; signal?: AbortSignal }) => Promise<boolean>
  readonly #projectCheckpoints?: SubappProjectCheckpoints
  readonly #confirmProjectBindPath?: (input: { installation: SubappInstallation; rootPath: string; detail: string; signal?: AbortSignal }) => Promise<boolean>

  bindEvents(events: SubappEventBusApi): void { this.#events = events }

  constructor(dataRoot: string, workspace: { id: string; root: string }, aiRun?: (input: { installation: SubappInstallation; sessionName: string; profile: SubappAiProfile; prompt: string; modelId?: string; signal?: AbortSignal; jobId?: string; occurrenceId?: string; onProgress?: (snapshot: ViewSnapshot) => void; projectBindingId?: string }) => Promise<{ output: string; textOutput?: string; chargedTokens: number; activity?: SubappAiToolActivity }>, charge?: (input: { installationId: string; jobId?: string; occurrenceId?: string; resource: SubappJobResource; amount: number; consumed?: boolean }) => void | Promise<void>, jobs?: { scheduler: SubappJobSchedulerApi; canEnqueue: (installationId: string) => Promise<boolean>; canDeliver?: (installationId: string) => Promise<boolean> }, onJobRequest?: (jobId: string, occurrenceId: string) => () => void, aiModels?: (installation: SubappInstallation) => Promise<{ models: readonly { id: string; name: string }[]; modelId?: string }>, browserOpen?: (installation: SubappInstallation, url: string) => void, saveWeeklyDraft?: (installation: SubappInstallation, draft: SubappWeeklyDraft, signal?: AbortSignal) => Promise<void>, knowledge?: SubappKnowledgeGateway, storageProvider?: SubappStorageProvider, projectWorkspaces?: SubappProjectWorkspaces, chooseProjectDirectory?: () => Promise<string | undefined>, confirmProjectOperation?: (input: { installation: SubappInstallation; binding: ProjectWorkspaceBinding; action: "revert" | "commit" | "branch" | "command" | "rollback"; detail: string; signal?: AbortSignal }) => Promise<boolean>, projectCheckpoints?: SubappProjectCheckpoints, confirmProjectBindPath?: (input: { installation: SubappInstallation; rootPath: string; detail: string; signal?: AbortSignal }) => Promise<boolean>) {
    this.#workspace = { id: workspace.id, root: path.resolve(workspace.root) }
    this.#auditFile = path.join(path.resolve(dataRoot), "subapps", "audit", "sdk.jsonl")
    this.#aiRun = aiRun
    this.#aiModels = aiModels
    this.#browserOpen = browserOpen
    this.#saveWeeklyDraft = saveWeeklyDraft
    this.#knowledge = knowledge
    this.#projectWorkspaces = projectWorkspaces
    this.#chooseProjectDirectory = chooseProjectDirectory
    this.#confirmProjectOperation = confirmProjectOperation
    this.#projectCheckpoints = projectCheckpoints
    this.#confirmProjectBindPath = confirmProjectBindPath
    this.#storageProvider = storageProvider ?? createSubappStorageProvider({ dataRoot: `${path.resolve(dataRoot)}/subapps` })
    this.#charge = charge
    this.#jobs = jobs
    this.#onJobRequest = onJobRequest
  }

  async dispatch(input: { installation: SubappInstallation; source: "ui" | "service"; request: SubappSdkRequest; uiStorageWritesAllowed?: boolean; jobId?: string; occurrenceId?: string; signal?: AbortSignal; onAiProgress?: (snapshot: ViewSnapshot) => void }): Promise<unknown> {
    const installationId = input.installation.installationId
    const active = this.#requests.get(installationId) ?? 0
    if (active >= maxRequestsPerInstallation) {
      await this.#audit(input, "denied", "resource_quota_exceeded")
      throw new SubappResourceQuotaError("当前应用的并发 SDK 请求已达到上限。")
    }
    this.#requests.set(installationId, active + 1)
    const finishJobRequest = input.jobId === undefined ? undefined : this.#onJobRequest?.(input.jobId, input.occurrenceId ?? input.jobId)
    try {
      const result = await this.#dispatch(input)
      const failed = input.request.operation === "yach.weeklyDraft.save" && (result as SubappWeeklyDraftResult).ok === false
      await this.#audit(input, failed ? "failed" : "allowed")
      return result
    } catch (error) {
      const denied = error instanceof SubappPackageError || error instanceof StorageDeniedError || error instanceof StorageQuotaError || error instanceof SubappResourceQuotaError
      const code = error instanceof StorageDeniedError || error instanceof StorageQuotaError || error instanceof SubappResourceQuotaError ? error.code : undefined
      await this.#audit(input, denied ? "denied" : "failed", code)
      throw error
    } finally {
      const remaining = (this.#requests.get(installationId) ?? 1) - 1
      if (remaining === 0) this.#requests.delete(installationId)
      else this.#requests.set(installationId, remaining)
      try { finishJobRequest?.() } catch (error) { console.error("[subapp] Job 资源账本清理失败", error) }
    }
  }

  async #dispatch(input: { installation: SubappInstallation; source: "ui" | "service"; request: SubappSdkRequest; uiStorageWritesAllowed?: boolean; jobId?: string; occurrenceId?: string; signal?: AbortSignal; onAiProgress?: (snapshot: ViewSnapshot) => void }): Promise<unknown> {
    input.signal?.throwIfAborted()
    const { installation, request } = input
    if (knowledgeOperations.has(request.operation)) return await dispatchSubappKnowledge(this.#knowledge, input)
    if (request.operation === "yach.weeklyDraft.save") {
      if (input.source !== "ui" || !installation.grant.capabilities.includes("yach.weeklyDraft.save"))
        throw new SubappPackageError("当前页面未获周报草稿保存权限。")
      if (this.#saveWeeklyDraft === undefined) throw new SubappPackageError("当前宿主未配置周报草稿保存。")
      const draft = parseWeeklyDraft(request.payload["draft"])
      try {
        await this.#saveWeeklyDraft(installation, draft, input.signal)
        return { ok: true } satisfies SubappWeeklyDraftResult
      } catch (error) {
        return { ok: false, message: error instanceof Error ? error.message : "周报草稿保存失败，请重试。" } satisfies SubappWeeklyDraftResult
      }
    }
    if (request.operation === "events.publish" || request.operation === "events.transactionRecords") {
      if (this.#events === undefined) throw new SubappPackageError("宿主未启用互联事件。")
      const { topic, payload, conditions, actions, whenAuthorized } = request.payload
      const transactional = request.operation === "events.transactionRecords"
      if (transactional && (input.source !== "service" || !installation.grant.capabilities.includes("storage.records")))
        throw new SubappPackageError("互联事件事务须由具有记录写入权限的 Service 执行。")
      const result = await this.#events.publish(appCallerTarget(installation), topic, payload, input.signal,
        transactional ? { conditions, actions, whenAuthorized } : undefined)
      return transactional ? result : { eventId: result.eventId }
    }
    if (request.operation === "browser.open") {
      if (input.source !== "ui") throw new SubappPackageError("浏览器只能由可见的子应用页面打开。")
      const url = subappBrowserUrl(request.payload["url"])
      if (this.#browserOpen === undefined) throw new SubappPackageError("宿主浏览器不可用。")
      this.#browserOpen(installation, url)
      return undefined
    }
    if (request.operation === "jobs.enqueue" || request.operation === "jobs.schedule" || request.operation === "jobs.scheduleRecurring" || request.operation === "jobs.emitEvent" || request.operation === "jobs.get" || request.operation === "jobs.list" || request.operation === "jobs.cancel" || request.operation === "jobs.delete") {
      // Service Job 不能等待自身取消，调用入口限定为本地 UI。
      if (input.source !== "ui") throw new SubappPackageError("Job 管理仅允许本地 Subapp UI 请求。")
      if (!installation.grant.capabilities.includes("jobs.manage")) throw new SubappPackageError("用户未授予 jobs.manage capability。")
      if (this.#jobs === undefined) throw new SubappPackageError("Host 未配置 Subapp Job Scheduler。")
      const { scheduler, canEnqueue } = this.#jobs
      if (request.operation === "jobs.emitEvent") {
        const name = request.payload["name"]
        const eventId = request.payload["eventId"]
        const data = request.payload["data"]
        if (typeof name !== "string" || typeof eventId !== "string" || eventId.length === 0 || Buffer.byteLength(eventId, "utf8") > 128 || typeof data !== "object" || data === null || Array.isArray(data)) throw new SubappPackageError("任务事件参数无效。")
        const event = this.#jobEvents.get(installation.installationId)?.find(item => item.name === name)
        if (event === undefined || !isServiceJson(data) || !matchesServiceSchema(data, event.inputSchema)) throw new SubappPackageError("任务事件未声明或输入不符合 schema。")
        if (!await canEnqueue(installation.installationId)) throw new SubappPackageError("仅 ready 的 Subapp 可以发布任务事件。")
        input.signal?.throwIfAborted()
        const idempotencyKey = createHash("sha256").update(JSON.stringify([name, eventId])).digest("hex")
        const job = await scheduler.enqueue({ installationId: installation.installationId, trigger: "event", origin: "subapp", input: { event: { name, eventId, data } }, idempotencyKey, idempotencyNamespace: "event" })
        return { jobId: job.jobId }
      }
      if (request.operation === "jobs.enqueue" || request.operation === "jobs.schedule" || request.operation === "jobs.scheduleRecurring") {
        const value = request.payload["input"]
        if (typeof value !== "object" || value === null || Array.isArray(value) || !isServiceJson(value)) throw new SubappPackageError("Job 输入必须是 64 KiB 以内的 JSON 对象。")
        const scheduledAt = request.operation === "jobs.enqueue" ? undefined : request.payload["scheduledAt"]
        if (request.operation !== "jobs.enqueue" && (typeof scheduledAt !== "number" || !Number.isSafeInteger(scheduledAt) || scheduledAt < 0))
          throw new SubappPackageError("Job 计划时间必须在未来一年内，以 Unix 毫秒表示。")
        const repeatEveryMs = request.operation === "jobs.scheduleRecurring" ? request.payload["repeatEveryMs"] : undefined
        if (request.operation === "jobs.scheduleRecurring" && (typeof repeatEveryMs !== "number" || !Number.isSafeInteger(repeatEveryMs) || repeatEveryMs < 60_000 || repeatEveryMs > 30 * 24 * 60 * 60 * 1_000)) throw new SubappPackageError("Job 周期间隔必须为 1 分钟至 30 天的整数毫秒。")
        const idempotencyKey = request.payload["idempotencyKey"]
        if (idempotencyKey !== undefined && (typeof idempotencyKey !== "string" || idempotencyKey.length === 0 || Buffer.byteLength(idempotencyKey, "utf8") > 128)) throw new SubappPackageError("Job 幂等键必须是 1–128 字节的字符串。")
        if (!await canEnqueue(installation.installationId)) throw new SubappPackageError("仅 ready 的 Subapp 可以创建后台 Job。")
        input.signal?.throwIfAborted()
        const job = await scheduler.enqueue({ installationId: installation.installationId, trigger: request.operation === "jobs.enqueue" ? "manual" : "schedule", origin: "subapp", input: value as Record<string, unknown>, ...(typeof scheduledAt === "number" ? { scheduledAt } : {}), ...(typeof repeatEveryMs === "number" ? { repeatEveryMs } : {}), ...(typeof idempotencyKey === "string" ? { idempotencyKey } : {}) })
        return { jobId: job.jobId }
      }
      if (request.operation === "jobs.list") {
        const jobs = await scheduler.list({ installationId: installation.installationId, origin: "subapp", activeFirst: true, limit: 50 })
        input.signal?.throwIfAborted()
        return jobs.map(jobStatus)
      }
      const jobId = request.payload["jobId"]
      if (typeof jobId !== "string" || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(jobId)) throw new SubappPackageError("Job 不存在。")
      const job = await scheduler.get(jobId)
      if (job === undefined || job.installationId !== installation.installationId || job.origin !== "subapp") throw new SubappPackageError("Job 不存在。")
      input.signal?.throwIfAborted()
      if (request.operation === "jobs.delete") { await scheduler.deleteCompleted({ jobId, installationId: installation.installationId }); return undefined }
      if (request.operation === "jobs.cancel") { await scheduler.cancel(jobId); return undefined }
      return jobStatus(job)
    }
    if (request.operation === "ai.models") {
      if (!installation.grant.capabilities.includes("ai.run")) throw new SubappPackageError("用户未授予 ai.run capability。")
      if (this.#aiModels === undefined) throw new SubappPackageError("Host 未配置 Subapp 模型目录。")
      return await this.#aiModels(installation)
    }
    if (request.operation === "ai.run") {
      if (input.source !== "service") throw new SubappPackageError("AI run 仅允许 Subapp Service Runtime 请求。")
      if (!installation.grant.capabilities.includes("ai.run")) throw new SubappPackageError("用户未授予 ai.run capability。")
      const sessionName = request.payload["sessionName"]
      const profile = request.payload["profile"]
      const prompt = request.payload["prompt"]
      if (typeof sessionName !== "string" || typeof profile !== "string" || typeof prompt !== "string" || !isAiProfile(profile)) throw new SubappPackageError("AI run 参数无效。")
      const modelId = request.payload["modelId"]
      if (modelId !== undefined && (typeof modelId !== "string" || modelId.length === 0 || modelId.length > 256 || modelId.trim() !== modelId)) throw new SubappPackageError("AI 模型 ID 无效。")
      const outputSchema = request.payload["outputSchema"]
      const validateOutput = Object.hasOwn(request.payload, "outputSchema")
      if (validateOutput) {
        if (!isServiceJson(outputSchema)) throw new SubappPackageError("AI 输出 schema 必须是有限大小和深度的 JSON。")
        try { validateJsonSchema(outputSchema) } catch { throw new SubappPackageError("AI 输出 schema 无效或包含不支持的约束。") }
      }
      if (this.#aiRun === undefined) throw new SubappPackageError("Host 未配置 Subapp AI runner。")
      const projectBindingId = request.payload["projectBindingId"]
      if (projectBindingId !== undefined) {
        if (typeof projectBindingId !== "string" || projectBindingId.length === 0 || projectBindingId.length > 128) throw new SubappPackageError("项目工作区绑定 ID 无效。")
        if (!installation.grant.capabilities.includes("workspace.project")) throw new SubappPackageError("用户未授予 workspace.project capability。")
        if (this.#projectWorkspaces === undefined || await this.#projectWorkspaces.get(installation.installationId, projectBindingId) === undefined) throw new SubappPackageError("项目工作区绑定不存在或已移除。")
      }
      await this.#charge?.({ installationId: installation.installationId, jobId: input.jobId, occurrenceId: input.occurrenceId, resource: "aiTokens", amount: 0 })
      const result = await this.#aiRun({ installation, sessionName, profile: profile as SubappAiProfile, prompt, ...(typeof modelId === "string" ? { modelId } : {}), signal: input.signal, jobId: input.jobId, occurrenceId: input.occurrenceId, onProgress: input.onAiProgress, ...(typeof projectBindingId === "string" ? { projectBindingId } : {}) })
      await this.#charge?.({ installationId: installation.installationId, jobId: input.jobId, occurrenceId: input.occurrenceId, resource: "aiTokens", amount: result.chargedTokens, consumed: true })
      input.signal?.throwIfAborted()
      if (validateOutput) {
        const output = result.textOutput ?? result.output
        if (Buffer.byteLength(output, "utf8") > RESOURCE_LIMITS.subapp.aiOutputBytes) throw new SubappPackageError("AI 输出超过 64 KiB 限制。")
        let value: unknown
        try { value = JSON.parse(output) } catch { throw new SubappPackageError("AI 输出不是有效 JSON。") }
        if (!isServiceJson(value) || !matchesServiceSchema(value, outputSchema as Record<string, unknown>)) throw new SubappPackageError("AI 输出不符合声明的 schema。")
        return { output, ...(result.activity === undefined ? {} : { activity: result.activity }) }
      }
      return { output: result.output, ...(result.activity === undefined ? {} : { activity: result.activity }) }
    }
    if (request.operation === "network.fetch") {
      const urlText = request.payload["url"]
      const method = request.payload["method"]
      if (typeof urlText !== "string" || typeof method !== "string") throw new SubappPackageError("network 请求参数无效。")
      const url = new URL(urlText)
      if (url.protocol !== "https:" && url.protocol !== "http:") throw new SubappPackageError("Network Broker 只允许 http / https。")
      if (url.username !== "" || url.password !== "") throw new SubappPackageError("Network Broker 不接受 URL 中的凭据。")
      const normalizedMethod = method.toUpperCase()
      if (!/^[!#$%&'*+.^_`|~0-9A-Z-]{1,64}$/.test(normalizedMethod)) throw new SubappPackageError("网络请求 method 格式无效。")
      const installationId = installation.installationId
      await this.#charge?.({ installationId, jobId: input.jobId, occurrenceId: input.occurrenceId, resource: "networkBytes", amount: 0 })
      const active = this.#networkRequests.get(installationId) ?? 0
      if (active >= maxNetworkRequestsPerInstallation) throw new SubappPackageError("当前应用的并发网络请求已达到上限。")
      this.#networkRequests.set(installationId, active + 1)
      try {
        const timeout = AbortSignal.timeout(30_000)
        const signal = input.signal === undefined ? timeout : AbortSignal.any([timeout, input.signal])
        const response = await fetch(url, { method: normalizedMethod, signal })
        const length = Number(response.headers.get("content-length") ?? "0")
        if (Number.isFinite(length) && length > RESOURCE_LIMITS.subapp.networkResponseBytes) {
          await response.body?.cancel().catch(() => {})
          throw new SubappPackageError("网络响应超过 1 MiB 限制。")
        }
        const bytes = await readNetworkBody(response, async amount => await this.#charge?.({ installationId, jobId: input.jobId, occurrenceId: input.occurrenceId, resource: "networkBytes", amount, consumed: true }))
        return { status: response.status, body: new TextDecoder().decode(bytes) }
      } finally {
        const remaining = (this.#networkRequests.get(installationId) ?? 1) - 1
        if (remaining === 0) this.#networkRequests.delete(installationId)
        else this.#networkRequests.set(installationId, remaining)
      }
    }
    if (request.operation.startsWith("workspace.project.")) {
      if (!installation.grant.capabilities.includes("workspace.project")) throw new SubappPackageError("用户未授予 workspace.project capability。")
      if (this.#projectWorkspaces === undefined) throw new SubappPackageError("Host 未启用项目工作区绑定。")
      const workspaces = this.#projectWorkspaces
      const bindingOf = async (bindingId: unknown): Promise<ProjectWorkspaceBinding> => {
        if (typeof bindingId !== "string" || bindingId.length === 0 || bindingId.length > 128) throw new SubappPackageError("项目工作区绑定 ID 无效。")
        const binding = await workspaces.get(installation.installationId, bindingId)
        if (binding === undefined) throw new SubappPackageError("项目工作区绑定不存在或已移除。")
        return binding
      }
      if (request.operation === "workspace.project.list") return (await workspaces.list(installation.installationId)).map(binding => ({ ...binding }))
      if (request.operation === "workspace.project.bind") {
        if (input.source !== "ui") throw new SubappPackageError("项目目录只能在本地 UI 中由用户选择。")
        if (this.#chooseProjectDirectory === undefined) throw new SubappPackageError("Host 未提供项目目录选择器。")
        const selected = await this.#chooseProjectDirectory()
        if (selected === undefined) return undefined
        return { ...await workspaces.bind(installation.installationId, selected) }
      }
      if (request.operation === "workspace.project.bindPath") {
        if (input.source !== "ui") throw new SubappPackageError("项目目录只能由本地 UI 在用户确认后绑定。")
        const rootPath = request.payload["rootPath"]
        if (typeof rootPath !== "string" || rootPath.trim().length === 0 || rootPath.length > 2048) throw new SubappPackageError("项目目录路径无效。")
        if (this.#confirmProjectBindPath === undefined) throw new SubappPackageError("Host 未提供项目目录授权确认器。")
        const confirmed = await this.#confirmProjectBindPath({
          installation,
          rootPath: rootPath.trim(),
          detail: `项目目录：${rootPath.trim()}\n允许后该应用的 AI 可在宿主确认下读取和修改此目录内文件，并执行项目命令。`,
          ...(input.signal === undefined ? {} : { signal: input.signal }),
        })
        if (!confirmed) throw new SubappPackageError("项目目录未获授权或已取消。")
        return { ...await workspaces.bind(installation.installationId, rootPath.trim()) }
      }
      if (request.operation === "workspace.project.remove") {
        const binding = await bindingOf(request.payload["bindingId"])
        return await workspaces.remove(installation.installationId, binding.bindingId)
      }
      if (request.operation === "workspace.project.gitStatus") {
        const binding = await bindingOf(request.payload["bindingId"])
        return await new ProjectWorkspace(binding.rootPath).gitStatus(input.signal)
      }
      if (request.operation === "workspace.project.gitDiff") {
        const binding = await bindingOf(request.payload["bindingId"])
        const relative = request.payload["path"]
        if (relative !== undefined && typeof relative !== "string") throw new SubappPackageError("Git diff 路径无效。")
        return await new ProjectWorkspace(binding.rootPath).gitDiff(relative, input.signal)
      }
      if (request.operation === "workspace.project.gitLog") {
        const binding = await bindingOf(request.payload["bindingId"])
        const limitValue = request.payload["limit"]
        if (limitValue !== undefined && (typeof limitValue !== "number" || !Number.isSafeInteger(limitValue))) throw new SubappPackageError("Git 历史条数无效。")
        return await new ProjectWorkspace(binding.rootPath).gitLog(typeof limitValue === "number" ? limitValue : 10, input.signal)
      }
      if (request.operation === "workspace.project.revert") {
        if (input.source !== "ui") throw new SubappPackageError("回滚项目文件只能由本地 UI 发起。")
        const binding = await bindingOf(request.payload["bindingId"])
        const relative = request.payload["path"]
        if (typeof relative !== "string" || relative.length === 0 || relative.length > 2048) throw new SubappPackageError("回滚文件路径无效。")
        if (this.#confirmProjectOperation === undefined) throw new SubappPackageError("Host 未提供项目操作确认器。")
        const confirmed = await this.#confirmProjectOperation({ installation, binding, action: "revert", detail: `项目：${binding.name}\n目录：${binding.rootPath}\n将把文件恢复到最后一次提交（或删除未跟踪的新文件）：\n${relative}`, ...(input.signal === undefined ? {} : { signal: input.signal }) })
        if (!confirmed) throw new SubappPackageError("项目操作未获确认或已取消。")
        input.signal?.throwIfAborted()
        return await new ProjectWorkspace(binding.rootPath).gitRevert(relative, input.signal)
      }
      if (request.operation === "workspace.project.checkpointsList") {
        if (input.source !== "ui") throw new SubappPackageError("检查点列表仅允许本地 UI 查看。")
        if (this.#projectCheckpoints === undefined) throw new SubappPackageError("Host 未启用项目检查点。")
        const binding = await bindingOf(request.payload["bindingId"])
        return { checkpoints: await this.#projectCheckpoints.list(installation.installationId, binding.bindingId) }
      }
      if (request.operation === "workspace.project.rollbackCheckpoint") {
        if (input.source !== "ui") throw new SubappPackageError("回滚检查点只能由本地 UI 发起。")
        if (this.#projectCheckpoints === undefined) throw new SubappPackageError("Host 未启用项目检查点。")
        const binding = await bindingOf(request.payload["bindingId"])
        const checkpointId = request.payload["checkpointId"]
        if (typeof checkpointId !== "string" || checkpointId.length === 0 || checkpointId.length > 128) throw new SubappPackageError("检查点标识无效。")
        const checkpoints = await this.#projectCheckpoints.list(installation.installationId, binding.bindingId)
        const target = checkpoints.find(item => item.checkpointId === checkpointId)
        if (target === undefined) throw new SubappPackageError("检查点不存在或已被清理。")
        if (this.#confirmProjectOperation === undefined) throw new SubappPackageError("Host 未提供项目操作确认器。")
        const confirmed = await this.#confirmProjectOperation({
          installation, binding, action: "rollback",
          detail: `项目：${binding.name}\n目录：${binding.rootPath}\n将恢复 ${target.files.length} 个文件到该次 AI 运行前的状态：\n${target.files.slice(0, 30).join("\n")}${target.files.length > 30 ? "\n…" : ""}\n\n注意：不会回滚已经创建的 Git 提交，只恢复项目工作区文件。`,
          ...(input.signal === undefined ? {} : { signal: input.signal }),
        })
        if (!confirmed) throw new SubappPackageError("项目操作未获确认或已取消。")
        input.signal?.throwIfAborted()
        return await this.#projectCheckpoints.rollback(installation.installationId, binding.bindingId, checkpointId, binding.rootPath)
      }
      if (request.operation === "workspace.project.intelligence") {
        const binding = await bindingOf(request.payload["bindingId"])
        const store = new ProjectIntelligenceStore(binding.rootPath)
        const publicBinding = { bindingId: binding.bindingId, name: binding.name, rootPath: binding.rootPath, createdAt: binding.createdAt }
        if (!(await store.exists(".project-intelligence/manifest.yaml"))) return { binding: publicBinding, initialized: false, docs: [], proposals: [] }
        const manifest = await store.readManifest()
        const docs = await store.listKnowledge()
        const validation = await validateProject(binding.rootPath)
        const proposals = await store.listProposals()
        const scan = await scanProject(binding.rootPath)
        const contextLogs = await readContextLogs(binding.rootPath, 20)
        return {
          binding: publicBinding,
          initialized: true,
          manifest,
          docs,
          validation,
          proposals,
          contextLogs,
          scan: { git: scan.git, modules: scan.modules, dependencies: scan.dependencies, scripts: scan.scripts, topLevel: scan.topLevel },
        }
      }
      if (request.operation === "workspace.project.intelligence.save") {
        if (input.source !== "ui") throw new SubappPackageError("知识编辑只能由本地 UI 发起。")
        const binding = await bindingOf(request.payload["bindingId"])
        const relative = request.payload["path"]
        const content = request.payload["content"]
        if (typeof relative !== "string" || typeof content !== "string") throw new SubappPackageError("知识保存参数无效。")
        const normalized = relative.replaceAll("\\", "/").replace(/^\.\//, "")
        const inside = normalized.startsWith(".project-intelligence/") ? normalized.slice(".project-intelligence/".length) : ""
        const allowedRoots = ["project/", "standards/", "modules/", "decisions/", "experiences/", "workflows/"]
        if (inside === "" || !inside.endsWith(".md") || !allowedRoots.some(root => inside.startsWith(root)) || normalized.includes("..") || Buffer.byteLength(content, "utf8") > 256 * 1024)
          throw new SubappPackageError("只能保存 .project-intelligence 知识目录下的 Markdown 文档（最大 256 KiB）。")
        const parsed = parseKnowledgeDocument(content, normalized)
        const today = new Date().toISOString().slice(0, 10)
        const store = new ProjectIntelligenceStore(binding.rootPath)
        await store.writeKnowledge(normalized, { meta: { ...parsed.meta, updated_at: today }, body: parsed.body, path: normalized })
        return { path: normalized, updated_at: today }
      }
      if (request.operation === "workspace.project.intelligence.proposal") {
        if (input.source !== "ui") throw new SubappPackageError("知识提案操作只能由本地 UI 发起。")
        const binding = await bindingOf(request.payload["bindingId"])
        const action = request.payload["action"]
        if (action === "create") {
          const title = request.payload["title"]
          const changesRaw = request.payload["changes"]
          if (typeof title !== "string" || !Array.isArray(changesRaw) || changesRaw.length === 0 || changesRaw.length > 20) throw new SubappPackageError("提案参数无效。")
          const changes: { readonly path: string; readonly action: "create" | "update" | "delete"; readonly content?: string }[] = changesRaw.map((item, index) => {
            if (typeof item !== "object" || item === null || Array.isArray(item)) throw new SubappPackageError(`changes[${index}] 无效。`)
            const record = item as Record<string, unknown>
            const changeAction = record["action"]
            if (changeAction !== "create" && changeAction !== "update" && changeAction !== "delete") throw new SubappPackageError(`changes[${index}].action 无效。`)
            if (typeof record["path"] !== "string") throw new SubappPackageError(`changes[${index}].path 无效。`)
            const content = record["content"]
            if (content !== undefined && typeof content !== "string") throw new SubappPackageError(`changes[${index}].content 无效。`)
            return { path: record["path"], action: changeAction as "create" | "update" | "delete", ...(typeof content === "string" ? { content } : {}) }
          })
          const proposal = await createProposal(binding.rootPath, { title, ...(typeof request.payload["summary"] === "string" ? { summary: request.payload["summary"] } : {}), changes })
          return { proposal, diff: proposalDiff(proposal) }
        }
        const id = request.payload["id"]
        if (typeof id !== "string" || id.length === 0 || id.length > 128) throw new SubappPackageError("提案 ID 无效。")
        if (action === "show") {
          const proposal = await getProposal(binding.rootPath, id)
          return { proposal, diff: proposalDiff(proposal) }
        }
        if (action === "apply") return { proposal: await applyProposal(binding.rootPath, id) }
        if (action === "reject") return { proposal: await rejectProposal(binding.rootPath, id) }
        if (action === "rollback") return { proposal: await rollbackProposal(binding.rootPath, id) }
        throw new SubappPackageError("未知的知识提案操作。")
      }
      if (request.operation === "workspace.project.commandsGet") {
        const binding = await bindingOf(request.payload["bindingId"])
        return { commands: await workspaces.getCommands(installation.installationId, binding.bindingId) }
      }
      if (request.operation === "workspace.project.commandsSave") {
        if (input.source !== "ui") throw new SubappPackageError("项目命令预设只能由本地 UI 修改。")
        const binding = await bindingOf(request.payload["bindingId"])
        return { commands: await workspaces.saveCommands(installation.installationId, binding.bindingId, request.payload["commands"]) }
      }
      if (request.operation === "workspace.project.runPreset") {
        if (input.source !== "ui") throw new SubappPackageError("项目命令预设只能由本地 UI 执行。")
        const binding = await bindingOf(request.payload["bindingId"])
        const name = request.payload["name"]
        if (typeof name !== "string" || !(projectCommandPresetNames as readonly string[]).includes(name)) throw new SubappPackageError("项目命令预设名称无效。")
        const commands = await workspaces.getCommands(installation.installationId, binding.bindingId)
        const line = commands[name as keyof typeof commands]
        if (line === undefined) throw new SubappPackageError(`项目尚未配置 ${name} 命令预设。`)
        const parsed = parseProjectCommandLine(line)
        if (this.#confirmProjectOperation === undefined) throw new SubappPackageError("Host 未提供项目操作确认器。")
        const confirmed = await this.#confirmProjectOperation({ installation, binding, action: "command", detail: `项目：${binding.name}\n目录：${binding.rootPath}\n预设：${name}\n命令：${line}`, ...(input.signal === undefined ? {} : { signal: input.signal }) })
        if (!confirmed) throw new SubappPackageError("项目操作未获确认或已取消。")
        input.signal?.throwIfAborted()
        const started = Date.now()
        const result = await new ProjectWorkspace(binding.rootPath).runCommand(parsed.program, parsed.args, input.signal)
        return { ...result, command: line, durationMs: Date.now() - started }
      }
      if (request.operation === "workspace.project.gitBranches") {
        const binding = await bindingOf(request.payload["bindingId"])
        return await new ProjectWorkspace(binding.rootPath).gitBranches(input.signal)
      }
      if (request.operation === "workspace.project.gitCreateBranch" || request.operation === "workspace.project.gitSwitchBranch") {
        if (input.source !== "ui") throw new SubappPackageError("Git 分支操作只能由本地 UI 发起。")
        const binding = await bindingOf(request.payload["bindingId"])
        const name = request.payload["name"]
        if (typeof name !== "string" || name.trim().length === 0 || name.length > 200) throw new SubappPackageError("Git 分支名称无效。")
        if (this.#confirmProjectOperation === undefined) throw new SubappPackageError("Host 未提供项目操作确认器。")
        const creating = request.operation === "workspace.project.gitCreateBranch"
        const confirmed = await this.#confirmProjectOperation({ installation, binding, action: "branch", detail: `项目：${binding.name}\n目录：${binding.rootPath}\n${creating ? "创建并切换到新分支" : "切换到分支"}：${name.trim()}`, ...(input.signal === undefined ? {} : { signal: input.signal }) })
        if (!confirmed) throw new SubappPackageError("项目操作未获确认或已取消。")
        input.signal?.throwIfAborted()
        const workspace = new ProjectWorkspace(binding.rootPath)
        return creating ? await workspace.gitCreateBranch(name.trim(), input.signal) : await workspace.gitSwitchBranch(name.trim(), input.signal)
      }
      if (request.operation === "workspace.project.gitCommit") {
        if (input.source !== "ui") throw new SubappPackageError("Git 提交只能由本地 UI 发起。")
        const binding = await bindingOf(request.payload["bindingId"])
        const message = request.payload["message"]
        if (typeof message !== "string" || message.trim().length === 0 || message.length > 1000) throw new SubappPackageError("提交说明须为 1–1000 个字符。")
        const pathsValue = request.payload["paths"]
        if (pathsValue !== undefined && (!Array.isArray(pathsValue) || pathsValue.length === 0 || pathsValue.length > 100 || pathsValue.some(item => typeof item !== "string"))) throw new SubappPackageError("提交文件列表无效。")
        if (this.#confirmProjectOperation === undefined) throw new SubappPackageError("Host 未提供项目操作确认器。")
        const confirmed = await this.#confirmProjectOperation({ installation, binding, action: "commit", detail: `项目：${binding.name}\n目录：${binding.rootPath}\n提交说明：${message.trim()}\n提交范围：${Array.isArray(pathsValue) ? pathsValue.join("\n") : "当前 Git 状态中的全部变更文件（自动排除敏感环境文件）"}`, ...(input.signal === undefined ? {} : { signal: input.signal }) })
        if (!confirmed) throw new SubappPackageError("项目操作未获确认或已取消。")
        input.signal?.throwIfAborted()
        return await new ProjectWorkspace(binding.rootPath).gitCommit(message, pathsValue as readonly string[] | undefined, input.signal)
      }
      throw new SubappPackageError("未知的项目工作区操作。")
    }
    if (request.operation === "workspace.read" || request.operation === "workspace.list") {
      const scope = installation.grant.scopedCapabilities.find(capability => capability.name === "workspace.read")
      if (!installation.grant.capabilities.includes("workspace.read") || scope === undefined || !(scope.scopes.includes("*") || scope.scopes.includes(`workspace:${this.#workspace.id}`)))
        throw new SubappPackageError("用户未授予当前工作区的 workspace.read capability。")
      const requestedPath = request.payload["path"]
      if (typeof requestedPath !== "string") throw new SubappPackageError("workspace path 必须是相对字符串。")
      const target = await this.#workspacePath(requestedPath, scope.scopes)
      if (request.operation === "workspace.read") return await readWorkspaceFile(target, input.signal)
      return await listWorkspaceDirectory(target, input.signal)
    }
    if (request.operation === "workspace.writeText" || request.operation === "workspace.delete") {
      const scope = installation.grant.scopedCapabilities.find(capability => capability.name === "workspace.files")
      if (!installation.grant.capabilities.includes("workspace.files") || scope === undefined || !(scope.scopes.includes("*") || scope.scopes.includes(`workspace:${this.#workspace.id}`)))
        throw new SubappPackageError("用户未授予当前工作区的 workspace.files capability。")
      const roots = scope.scopes.includes("*") ? ["*"] : scope.scopes.filter(value => !value.startsWith("workspace:"))
      if (roots.length === 0) throw new SubappPackageError("workspace.files 必须声明至少一个相对目录 scope。")
      const requestedPath = request.payload["path"]
      if (typeof requestedPath !== "string") throw new SubappPackageError("workspace path 必须是相对字符串。")
      if (request.operation === "workspace.writeText") {
        const content = request.payload["content"]
        if (typeof content !== "string") throw new SubappPackageError("workspace 文件内容必须是字符串。")
        const target = await this.#workspaceWriteTarget(requestedPath, roots)
        input.signal?.throwIfAborted()
        await writeWorkspaceFile(target, content)
        return undefined
      }
      const target = await this.#workspaceExistingFile(requestedPath, roots)
      input.signal?.throwIfAborted()
      await rm(target, { force: false })
      return undefined
    }
    if (request.operation === "system.notify") {
      if (!installation.grant.capabilities.includes("system.notify")) throw new SubappPackageError("用户未授予 system.notify capability。")
      const title = request.payload["title"]
      const body = request.payload["body"]
      if (typeof title !== "string" || typeof body !== "string" || title.length > 120 || body.length > 500)
        throw new SubappPackageError("通知标题或正文无效或超过长度限制。")
      const electron = await import("electron")
      const Notification = electron.Notification
      if (Notification === undefined || !Notification.isSupported()) throw new SubappPackageError("当前平台不支持系统通知。")
      new Notification({ title, body }).show()
      return undefined
    }
    // 打开 Storage Broker 会创建数据目录和数据库，必须先拒绝未授权或未知操作。
    const storageCapability = request.operation === "storage.kv.get" || request.operation === "storage.kv.set" || request.operation === "storage.kv.delete" ? "storage.kv"
      : request.operation === "storage.blobs.put" || request.operation === "storage.blobs.get" || request.operation === "storage.blobs.delete" ? "storage.blobs"
        : request.operation === "storage.transaction" || request.operation === "storage.transactionAndEmit" || request.operation === "storage.transaction.callback.version" || request.operation === "storage.transaction.callback.commit" || request.operation === "storage.transaction.callback.commitAndEmit" || request.operation === "storage.transaction.callback.query" || request.operation === "storage.records.get" || request.operation === "storage.records.put" || request.operation === "storage.records.list" || request.operation === "storage.records.query" || request.operation === "storage.records.batch" || request.operation === "storage.records.conditionalBatch" || request.operation === "storage.records.transaction" || request.operation === "storage.records.transactionAndEmit" ? "storage.records"
          : undefined
    if (storageCapability === undefined) throw new SubappPackageError("该 Subapp SDK capability 尚未启用。")
    if (!installation.grant.capabilities.includes(storageCapability)) throw new SubappPackageError(`用户未授予 ${storageCapability} capability。`)
    if (request.operation === "storage.transaction" || request.operation === "storage.transactionAndEmit" || request.operation === "storage.transaction.callback.version" || request.operation === "storage.transaction.callback.commit" || request.operation === "storage.transaction.callback.commitAndEmit" || request.operation === "storage.transaction.callback.query") {
      if (input.source !== "service") throw new SubappPackageError("混合存储事务仅允许 Service 调用。")
      if (!installation.grant.capabilities.includes("storage.kv")) throw new SubappPackageError("用户未授予 storage.kv capability。")
    }
    if (input.source === "ui" && input.uiStorageWritesAllowed !== true && ["storage.kv.set", "storage.kv.delete", "storage.records.put", "storage.records.batch", "storage.records.conditionalBatch", "storage.records.transaction", "storage.records.transactionAndEmit", "storage.blobs.put", "storage.blobs.delete"].includes(request.operation))
      throw new SubappPackageError("当前应用只允许 Service 写入存储。")
    if (request.operation === "storage.records.transactionAndEmit" || request.operation === "storage.transactionAndEmit" || request.operation === "storage.transaction.callback.commitAndEmit") {
      if (input.source !== "service" || !installation.grant.capabilities.includes("jobs.manage")) throw new SubappPackageError("事务事件仅允许获 jobs.manage 授权的 Service 发布。")
      if (this.#jobs?.canDeliver === undefined || !await this.#jobs.canDeliver(installation.installationId)) throw new SubappPackageError("仅 ready 且获授权的 Subapp 可以发布事务事件。")
      const value = request.payload["event"]
      if (typeof value !== "object" || value === null || Array.isArray(value)) throw new SubappPackageError("事务事件参数无效。")
      const event = value as Record<string, unknown>
      if (Object.keys(event).some(key => !["name", "eventId", "data"].includes(key)) || typeof event["name"] !== "string" || typeof event["eventId"] !== "string" || event["eventId"].length === 0 || Buffer.byteLength(event["eventId"], "utf8") > 128 || typeof event["data"] !== "object" || event["data"] === null || Array.isArray(event["data"]) || !this.#matchesEvent(installation.installationId, event)) throw new SubappPackageError("事务事件未声明或输入不符合 schema。")
      if (!isServiceJson({ event })) throw new SubappPackageError("事务事件输入超过任务大小限制。")
      const storage = await this.storageFor(installation.installationId)
      input.signal?.throwIfAborted()
      const result = request.operation === "storage.transaction.callback.commitAndEmit"
        ? await storage.transactionStorageAtRevisionAndEmit({ installationId: installation.installationId }, request.payload["revision"], request.payload["actions"], event as unknown as SubappTransactionalEvent)
        : request.operation === "storage.transactionAndEmit"
        ? await storage.transactionStorageAndEmit({ installationId: installation.installationId }, request.payload["conditions"], request.payload["actions"], event as unknown as SubappTransactionalEvent)
        : await storage.transactionRecordsAndEmit({ installationId: installation.installationId }, request.payload["conditions"], request.payload["actions"], event as unknown as SubappTransactionalEvent)
      if (result.ok) this.kickOutbox(installation.installationId)
      return result
    }
    const storage = await this.storageFor(installation.installationId)
    input.signal?.throwIfAborted()
    if (request.operation === "storage.kv.get" || request.operation === "storage.kv.set" || request.operation === "storage.kv.delete") {
      const key = request.payload["key"]
      if (typeof key !== "string") throw new SubappPackageError("storage key 必须是字符串。")
      if (request.operation === "storage.kv.get") return await storage.getKv({ installationId: installation.installationId }, "installation", key)
      if (request.operation === "storage.kv.delete") return await storage.deleteKv({ installationId: installation.installationId }, "installation", key)
      const value = request.payload["value"]
      if (!isJsonValue(value)) throw new SubappPackageError("storage value 必须是 JSON 值。")
      await storage.setKv({ installationId: installation.installationId }, "installation", key, value)
      return undefined
    }
    if (request.operation === "storage.blobs.put" || request.operation === "storage.blobs.get" || request.operation === "storage.blobs.delete") {
      if (request.operation === "storage.blobs.put") {
        const bytes = request.payload["bytes"]
        if (!(bytes instanceof Uint8Array)) throw new SubappPackageError("blob bytes 必须是 Uint8Array。")
        await this.#charge?.({ installationId: installation.installationId, jobId: input.jobId, occurrenceId: input.occurrenceId, resource: "blobBytes", amount: bytes.byteLength })
        return await storage.putBlob({ installationId: installation.installationId }, "installation", bytes)
      }
      const id = request.payload["id"]
      if (typeof id !== "string") throw new SubappPackageError("blob id 必须是字符串。")
      if (request.operation === "storage.blobs.get") return await storage.getBlob({ installationId: installation.installationId }, "installation", id)
      return await storage.deleteBlob({ installationId: installation.installationId }, "installation", id)
    }
    if (request.operation === "storage.records.batch") {
      await storage.batchRecords({ installationId: installation.installationId }, "installation", request.payload["operations"])
      return undefined
    }
    if (request.operation === "storage.records.conditionalBatch")
      return await storage.conditionalBatchRecords({ installationId: installation.installationId }, "installation", request.payload["conditions"], request.payload["operations"])
    if (request.operation === "storage.records.transaction")
      return await storage.transactionRecords({ installationId: installation.installationId }, "installation", request.payload["conditions"], request.payload["actions"])
    if (request.operation === "storage.transaction")
      return await storage.transactionStorage({ installationId: installation.installationId }, request.payload["conditions"], request.payload["actions"])
    if (request.operation === "storage.transaction.callback.version")
      return await storage.storageRevision({ installationId: installation.installationId })
    if (request.operation === "storage.transaction.callback.commit")
      return await storage.transactionStorageAtRevision({ installationId: installation.installationId }, request.payload["revision"], request.payload["actions"])
    if (request.operation === "storage.transaction.callback.query")
      return await storage.queryStorageAtRevision({ installationId: installation.installationId }, request.payload["revision"], request.payload["actions"], request.payload["collection"], request.payload["options"])
    if (request.operation === "storage.records.get" || request.operation === "storage.records.put" || request.operation === "storage.records.list" || request.operation === "storage.records.query") {
      const collection = request.payload["collection"]
      if (typeof collection !== "string") throw new SubappPackageError("storage collection 必须是字符串。")
      if (request.operation === "storage.records.list") return await storage.listRecords({ installationId: installation.installationId }, "installation", collection)
      if (request.operation === "storage.records.query") return await storage.queryRecords({ installationId: installation.installationId }, "installation", collection, request.payload["options"])
      const key = request.payload["key"]
      if (request.operation === "storage.records.get") {
        if (typeof key !== "string") throw new SubappPackageError("record key 无效。")
        return await storage.getRecord({ installationId: installation.installationId }, "installation", collection, key)
      }
      const value = request.payload["value"]
      if (typeof key !== "string" || !isJsonValue(value)) throw new SubappPackageError("record key 与 value 无效。")
      await storage.putRecord({ installationId: installation.installationId }, "installation", collection, key, value)
      return undefined
    }
    throw new SubappPackageError("该 Subapp SDK capability 尚未启用。")
  }

  async close(): Promise<void> {
    this.#closing = true
    if (this.#outboxTimer !== undefined) clearInterval(this.#outboxTimer)
    await Promise.allSettled([...this.#outboxRunning.values()])
    await Promise.all([...this.#storage.values()].map(async opening => await (await opening).close().catch(error => console.error("[subapp] 关闭存储失败", error))))
    this.#storage.clear()
    await this.#storageProvider.close().catch(error => console.error("[subapp] 关闭存储进程失败", error))
  }

  async configureRecordModels(installationId: string, models: readonly SubappRecordModel[]): Promise<void> {
    const existing = this.#storage.get(installationId)
    if (models.length === 0 && existing === undefined) return
    const storage = existing === undefined ? await this.storageFor(installationId) : await existing
    await storage.configureModels(models)
  }

  configureJobEvents(installationId: string, events: readonly SubappJobEvent[]): void {
    this.#jobEvents.set(installationId, events)
    if (this.#outboxTimer === undefined && this.#jobs?.canDeliver !== undefined) {
      this.#outboxTimer = setInterval(() => { for (const id of this.#jobEvents.keys()) this.kickOutbox(id) }, 10_000)
      this.#outboxTimer.unref()
    }
  }

  #matchesEvent(installationId: string, event: Record<string, unknown>): boolean {
    const declaration = this.#jobEvents.get(installationId)?.find(item => item.name === event["name"])
    return declaration !== undefined && isServiceJson(event["data"]) && matchesServiceSchema(event["data"], declaration.inputSchema)
  }

  canRunTransactionalEvent(installationId: string, job: SubappJob): boolean {
    const event = job.input["event"]
    return typeof event === "object" && event !== null && !Array.isArray(event) && this.#matchesEvent(installationId, event as Record<string, unknown>)
  }

  async canDeleteJob(job: SubappJob): Promise<boolean> {
    if (job.idempotencyNamespace !== "outbox") return true
    return !(await (await this.storageFor(job.installationId)).hasPendingEvent(job.jobId))
  }

  kickOutbox(installationId: string): void {
    if (this.#closing || this.#outboxRunning.has(installationId) || this.#jobs?.canDeliver === undefined || !this.#jobEvents.has(installationId)) return
    const jobs = this.#jobs
    const operation = (async () => {
      if (!await jobs.canDeliver!(installationId) || this.#closing || !this.#jobEvents.has(installationId)) return
      const storage = await this.storageFor(installationId)
      for (const { jobId, ...event } of await storage.pendingEvents()) {
        if (this.#closing || !this.#jobEvents.has(installationId) || !await jobs.canDeliver!(installationId)) break
        if (!this.#matchesEvent(installationId, event)) continue
        try {
          await jobs.scheduler.enqueue({ installationId, trigger: "event", origin: "subapp", input: { event }, idempotencyKey: jobId, idempotencyNamespace: "outbox", jobId, onAccepted: () => { void storage.markEventDelivered(jobId).catch(error => console.error("[subapp] 事务事件确认失败", error)) } })
        } catch (error) {
          // 队列或任务历史已满时，逐条重试只会重复扫描相同的调度器文件。
          console.error("[subapp] 事务事件投递等待重试", error)
          break
        }
      }
    })().catch(error => console.error("[subapp] 事务事件读取失败", error))
    this.#outboxRunning.set(installationId, operation)
    void operation.finally(() => { if (this.#outboxRunning.get(installationId) === operation) this.#outboxRunning.delete(installationId) })
  }

  /** 等待当前待投递批次，返回仍未投递的事件数量；调用者须另行等待任务执行。 */
  async flushPendingEvents(installationId: string): Promise<number> {
    if (this.#closing) throw new SubappPackageError("SDK 正在关闭。")
    this.kickOutbox(installationId)
    await this.#outboxRunning.get(installationId)
    if (this.#closing) throw new SubappPackageError("SDK 正在关闭。")
    const storage = await this.storageFor(installationId)
    if (this.#closing) throw new SubappPackageError("SDK 正在关闭。")
    return (await storage.pendingEvents()).length
  }

  async closeInstallation(installationId: string): Promise<void> {
    this.#jobEvents.delete(installationId)
    await this.#outboxRunning.get(installationId)
    const opening = this.#storage.get(installationId)
    if (opening === undefined) return
    this.#storage.delete(installationId)
    await (await opening).close().catch(error => console.error("[subapp] 关闭存储失败", error))
  }

  async #audit(input: { installation: SubappInstallation; source: "ui" | "service"; request: SubappSdkRequest }, outcome: "allowed" | "denied" | "failed", code?: string): Promise<void> {
    try {
      await mkdir(path.dirname(this.#auditFile), { recursive: true })
      // 只记录 operation 与 payload 的键名，避免把文件内容、Blob、URL query 或密钥写入审计日志。
      const event = { at: Date.now(), installationId: input.installation.installationId, source: input.source, operation: input.request.operation, payloadKeys: Object.keys(input.request.payload).sort(), outcome, ...(code === undefined ? {} : { code }) }
      await appendFile(this.#auditFile, `${JSON.stringify(event)}\n`, "utf8")
    } catch (error) {
      // 操作可能已经产生副作用；审计失败不能覆盖其结果或原始错误。
      console.error("[subapp] SDK 审计记录写入失败", error)
    }
  }

  async #workspacePath(requestedPath: string, scopes: readonly string[]): Promise<string> {
    if (path.isAbsolute(requestedPath)) throw new SubappPackageError("workspace path 必须是相对路径。")
    const target = path.resolve(this.#workspace.root, requestedPath)
    if (!target.startsWith(`${this.#workspace.root}${path.sep}`) && target !== this.#workspace.root)
      throw new SubappPackageError("workspace path 越过授权根目录。")
    const roots = scopes.includes("*") ? [] : scopes.filter(scope => !scope.startsWith("workspace:"))
    if (roots.length > 0 && !roots.some(root => target === path.resolve(this.#workspace.root, root) || target.startsWith(`${path.resolve(this.#workspace.root, root)}${path.sep}`)))
      throw new SubappPackageError("workspace path 不在获授目录 scope 内。")
    // realpath also checks symlinks in intermediate directories, including scoped roots.
    const workspaceRoot = await realpath(this.#workspace.root)
    const actualTarget = await realpath(target)
    const contains = (root: string, candidate: string): boolean => candidate === root || candidate.startsWith(`${root}${path.sep}`)
    if (!contains(workspaceRoot, actualTarget)) throw new SubappPackageError("工作区路径通过符号链接越过授权根目录。")
    if (roots.length > 0) {
      const actualRoots = await Promise.all(roots.map(async root => await realpath(path.resolve(this.#workspace.root, root)).catch(() => undefined)))
      if (!actualRoots.some(root => root !== undefined && contains(workspaceRoot, root) && contains(root, actualTarget)))
        throw new SubappPackageError("工作区路径通过符号链接越过授权目录 scope。")
    }
    return actualTarget
  }

  async #workspaceWriteTarget(requestedPath: string, roots: readonly string[]): Promise<string> {
    return await resolveScopedWorkspaceFile(this.#workspace.root, requestedPath, roots, true)
  }

  async #workspaceExistingFile(requestedPath: string, roots: readonly string[]): Promise<string> {
    const target = await resolveScopedWorkspaceFile(this.#workspace.root, requestedPath, roots, false)
    const info = await lstat(target)
    if (!info.isFile() || info.isSymbolicLink()) throw new SubappPackageError("workspace 文件操作只支持普通文件。")
    return target
  }

  async storageFor(installationId: string): Promise<AsyncStorageBroker> {
    const existing = this.#storage.get(installationId)
    if (existing !== undefined) return await existing
    // 开始打开时即缓存 Promise，避免并发请求各自建立连接和独立配额账本。
    const opening = this.#storageProvider.open(installationId)
    this.#storage.set(installationId, opening)
    try { return await opening }
    catch (error) {
      if (this.#storage.get(installationId) === opening) this.#storage.delete(installationId)
      throw error
    }
  }
}

// eslint-disable-next-line no-control-regex -- Reject control and bidi characters in workspace-relative paths.
const unsafeWorkspaceChars = /[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/
const workspaceContains = (root: string, candidate: string): boolean => candidate === root || candidate.startsWith(`${root}${path.sep}`)

const parseWorkspaceRelative = (value: unknown, message: string): string[] => {
  if (typeof value !== "string" || value.length === 0 || value.length > 1_024 || path.isAbsolute(value) || value.includes("\\") || unsafeWorkspaceChars.test(value))
    throw new SubappPackageError(message)
  const parts = value.split("/")
  if (parts.some(part => part === "" || part === "." || part === "..")) throw new SubappPackageError(message)
  return parts
}

/** 只允许在 manifest 声明的相对根目录内操作；创建目录时逐级检查符号链接。 */
const resolveScopedWorkspaceFile = async (workspaceRoot: string, requestedPath: string, roots: readonly string[], create: boolean): Promise<string> => {
  const pathParts = parseWorkspaceRelative(requestedPath, "workspace path 必须是获授权目录内的相对路径。")
  if (pathParts.length < 2 && !roots.includes("*")) throw new SubappPackageError("workspace path 必须包含目录与文件名。")
  const root = await realpath(workspaceRoot)
  const lexicalTarget = path.resolve(workspaceRoot, ...pathParts)
  let matched: { rootParts: string[]; rootLexical: string } | undefined
  if (roots.includes("*")) matched = { rootParts: [], rootLexical: root }
  for (const scope of roots) {
    if (scope === "*") continue
    const rootParts = parseWorkspaceRelative(scope, "workspace.files scope 必须是安全的相对目录。")
    const rootLexical = path.resolve(workspaceRoot, ...rootParts)
    if (workspaceContains(rootLexical, lexicalTarget) && lexicalTarget !== rootLexical) {
      matched = { rootParts, rootLexical }
      break
    }
  }
  if (matched === undefined) throw new SubappPackageError("workspace path 不在获授权目录 scope 内。")
  const rootParts = matched.rootParts
  const relativeParts = path.relative(matched.rootLexical, lexicalTarget).split(path.sep)
  const fileName = relativeParts[relativeParts.length - 1]!
  const directoryParts = relativeParts.slice(0, -1)
  let current = root
  for (const part of [...rootParts, ...directoryParts]) {
    const next = path.join(current, part)
    let info: Awaited<ReturnType<typeof lstat>> | undefined
    try { info = await lstat(next) } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error
    }
    if (info === undefined) {
      if (!create) throw new SubappPackageError("目标目录不存在。")
      await mkdir(next)
      info = await lstat(next)
    }
    if (info.isSymbolicLink() || !info.isDirectory()) throw new SubappPackageError("workspace 路径包含非目录或符号链接。")
    const actual = await realpath(next)
    if (!workspaceContains(root, actual)) throw new SubappPackageError("workspace 路径越过工作区。")
    current = actual
  }
  return path.join(current, fileName)
}

const writeWorkspaceFile = async (target: string, content: string): Promise<void> => {
  const parent = path.dirname(target)
  const existing = await lstat(target).catch(error => {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined
    throw error
  })
  if (existing !== undefined && (existing.isSymbolicLink() || !existing.isFile())) throw new SubappPackageError("workspace 写入目标必须是普通文件。")
  const temporary = path.join(parent, `.pi-subapp-${randomUUID()}.tmp`)
  try {
    await writeFile(temporary, content, { encoding: "utf8", mode: 0o600, flag: "wx" })
    await rename(temporary, target)
  } catch (error) {
    await rm(temporary, { force: true }).catch(() => undefined)
    throw error
  }
}

const readWorkspaceFile = async (target: string, signal?: AbortSignal): Promise<string> => {
  signal?.throwIfAborted()
  const before = await lstat(target)
  if (!before.isFile()) throw new SubappPackageError("工作区读取只支持普通文件。")
  const file = await open(target, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  try {
    const opened = await file.stat()
    if (!opened.isFile() || opened.dev !== before.dev || opened.ino !== before.ino) throw new SubappPackageError("工作区文件在读取时发生变化。")
    const chunks: Buffer[] = []
    let offset = 0
    for (;;) {
      signal?.throwIfAborted()
      const chunk = Buffer.allocUnsafe(RESOURCE_LIMITS.transport.fileChunkBytes)
      const { bytesRead } = await file.read(chunk, 0, chunk.length, offset)
      if (bytesRead === 0) break
      chunks.push(chunk.subarray(0, bytesRead))
      offset += bytesRead
    }
    signal?.throwIfAborted()
    const after = await file.stat()
    if (after.size !== opened.size || after.mtimeMs !== opened.mtimeMs || after.ctimeMs !== opened.ctimeMs || offset !== opened.size)
      throw new SubappPackageError("工作区文件在读取时发生变化。")
    return Buffer.concat(chunks, offset).toString("utf8")
  } finally { await file.close() }
}

const listWorkspaceDirectory = async (target: string, signal?: AbortSignal): Promise<string[]> => {
  signal?.throwIfAborted()
  const directory = await opendir(target)
  const entries: string[] = []
  for await (const entry of directory) {
    signal?.throwIfAborted()
    entries.push(entry.name)
  }
  signal?.throwIfAborted()
  return entries
}

const jobStatus = (job: SubappJob): SubappJobStatus => ({
  jobId: job.jobId, state: job.state, createdAt: job.createdAt, updatedAt: job.updatedAt, attempt: job.attempt,
  ...(job.scheduledAt === undefined ? {} : { scheduledAt: job.scheduledAt }),
  ...(job.recurrence === undefined ? {} : { repeatEveryMs: job.recurrence.everyMs }),
  ...(job.lastSucceededAt === undefined ? {} : { lastSucceededAt: job.lastSucceededAt }),
  ...(job.progress === undefined ? {} : { progress: job.progress }),
  ...(job.error === undefined ? {} : { error: { code: job.error.code } }),
})

const readNetworkBody = async (response: Response, charge: (amount: number) => void | Promise<void>): Promise<Uint8Array> => {
  if (response.body === null) return new Uint8Array()
  const reader = response.body.getReader()
  const chunks: Uint8Array[] = []
  let size = 0
  let done = false
  try {
    while (true) {
      const part = await reader.read()
      if (part.done) { done = true; break }
      size += part.value.byteLength
      if (size > RESOURCE_LIMITS.subapp.networkResponseBytes) throw new SubappPackageError("网络响应超过 1 MiB 限制。")
      await charge(part.value.byteLength)
      chunks.push(part.value)
    }
    return Buffer.concat(chunks, size)
  } finally {
    if (!done) await reader.cancel().catch(() => {})
    reader.releaseLock()
  }
}

const isAiProfile = (value: string): value is SubappAiProfile => ["analysis", "coding-readonly", "coding-workspace", "coding-git", "coding-networked", "automation"].includes(value)

const isJsonValue = (value: unknown): value is JsonValue => {
  if (value === null || typeof value === "string" || typeof value === "number" || typeof value === "boolean") return true
  if (Array.isArray(value)) return value.every(isJsonValue)
  return typeof value === "object" && Object.values(value).every(isJsonValue)
}

const legacyWeeklyDraftFields = ["work", "results", "next", "risks"] as const
const weeklyDraftSections = ["completed", "plan", "userThinking", "experience", "reflection", "notes"] as const
const maxWeeklyDraftBytes = RESOURCE_LIMITS.subapp.weeklyDraftBytes

function readWeeklyDraftContent<Key extends string>(value: unknown, keys: readonly Key[]): Record<Key, string> {
  if (typeof value !== "object" || value === null || Array.isArray(value))
    throw new SubappPackageError("周报草稿参数无效。")
  const input = value as Record<string, unknown>
  return Object.fromEntries(keys.map(key => {
    const content = input[key]
    if (typeof content !== "string" || content.length > maxWeeklyDraftBytes || content.includes("\0"))
      throw new SubappPackageError("周报草稿格式无效或内容过长。")
    return [key, content.trim()]
  })) as Record<Key, string>
}

function checkWeeklyDraftSize(content: readonly string[], hasAttachments = false): void {
  const bytes = content.reduce((total, section) => total + Buffer.byteLength(section, "utf8"), 0)
  if (bytes === 0 && !hasAttachments) throw new SubappPackageError("请填写周报内容或添加附件。")
  if (bytes > maxWeeklyDraftBytes) throw new SubappPackageError("周报正文总大小须不超过 48 KiB。")
}

function readWeeklyDraftAttachments(value: unknown): SubappWeeklyDraftAttachment[] {
  if (!Array.isArray(value) || value.length > RESOURCE_LIMITS.subapp.weeklyMaxAttachments) throw new SubappPackageError("周报最多可添加 10 个附件。")
  return value.map(item => {
    if (typeof item !== "object" || item === null || Array.isArray(item)) throw new SubappPackageError("周报附件格式无效。")
    const { name, url } = item as Record<string, unknown>
    if (typeof name !== "string" || name.trim() === "" || name.length > RESOURCE_LIMITS.subapp.weeklyAttachmentNameChars || [...name].some(character => character.charCodeAt(0) < 32))
      throw new SubappPackageError("周报附件名称无效。")
    if (typeof url !== "string" || url.length > RESOURCE_LIMITS.subapp.weeklyAttachmentUrlChars) throw new SubappPackageError("周报附件链接无效。")
    const address = URL.parse(url)
    if (address === null || !["http:", "https:"].includes(address.protocol) || address.username || address.password || address.href.length > RESOURCE_LIMITS.subapp.weeklyAttachmentUrlChars)
      throw new SubappPackageError("周报附件须使用有效的 HTTP 或 HTTPS 链接。")
    return { name: name.trim(), url: address.href }
  })
}

function parseWeeklyDraft(value: unknown): SubappWeeklyDraft {
  if (typeof value !== "object" || value === null || Array.isArray(value))
    throw new SubappPackageError("周报草稿参数无效。")
  const input = value as Record<string, unknown>
  if (typeof input["weekStart"] !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(input["weekStart"]))
    throw new SubappPackageError("周报周期无效。")
  const weekStart = input["weekStart"]
  if (Object.hasOwn(input, "sections")) {
    const sections = readWeeklyDraftContent(input["sections"], weeklyDraftSections)
    const attachments = readWeeklyDraftAttachments(input["attachments"])
    checkWeeklyDraftSize(Object.values(sections), attachments.length > 0)
    return { weekStart, sections, attachments }
  }
  const content = readWeeklyDraftContent(input, legacyWeeklyDraftFields)
  checkWeeklyDraftSize(Object.values(content))
  return { weekStart, ...content }
}
