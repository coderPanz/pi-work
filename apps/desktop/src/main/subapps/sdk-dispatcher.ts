import type { JsonValue } from "@earendil-works/chord"
import { isImageMimeType } from "@pi/shared-types"
import type { SubappCapabilityName, SubappInstallation, SubappJob, SubappJobEvent, SubappJobStatus, SubappRecordModel, SubappSdkOperation, SubappSdkRequest, SubappWeeklyDraft, SubappWeeklyDraftAttachment, SubappWeeklyDraftResult, SubappTransactionalEvent, ViewSnapshot } from "@pi/shared-types"
import type { SubappJobResource } from "./job-resource-governor.ts"

import { constants } from "node:fs"
import { createHash } from "node:crypto"
import { appendFile, lstat, mkdir, open, opendir, realpath } from "node:fs/promises"
import path from "node:path"

import { StorageBroker, StorageDeniedError, StorageQuotaError } from "./storage-broker.ts"
import type { SubappEventBus } from "./event-bus.ts"
import { appCallerTarget } from "./installation-store.ts"
import type { SubappAiProfile } from "./ai-session-manager.ts"
import type { SubappSdkDispatcher } from "./electron-runtime-adapter.ts"
import type { SubappJobScheduler } from "./job-scheduler.ts"
import { SubappResourceQuotaError } from "./job-resource-governor.ts"
import { SubappPackageError } from "./package-store.ts"
import { isServiceJson, matchesServiceSchema, validateJsonSchema } from "./service-schema.ts"
import type { SubappKnowledgeGateway } from "./knowledge-gateway.ts"

const maxWorkspaceFileBytes = 1_048_576
const maxWorkspaceEntries = 5_000
const maxNetworkRequestsPerInstallation = 8
const maxRequestsPerInstallation = 64
const knowledgeOperations: ReadonlySet<SubappSdkOperation> = new Set([
  "knowledge.list", "knowledge.cards", "knowledge.search", "knowledge.read", "knowledge.saveDocument", "knowledge.deleteDocument",
  "knowledge.folders", "knowledge.createFolder", "knowledge.saveImage", "knowledge.readImage",
  "knowledge.organizer.list", "knowledge.organizer.enable", "knowledge.organizer.onDemand", "knowledge.organizer.configure",
  "knowledge.organizer.enqueue", "knowledge.organizer.apply", "knowledge.organizer.dismiss",
])

const knowledgePayload = (value: unknown, allowed: readonly string[]): Record<string, unknown> => {
  if (typeof value !== "object" || value === null || Array.isArray(value) || Object.keys(value).some(key => !allowed.includes(key)))
    throw new SubappPackageError("知识库请求参数无效。")
  return value as Record<string, unknown>
}

const knowledgeText = (value: unknown, message: string): string => {
  if (typeof value !== "string") throw new SubappPackageError(message)
  return value
}

const knowledgeId = (value: unknown): string => {
  const id = knowledgeText(value, "知识库 ID 无效。")
  if (!/^[a-f0-9]{32}$/.test(id)) throw new SubappPackageError("知识库 ID 无效。")
  return id
}

const knowledgeOffset = (value: unknown): number => {
  if (value === undefined) return 0
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0 || value > 10_000_000) throw new SubappPackageError("知识库分页位置无效。")
  return value
}

const dispatchSubappKnowledge = async (gateway: SubappKnowledgeGateway | undefined, input: {
  installation: SubappInstallation
  request: SubappSdkRequest
  signal?: AbortSignal
}): Promise<unknown> => {
  const { installation, request } = input
  const operation = request.operation
  const write = operation === "knowledge.saveDocument" || operation === "knowledge.deleteDocument" || operation === "knowledge.createFolder" || operation === "knowledge.saveImage"
  const organizing = operation.startsWith("knowledge.organizer.")
  const capabilities: SubappCapabilityName[] = organizing
    ? operation === "knowledge.organizer.enable" || operation === "knowledge.organizer.onDemand" || operation === "knowledge.organizer.configure"
      ? ["knowledge.organize"]
      : operation === "knowledge.organizer.apply" ? ["knowledge.organize", "knowledge.query", "knowledge.write"] : ["knowledge.organize", "knowledge.query"]
    : write ? ["knowledge.write"] : ["knowledge.query"]
  if (capabilities.some(capability => !installation.grant.capabilities.includes(capability)))
    throw new SubappPackageError(`用户未授予 ${capabilities.find(capability => !installation.grant.capabilities.includes(capability))} capability。`)
  if (gateway === undefined) throw new SubappPackageError("当前运行模式不支持知识库。")
  input.signal?.throwIfAborted()
  const payload = request.payload
  let result: unknown
  switch (operation) {
    case "knowledge.list": {
      const args = knowledgePayload(payload, ["offset"])
      result = await gateway.list(knowledgeOffset(args["offset"]), input.signal)
      break
    }
    case "knowledge.cards": {
      const args = knowledgePayload(payload, ["offset"])
      result = await gateway.cards(knowledgeOffset(args["offset"]))
      break
    }
    case "knowledge.search": {
      const args = knowledgePayload(payload, ["query"])
      const query = knowledgeText(args["query"], "知识库查询无效。")
      if (!query.trim() || query.length > 200) throw new SubappPackageError("请输入不超过 200 字的查询。")
      result = await gateway.search(query, input.signal)
      break
    }
    case "knowledge.read": {
      const args = knowledgePayload(payload, ["kind", "id", "hash"])
      const kind = args["kind"]
      if (kind !== "source" && kind !== "wiki" && kind !== "document") throw new SubappPackageError("无效的知识类型。")
      const hash = args["hash"]
      if (hash !== undefined && (typeof hash !== "string" || !/^[a-f0-9]{64}$/.test(hash))) throw new SubappPackageError("资料版本无效。")
      result = await gateway.read({ kind, id: knowledgeId(args["id"]), ...(typeof hash === "string" ? { hash } : {}) })
      break
    }
    case "knowledge.saveDocument": {
      const args = knowledgePayload(payload, ["id", "revision", "title", "content", "folderId"])
      const id = args["id"] === undefined ? undefined : knowledgeId(args["id"])
      const revision = args["revision"] === undefined ? undefined : knowledgeId(args["revision"])
      const folderId = args["folderId"]
      if (folderId !== undefined && folderId !== null) knowledgeId(folderId)
      const title = knowledgeText(args["title"], "文档标题必须是字符串。")
      const content = knowledgeText(args["content"], "文档正文必须是字符串。")
      if (Buffer.byteLength(content, "utf8") > 128 * 1024) throw new SubappPackageError("文档正文不能超过 128 KiB。")
      result = await gateway.saveDocument({ title, content, ...(id === undefined ? {} : { id }), ...(revision === undefined ? {} : { revision }), ...(folderId === undefined ? {} : { folderId: folderId as string | null }) })
      break
    }
    case "knowledge.deleteDocument": {
      const args = knowledgePayload(payload, ["id", "revision"])
      await gateway.deleteDocument(knowledgeId(args["id"]), knowledgeId(args["revision"]))
      result = undefined
      break
    }
    case "knowledge.folders":
      knowledgePayload(payload, [])
      result = await gateway.folders()
      break
    case "knowledge.createFolder": {
      const args = knowledgePayload(payload, ["name"])
      const name = knowledgeText(args["name"], "文件夹名称必须是字符串。")
      if (!name.trim() || name.length > 100) throw new SubappPackageError("文件夹名称须为 1–100 字。")
      result = await gateway.createFolder(name)
      break
    }
    case "knowledge.saveImage": {
      const args = knowledgePayload(payload, ["image"])
      const image = knowledgePayload(args["image"], ["type", "mimeType", "data"])
      if (image["type"] !== "image" || !isImageMimeType(image["mimeType"]) || typeof image["data"] !== "string" || image["data"].length > Math.ceil(5 * 1024 * 1024 / 3) * 4)
        throw new SubappPackageError("图片格式无效或超过 5 MiB。")
      result = await gateway.saveImage({ type: "image", mimeType: image["mimeType"], data: image["data"] })
      break
    }
    case "knowledge.readImage": {
      const args = knowledgePayload(payload, ["path"])
      result = await gateway.readImage(knowledgeText(args["path"], "图片引用无效。"))
      break
    }
    case "knowledge.organizer.list":
      knowledgePayload(payload, [])
      result = await gateway.organizer.list()
      break
    case "knowledge.organizer.enable":
    case "knowledge.organizer.onDemand": {
      const args = knowledgePayload(payload, ["enabled"])
      if (typeof args["enabled"] !== "boolean") throw new SubappPackageError("整理设置无效。")
      if (operation === "knowledge.organizer.enable") await gateway.organizer.enable(args["enabled"])
      else await gateway.organizer.onDemand(args["enabled"])
      result = undefined
      break
    }
    case "knowledge.organizer.configure": {
      const args = knowledgePayload(payload, ["modelId", "dailyTokenLimit"])
      const modelId = args["modelId"]
      const limit = args["dailyTokenLimit"]
      if (modelId !== undefined && (typeof modelId !== "string" || !modelId.trim() || modelId.length > 200)) throw new SubappPackageError("整理模型无效。")
      if (typeof limit !== "number" || !Number.isSafeInteger(limit) || limit < 0 || limit > 100_000_000) throw new SubappPackageError("每日 Token 限额无效。")
      await gateway.organizer.configure(typeof modelId === "string" ? modelId : undefined, limit)
      result = undefined
      break
    }
    case "knowledge.organizer.enqueue":
    case "knowledge.organizer.apply":
    case "knowledge.organizer.dismiss": {
      const args = knowledgePayload(payload, ["id"])
      const id = knowledgeId(args["id"])
      if (operation === "knowledge.organizer.enqueue") await gateway.organizer.enqueue(id)
      else if (operation === "knowledge.organizer.apply") await gateway.organizer.apply(id)
      else await gateway.organizer.dismiss(id)
      result = undefined
      break
    }
    default:
      throw new SubappPackageError("该知识库 SDK 操作尚未启用。")
  }
  input.signal?.throwIfAborted()
  return result
}

export function subappBrowserUrl(value: unknown): string {
  if (typeof value !== "string" || value.length === 0 || value.length > 8192 || value.trim() !== value) throw new SubappPackageError("浏览器网址无效。")
  let url: URL
  try { url = new URL(value) } catch { throw new SubappPackageError("请输入完整的 HTTP 或 HTTPS 网址。") }
  if ((url.protocol !== "http:" && url.protocol !== "https:") || url.username !== "" || url.password !== "") throw new SubappPackageError("浏览器只支持不含凭据的 HTTP 或 HTTPS 网址。")
  return url.href
}

/** SDK dispatcher：受权限控制的能力每次按 installation grant 重新授权。 */
export class SubappSdkBrokerDispatcher implements SubappSdkDispatcher {
  readonly #dataRoot: string
  readonly #storage = new Map<string, Promise<StorageBroker>>()
  readonly #jobEvents = new Map<string, readonly SubappJobEvent[]>()
  readonly #networkRequests = new Map<string, number>()
  readonly #requests = new Map<string, number>()
  readonly #workspace: { id: string; root: string }
  readonly #auditFile: string
  readonly #aiRun?: (input: { installation: SubappInstallation; sessionName: string; profile: SubappAiProfile; prompt: string; modelId?: string; signal?: AbortSignal; jobId?: string; occurrenceId?: string; onProgress?: (snapshot: ViewSnapshot) => void }) => Promise<{ output: string; textOutput?: string; chargedTokens: number }>
  readonly #aiModels?: (installation: SubappInstallation) => Promise<{ models: readonly { id: string; name: string }[]; modelId?: string }>
  readonly #saveWeeklyDraft?: (installation: SubappInstallation, draft: SubappWeeklyDraft, signal?: AbortSignal) => Promise<void>
  readonly #browserOpen?: (installation: SubappInstallation, url: string) => void
  readonly #charge?: (input: { installationId: string; jobId?: string; occurrenceId?: string; resource: SubappJobResource; amount: number; consumed?: boolean }) => void
  readonly #jobs?: { scheduler: SubappJobScheduler; canEnqueue: (installationId: string) => Promise<boolean>; canDeliver?: (installationId: string) => Promise<boolean> }
  readonly #onJobRequest?: (jobId: string, occurrenceId: string) => () => void
  readonly #outboxRunning = new Map<string, Promise<void>>()
  #outboxTimer: ReturnType<typeof setInterval> | undefined
  #closing = false
  #events?: SubappEventBus
  readonly #knowledge?: SubappKnowledgeGateway

  bindEvents(events: SubappEventBus): void { this.#events = events }

  constructor(dataRoot: string, workspace: { id: string; root: string }, aiRun?: (input: { installation: SubappInstallation; sessionName: string; profile: SubappAiProfile; prompt: string; modelId?: string; signal?: AbortSignal; jobId?: string; occurrenceId?: string; onProgress?: (snapshot: ViewSnapshot) => void }) => Promise<{ output: string; textOutput?: string; chargedTokens: number }>, charge?: (input: { installationId: string; jobId?: string; occurrenceId?: string; resource: SubappJobResource; amount: number; consumed?: boolean }) => void, jobs?: { scheduler: SubappJobScheduler; canEnqueue: (installationId: string) => Promise<boolean>; canDeliver?: (installationId: string) => Promise<boolean> }, onJobRequest?: (jobId: string, occurrenceId: string) => () => void, aiModels?: (installation: SubappInstallation) => Promise<{ models: readonly { id: string; name: string }[]; modelId?: string }>, browserOpen?: (installation: SubappInstallation, url: string) => void, saveWeeklyDraft?: (installation: SubappInstallation, draft: SubappWeeklyDraft, signal?: AbortSignal) => Promise<void>, knowledge?: SubappKnowledgeGateway) {
    this.#dataRoot = dataRoot
    this.#workspace = { id: workspace.id, root: path.resolve(workspace.root) }
    this.#auditFile = path.join(path.resolve(dataRoot), "subapps", "audit", "sdk.jsonl")
    this.#aiRun = aiRun
    this.#aiModels = aiModels
    this.#browserOpen = browserOpen
    this.#saveWeeklyDraft = saveWeeklyDraft
    this.#knowledge = knowledge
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
      this.#charge?.({ installationId: installation.installationId, jobId: input.jobId, occurrenceId: input.occurrenceId, resource: "aiTokens", amount: 0 })
      const result = await this.#aiRun({ installation, sessionName, profile: profile as SubappAiProfile, prompt, ...(typeof modelId === "string" ? { modelId } : {}), signal: input.signal, jobId: input.jobId, occurrenceId: input.occurrenceId, onProgress: input.onAiProgress })
      this.#charge?.({ installationId: installation.installationId, jobId: input.jobId, occurrenceId: input.occurrenceId, resource: "aiTokens", amount: result.chargedTokens, consumed: true })
      input.signal?.throwIfAborted()
      if (validateOutput) {
        const output = result.textOutput ?? result.output
        if (Buffer.byteLength(output, "utf8") > 64 * 1024) throw new SubappPackageError("AI 输出超过 64 KiB 限制。")
        let value: unknown
        try { value = JSON.parse(output) } catch { throw new SubappPackageError("AI 输出不是有效 JSON。") }
        if (!isServiceJson(value) || !matchesServiceSchema(value, outputSchema as Record<string, unknown>)) throw new SubappPackageError("AI 输出不符合声明的 schema。")
        return { output }
      }
      return { output: result.output }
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
      this.#charge?.({ installationId, jobId: input.jobId, occurrenceId: input.occurrenceId, resource: "networkBytes", amount: 0 })
      const active = this.#networkRequests.get(installationId) ?? 0
      if (active >= maxNetworkRequestsPerInstallation) throw new SubappPackageError("当前应用的并发网络请求已达到上限。")
      this.#networkRequests.set(installationId, active + 1)
      try {
        const timeout = AbortSignal.timeout(30_000)
        const signal = input.signal === undefined ? timeout : AbortSignal.any([timeout, input.signal])
        const response = await fetch(url, { method: normalizedMethod, signal })
        const length = Number(response.headers.get("content-length") ?? "0")
        if (Number.isFinite(length) && length > 1_048_576) {
          await response.body?.cancel().catch(() => {})
          throw new SubappPackageError("网络响应超过 1 MiB 限制。")
        }
        const bytes = await readNetworkBody(response, amount => this.#charge?.({ installationId, jobId: input.jobId, occurrenceId: input.occurrenceId, resource: "networkBytes", amount, consumed: true }))
        return { status: response.status, body: new TextDecoder().decode(bytes) }
      } finally {
        const remaining = (this.#networkRequests.get(installationId) ?? 1) - 1
        if (remaining === 0) this.#networkRequests.delete(installationId)
        else this.#networkRequests.set(installationId, remaining)
      }
    }
    if (request.operation === "workspace.read" || request.operation === "workspace.list") {
      const scope = installation.grant.scopedCapabilities.find(capability => capability.name === "workspace.read")
      if (!installation.grant.capabilities.includes("workspace.read") || scope === undefined || !scope.scopes.includes(`workspace:${this.#workspace.id}`))
        throw new SubappPackageError("用户未授予当前工作区的 workspace.read capability。")
      const requestedPath = request.payload["path"]
      if (typeof requestedPath !== "string") throw new SubappPackageError("workspace path 必须是相对字符串。")
      const target = await this.#workspacePath(requestedPath, scope.scopes)
      if (request.operation === "workspace.read") return await readWorkspaceFile(target, input.signal)
      return await listWorkspaceDirectory(target, input.signal)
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
        ? storage.transactionStorageAtRevisionAndEmit({ installationId: installation.installationId }, request.payload["revision"], request.payload["actions"], event as unknown as SubappTransactionalEvent)
        : request.operation === "storage.transactionAndEmit"
        ? storage.transactionStorageAndEmit({ installationId: installation.installationId }, request.payload["conditions"], request.payload["actions"], event as unknown as SubappTransactionalEvent)
        : storage.transactionRecordsAndEmit({ installationId: installation.installationId }, request.payload["conditions"], request.payload["actions"], event as unknown as SubappTransactionalEvent)
      if (result.ok) this.kickOutbox(installation.installationId)
      return result
    }
    const storage = await this.storageFor(installation.installationId)
    input.signal?.throwIfAborted()
    if (request.operation === "storage.kv.get" || request.operation === "storage.kv.set" || request.operation === "storage.kv.delete") {
      const key = request.payload["key"]
      if (typeof key !== "string") throw new SubappPackageError("storage key 必须是字符串。")
      if (request.operation === "storage.kv.get") return storage.getKv({ installationId: installation.installationId }, "installation", key)
      if (request.operation === "storage.kv.delete") return storage.deleteKv({ installationId: installation.installationId }, "installation", key)
      const value = request.payload["value"]
      if (!isJsonValue(value)) throw new SubappPackageError("storage value 必须是 JSON 值。")
      storage.setKv({ installationId: installation.installationId }, "installation", key, value)
      return undefined
    }
    if (request.operation === "storage.blobs.put" || request.operation === "storage.blobs.get" || request.operation === "storage.blobs.delete") {
      if (request.operation === "storage.blobs.put") {
        const bytes = request.payload["bytes"]
        if (!(bytes instanceof Uint8Array)) throw new SubappPackageError("blob bytes 必须是 Uint8Array。")
        this.#charge?.({ installationId: installation.installationId, jobId: input.jobId, occurrenceId: input.occurrenceId, resource: "blobBytes", amount: bytes.byteLength })
        return await storage.putBlob({ installationId: installation.installationId }, "installation", bytes)
      }
      const id = request.payload["id"]
      if (typeof id !== "string") throw new SubappPackageError("blob id 必须是字符串。")
      if (request.operation === "storage.blobs.get") return await storage.getBlob({ installationId: installation.installationId }, "installation", id)
      return await storage.deleteBlob({ installationId: installation.installationId }, "installation", id)
    }
    if (request.operation === "storage.records.batch") {
      storage.batchRecords({ installationId: installation.installationId }, "installation", request.payload["operations"])
      return undefined
    }
    if (request.operation === "storage.records.conditionalBatch")
      return storage.conditionalBatchRecords({ installationId: installation.installationId }, "installation", request.payload["conditions"], request.payload["operations"])
    if (request.operation === "storage.records.transaction")
      return storage.transactionRecords({ installationId: installation.installationId }, "installation", request.payload["conditions"], request.payload["actions"])
    if (request.operation === "storage.transaction")
      return storage.transactionStorage({ installationId: installation.installationId }, request.payload["conditions"], request.payload["actions"])
    if (request.operation === "storage.transaction.callback.version")
      return storage.storageRevision({ installationId: installation.installationId })
    if (request.operation === "storage.transaction.callback.commit")
      return storage.transactionStorageAtRevision({ installationId: installation.installationId }, request.payload["revision"], request.payload["actions"])
    if (request.operation === "storage.transaction.callback.query")
      return storage.queryStorageAtRevision({ installationId: installation.installationId }, request.payload["revision"], request.payload["actions"], request.payload["collection"], request.payload["options"])
    if (request.operation === "storage.records.get" || request.operation === "storage.records.put" || request.operation === "storage.records.list" || request.operation === "storage.records.query") {
      const collection = request.payload["collection"]
      if (typeof collection !== "string") throw new SubappPackageError("storage collection 必须是字符串。")
      if (request.operation === "storage.records.list") return storage.listRecords({ installationId: installation.installationId }, "installation", collection)
      if (request.operation === "storage.records.query") return storage.queryRecords({ installationId: installation.installationId }, "installation", collection, request.payload["options"])
      const key = request.payload["key"]
      if (request.operation === "storage.records.get") {
        if (typeof key !== "string") throw new SubappPackageError("record key 无效。")
        return storage.getRecord({ installationId: installation.installationId }, "installation", collection, key)
      }
      const value = request.payload["value"]
      if (typeof key !== "string" || !isJsonValue(value)) throw new SubappPackageError("record key 与 value 无效。")
      storage.putRecord({ installationId: installation.installationId }, "installation", collection, key, value)
      return undefined
    }
    throw new SubappPackageError("该 Subapp SDK capability 尚未启用。")
  }

  async close(): Promise<void> {
    this.#closing = true
    if (this.#outboxTimer !== undefined) clearInterval(this.#outboxTimer)
    await Promise.allSettled([...this.#outboxRunning.values()])
    await Promise.all([...this.#storage.values()].map(async opening => await (await opening).close()))
    this.#storage.clear()
  }

  async configureRecordModels(installationId: string, models: readonly SubappRecordModel[]): Promise<void> {
    const existing = this.#storage.get(installationId)
    if (models.length === 0 && existing === undefined) return
    const storage = existing === undefined ? await this.storageFor(installationId) : await existing
    storage.configureModels(models)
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
    return !(await this.storageFor(job.installationId)).hasPendingEvent(job.jobId)
  }

  kickOutbox(installationId: string): void {
    if (this.#closing || this.#outboxRunning.has(installationId) || this.#jobs?.canDeliver === undefined || !this.#jobEvents.has(installationId)) return
    const jobs = this.#jobs
    const operation = (async () => {
      if (!await jobs.canDeliver!(installationId) || this.#closing || !this.#jobEvents.has(installationId)) return
      const storage = await this.storageFor(installationId)
      for (const { jobId, ...event } of storage.pendingEvents()) {
        if (this.#closing || !this.#jobEvents.has(installationId) || !await jobs.canDeliver!(installationId)) break
        if (!this.#matchesEvent(installationId, event)) continue
        try {
          await jobs.scheduler.enqueue({ installationId, trigger: "event", origin: "subapp", input: { event }, idempotencyKey: jobId, idempotencyNamespace: "outbox", jobId, onAccepted: () => storage.markEventDelivered(jobId) })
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
    return storage.pendingEvents().length
  }

  async closeInstallation(installationId: string): Promise<void> {
    this.#jobEvents.delete(installationId)
    await this.#outboxRunning.get(installationId)
    const opening = this.#storage.get(installationId)
    if (opening === undefined) return
    this.#storage.delete(installationId)
    await (await opening).close()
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
    const roots = scopes.filter(scope => !scope.startsWith("workspace:"))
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

  async storageFor(installationId: string): Promise<StorageBroker> {
    const existing = this.#storage.get(installationId)
    if (existing !== undefined) return await existing
    // 开始打开时即缓存 Promise，避免并发请求各自建立连接和独立配额账本。
    const opening = StorageBroker.open({ dataRoot: `${this.#dataRoot}/subapps`, installationId })
    this.#storage.set(installationId, opening)
    try { return await opening }
    catch (error) {
      if (this.#storage.get(installationId) === opening) this.#storage.delete(installationId)
      throw error
    }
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
    if (opened.size > maxWorkspaceFileBytes) throw new SubappPackageError("工作区文件超过 1 MiB 限制。")
    const contents = Buffer.alloc(Math.min(opened.size + 1, maxWorkspaceFileBytes + 1))
    let offset = 0
    while (offset < contents.length) {
      signal?.throwIfAborted()
      const { bytesRead } = await file.read(contents, offset, contents.length - offset, offset)
      if (bytesRead === 0) break
      offset += bytesRead
    }
    signal?.throwIfAborted()
    if (offset > maxWorkspaceFileBytes) throw new SubappPackageError("工作区文件超过 1 MiB 限制。")
    const after = await file.stat()
    if (after.size !== opened.size || after.mtimeMs !== opened.mtimeMs || after.ctimeMs !== opened.ctimeMs || offset !== opened.size)
      throw new SubappPackageError("工作区文件在读取时发生变化。")
    return contents.toString("utf8", 0, offset)
  } finally { await file.close() }
}

const listWorkspaceDirectory = async (target: string, signal?: AbortSignal): Promise<string[]> => {
  signal?.throwIfAborted()
  const directory = await opendir(target)
  const entries: string[] = []
  for await (const entry of directory) {
    signal?.throwIfAborted()
    if (entries.length >= maxWorkspaceEntries) throw new SubappPackageError("工作区目录超过 5000 项限制。")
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

const readNetworkBody = async (response: Response, charge: (amount: number) => void): Promise<Uint8Array> => {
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
      if (size > 1_048_576) throw new SubappPackageError("网络响应超过 1 MiB 限制。")
      charge(part.value.byteLength)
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
const maxWeeklyDraftBytes = 48 * 1024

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
  if (!Array.isArray(value) || value.length > 10) throw new SubappPackageError("周报最多可添加 10 个附件。")
  return value.map(item => {
    if (typeof item !== "object" || item === null || Array.isArray(item)) throw new SubappPackageError("周报附件格式无效。")
    const { name, url } = item as Record<string, unknown>
    if (typeof name !== "string" || name.trim() === "" || name.length > 255 || [...name].some(character => character.charCodeAt(0) < 32))
      throw new SubappPackageError("周报附件名称无效。")
    if (typeof url !== "string" || url.length > 2048) throw new SubappPackageError("周报附件链接无效。")
    const address = URL.parse(url)
    if (address === null || !["http:", "https:"].includes(address.protocol) || address.username || address.password || address.href.length > 2048)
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
