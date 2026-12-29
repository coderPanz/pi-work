import { randomUUID } from "node:crypto"
import { mkdtemp, rm } from "node:fs/promises"
import path from "node:path"

import type { BrowserWindow } from "electron"
import { RESOURCE_LIMITS } from "@pi/shared-types"
import type { SubappCapabilityName, SubappInstallation, SubappPackageManifest, SubappSdkRequest, ViewSnapshot } from "@pi/shared-types"
import type { SubappJobExecutor } from "./job-scheduler.ts"
import { SubappJobScheduler } from "./job-scheduler.ts"
import { SubappResourceQuotaError } from "./job-resource-governor.ts"
import { SubappPackageError } from "./package-store.ts"
import { subappScheme as scheme } from "./scheme.ts"
import { isServiceJson } from "./service-schema.ts"
import { SubappSdkBrokerDispatcher, subappBrowserUrl } from "./sdk-dispatcher.ts"
import { StorageDeniedError, StorageQuotaError } from "./storage-broker.ts"

let diagnosticActive = false
let diagnosticRuns = 0

type DiagnosticPath = readonly (string | number)[]
type DiagnosticBinding = { from: string; sourcePath: DiagnosticPath; targetPath: DiagnosticPath }
export type SubappRuntimeDiagnosticCase = { method: string; input: unknown; expected?: unknown; expectedSubset?: unknown; expectedError?: "invalid_argument" | "undeclared" | "execution_failed"; saveAs?: string; bindings?: readonly DiagnosticBinding[] }
export type SubappRuntimeDiagnosticNetworkFixture = { url: string; method: string; status: number; body: string }
export type SubappRuntimeDiagnosticAiFixture = { sessionName: string; profile: string; prompt: string; output: string }
export type SubappRuntimeDiagnosticUiStep = { action: "fill" | "click" | "exists" | "textIncludes"; selector: string; value?: string }
export type SubappRuntimeDiagnosticUiResult = { action: SubappRuntimeDiagnosticUiStep["action"]; status: "passed" | "failed" | "skipped"; code?: string }
export type SubappRuntimeDiagnosticUiServiceFailure = { method?: string; code: string }
export type SubappRuntimeDiagnosticCaseResult = { method: string; status: "passed" | "failed" | "skipped"; code?: string; hint?: string; missingCapabilities?: SubappCapabilityName[] }
export type SubappRuntimeDiagnosticResult = {
  startup: "loaded"
  consoleErrors: number
  consoleLocations: { source: string; line: number }[]
  deniedRequests: number
  storageMode: "denied" | "temporary"
  temporaryStorageCapabilities: SubappCapabilityName[]
  networkMode: "denied" | "fixtures"
  networkFixturesUsed: number
  aiMode: "denied" | "fixtures"
  aiFixtureRequests: number
  aiFixturesUsed: number
  uiServiceCalls: number
  uiServiceErrors: number
  uiServiceFailures: SubappRuntimeDiagnosticUiServiceFailure[]
  uiServiceSettled: boolean
  uiSteps: SubappRuntimeDiagnosticUiResult[]
  job?: { status: "passed" | "failed" | "skipped"; code?: string; progressCount?: number; mode?: "temporary-scheduler" }
  eventJobs?: { status: "passed" | "failed"; count: number; code?: string }
  setupCases: SubappRuntimeDiagnosticCaseResult[]
  cases: SubappRuntimeDiagnosticCaseResult[]
}

const diagnosticStorageCapabilities: readonly SubappCapabilityName[] = ["storage.kv", "storage.records", "storage.blobs"]
const diagnosticStorageOperations = new Set([
  "storage.kv.get", "storage.kv.set", "storage.kv.delete", "storage.blobs.put", "storage.blobs.get", "storage.blobs.delete",
  "storage.records.get", "storage.records.put", "storage.records.list", "storage.records.query", "storage.records.batch", "storage.records.conditionalBatch", "storage.records.transaction", "storage.records.transactionAndEmit",
  "storage.transaction", "storage.transactionAndEmit", "storage.transaction.callback.version", "storage.transaction.callback.commit", "storage.transaction.callback.commitAndEmit", "storage.transaction.callback.query",
])

const isDiagnosticPath = (value: unknown): value is DiagnosticPath => Array.isArray(value) && value.length <= RESOURCE_LIMITS.subapp.maxDiagnosticPathSegments && value.every(segment => typeof segment === "string" ? segment.length > 0 && segment.length <= 256 && !["__proto__", "prototype", "constructor"].includes(segment) : Number.isSafeInteger(segment) && segment >= 0 && segment <= 100_000)

const diagnosticPathValue = (value: unknown, segments: DiagnosticPath): unknown => {
  let current = value
  for (const segment of segments) {
    if (typeof current !== "object" || current === null || (Array.isArray(current) ? typeof segment !== "number" || segment >= current.length : typeof segment !== "string" || !Object.hasOwn(current, segment))) throw new SubappPackageError("诊断结果引用路径不存在。")
    current = (current as Record<string | number, unknown>)[segment]
  }
  return current
}

const diagnosticInput = (item: SubappRuntimeDiagnosticCase, saved: ReadonlyMap<string, unknown>): unknown => {
  let value: unknown = JSON.parse(JSON.stringify(item.input))
  for (const binding of item.bindings ?? []) {
    if (!saved.has(binding.from)) throw new SubappPackageError("诊断引用的前置结果不可用。")
    const replacement: unknown = JSON.parse(JSON.stringify(diagnosticPathValue(saved.get(binding.from), binding.sourcePath)))
    if (binding.targetPath.length === 0) value = replacement
    else {
      const parent = diagnosticPathValue(value, binding.targetPath.slice(0, -1))
      const key = binding.targetPath[binding.targetPath.length - 1]!
      if (typeof parent !== "object" || parent === null || (Array.isArray(parent) ? typeof key !== "number" || key >= parent.length : typeof key !== "string" || !Object.hasOwn(parent, key))) throw new SubappPackageError("诊断输入绑定路径不存在。")
      Object.defineProperty(parent, key, { value: replacement, enumerable: true, configurable: true, writable: true })
    }
    if (!isServiceJson(value)) throw new SubappPackageError("诊断绑定后的输入超过 JSON 限制。")
  }
  return value
}

/** 本地执行 Session 只加载当前安装的包及内存资源。 */
export const restrictLocalSession = (target: Electron.Session, installationId: string): void => {
  target.setPermissionRequestHandler((_contents, _permission, callback) => callback(false))
  target.setPermissionCheckHandler(() => false)
  target.webRequest.onBeforeRequest((details, callback) => {
    try {
      const url = new URL(details.url)
      callback({ cancel: !(url.protocol === "data:" || url.protocol === "blob:" || (url.protocol === `${scheme}:` && url.hostname === installationId)) })
    } catch { callback({ cancel: true }) }
  })
}

/** 临时诊断仅使用独立空存储和显式模拟响应；不访问生产数据或外网。 */
export interface SubappDiagnosticRuntime {
  start(): Promise<void>
  stop(): Promise<void>
  releaseDiagnosticUiCalls(): void
  closeDiagnosticUiCalls(): void
  waitForDiagnosticUiIdle(): Promise<boolean>
  diagnoseCase(item: SubappRuntimeDiagnosticCase, index: number, capture?: (value: unknown) => void): Promise<SubappRuntimeDiagnosticResult["cases"][number]>
  diagnoseUiStep(step: SubappRuntimeDiagnosticUiStep): Promise<SubappRuntimeDiagnosticUiResult>
  setUiVisible(visible: boolean): void | Promise<void>
  readonly diagnosticConsoleErrors: number
  readonly diagnosticConsoleLocations: { source: string; line: number }[]
  readonly diagnosticUiServiceCalls: number
  readonly diagnosticUiServiceErrors: number
  readonly diagnosticUiServiceFailures: SubappRuntimeDiagnosticUiServiceFailure[]
}

export interface SubappDiagnosticRuntimeInput {
  host: BrowserWindow
  preload: string
  installation: SubappInstallation
  packageRoot: string
  dispatcher: {
    dispatch(input: {
      installation: SubappInstallation
      source: "ui" | "service"
      request: SubappSdkRequest
      uiStorageWritesAllowed?: boolean
      jobId?: string
      occurrenceId?: string
      signal?: AbortSignal
      onAiProgress?: (snapshot: ViewSnapshot) => void
    }): Promise<unknown>
  }
  manifest: SubappPackageManifest
  allowedOrigins: ReadonlySet<string>
  diagnostic: true
  diagnosticUiCalls: boolean
}

export const createSubappRuntimeDiagnostic = (deps: {
  createRuntime: (input: SubappDiagnosticRuntimeInput) => SubappDiagnosticRuntime
  createJobExecutor: () => SubappJobExecutor
}) => {
  const { createRuntime, createJobExecutor } = deps
  return async (input: { host: BrowserWindow; preload: string; manifest: SubappPackageManifest; directory: string; setupCases?: readonly SubappRuntimeDiagnosticCase[]; cases: readonly SubappRuntimeDiagnosticCase[]; uiSteps?: readonly SubappRuntimeDiagnosticUiStep[]; temporaryStorage?: boolean; networkFixtures?: readonly SubappRuntimeDiagnosticNetworkFixture[]; aiFixtures?: readonly SubappRuntimeDiagnosticAiFixture[]; jobInput?: Record<string, unknown>; jobBindings?: readonly DiagnosticBinding[] }): Promise<SubappRuntimeDiagnosticResult> => {
  if (input.manifest.externalUi !== undefined) throw new SubappPackageError("外部 UI 不支持离线运行诊断。")
  if ((input.uiSteps?.length ?? 0) > RESOURCE_LIMITS.subapp.maxDiagnosticUiSteps || input.uiSteps?.some(step => typeof step !== "object" || step === null || !["fill", "click", "exists", "textIncludes"].includes(step.action) || typeof step.selector !== "string" || step.selector.length < 1 || step.selector.length > 1024 || ((step.action === "fill" || step.action === "textIncludes") ? typeof step.value !== "string" || step.value.length > 4096 || (step.action === "textIncludes" && step.value.length === 0) : step.value !== undefined))) throw new SubappPackageError("页面诊断最多 100 步，选择器或操作参数无效。")
  const allCases = [...(input.setupCases ?? []), ...input.cases]
  if (allCases.length > RESOURCE_LIMITS.subapp.maxDiagnosticCases || allCases.some(item => typeof item.method !== "string" || !/^[a-z][a-z0-9_]{0,63}$/.test(item.method) || !isServiceJson(item.input) || (Object.hasOwn(item, "expected") && !isServiceJson(item.expected)) || (Object.hasOwn(item, "expectedSubset") && !isServiceJson(item.expectedSubset)) || (Object.hasOwn(item, "expectedError") && !["invalid_argument", "undeclared", "execution_failed"].includes(item.expectedError ?? "")) || ["expected", "expectedSubset", "expectedError"].filter(key => Object.hasOwn(item, key)).length > 1 || (Object.hasOwn(item, "expectedError") && item.saveAs !== undefined))) throw new SubappPackageError("诊断用例最多 100 个有限大小的 JSON 输入；预期结果和错误互斥，错误用例不能保存结果。")
  const names = new Set<string>()
  for (const item of allCases) {
    if (item.bindings !== undefined && (!Array.isArray(item.bindings) || item.bindings.length > RESOURCE_LIMITS.subapp.maxDiagnosticBindings || item.bindings.some(binding => typeof binding !== "object" || binding === null || typeof binding.from !== "string" || !names.has(binding.from) || !isDiagnosticPath(binding.sourcePath) || !isDiagnosticPath(binding.targetPath)))) throw new SubappPackageError("诊断结果绑定必须引用先前命名的用例，并使用有限的安全路径。")
    if (item.saveAs !== undefined) {
      if (typeof item.saveAs !== "string" || !/^[a-z][a-z0-9_]{0,63}$/.test(item.saveAs) || names.has(item.saveAs)) throw new SubappPackageError("诊断用例结果名称无效或重复。")
      names.add(item.saveAs)
    }
  }
  const setupNames = new Set((input.setupCases ?? []).flatMap(item => item.saveAs === undefined ? [] : [item.saveAs]))
  if (input.jobBindings !== undefined && (input.jobInput === undefined || !Array.isArray(input.jobBindings) || input.jobBindings.length > RESOURCE_LIMITS.subapp.maxDiagnosticBindings || input.jobBindings.some(binding => typeof binding !== "object" || binding === null || typeof binding.from !== "string" || !setupNames.has(binding.from) || !isDiagnosticPath(binding.sourcePath) || !isDiagnosticPath(binding.targetPath)))) throw new SubappPackageError("诊断 Job 绑定必须引用先前的准备用例并使用有限的安全路径。")
  if (input.jobInput !== undefined && (typeof input.jobInput !== "object" || input.jobInput === null || Array.isArray(input.jobInput) || !isServiceJson(input.jobInput))) throw new SubappPackageError("诊断 Job 输入必须是有限大小的 JSON 对象。")
  const fixtures = new Map<string, { status: number; body: string; host: string; method: string }>()
  if ((input.networkFixtures?.length ?? 0) > RESOURCE_LIMITS.subapp.maxDiagnosticFixtures) throw new SubappPackageError("网络诊断最多提供 50 个模拟响应。")
  for (const fixture of input.networkFixtures ?? []) {
    if (typeof fixture.url !== "string" || fixture.url.length > 8_192 || typeof fixture.method !== "string" || typeof fixture.body !== "string" || Buffer.byteLength(fixture.body, "utf8") > 131_072 || !Number.isInteger(fixture.status) || fixture.status < 200 || fixture.status > 599 || (fixture.status >= 300 && fixture.status < 400)) throw new SubappPackageError("网络诊断模拟响应无效。")
    let url: URL
    try { url = new URL(fixture.url) } catch { throw new SubappPackageError("网络诊断地址无效。") }
    const method = fixture.method.toUpperCase()
    if ((url.protocol !== "http:" && url.protocol !== "https:") || url.username !== "" || url.password !== "" || !/^[!#$%&'*+.^_`|~0-9A-Z-]{1,64}$/.test(method)) throw new SubappPackageError("网络诊断地址或方法无效。")
    url.hash = ""
    const key = `${method} ${url.href}`
    if (fixtures.has(key)) throw new SubappPackageError("网络诊断模拟响应不能重复。")
    fixtures.set(key, { status: fixture.status, body: fixture.body, host: url.hostname.toLowerCase(), method })
  }
  const aiFixtures = new Map<string, string>()
  if ((input.aiFixtures?.length ?? 0) > RESOURCE_LIMITS.subapp.maxDiagnosticFixtures || ((input.aiFixtures?.length ?? 0) > 0 && !input.manifest.capabilities.some(capability => capability.name === "ai.run"))) throw new SubappPackageError("AI 诊断最多提供 50 个模拟响应，且须在 manifest 中声明 ai.run。")
  for (const fixture of input.aiFixtures ?? []) {
    if (typeof fixture.sessionName !== "string" || !/^[a-z][a-z0-9-]{0,63}$/.test(fixture.sessionName) || typeof fixture.profile !== "string" || !["analysis", "coding-readonly", "coding-workspace", "coding-git", "coding-networked", "automation"].includes(fixture.profile) || typeof fixture.prompt !== "string" || fixture.prompt.length === 0 || fixture.prompt.length > RESOURCE_LIMITS.subapp.aiPromptBytes || typeof fixture.output !== "string" || Buffer.byteLength(fixture.output, "utf8") > RESOURCE_LIMITS.subapp.aiOutputBytes) throw new SubappPackageError("AI 诊断模拟响应无效。")
    const key = JSON.stringify([fixture.sessionName, fixture.profile, fixture.prompt])
    if (aiFixtures.has(key)) throw new SubappPackageError("AI 诊断模拟响应不能重复。")
    aiFixtures.set(key, fixture.output)
  }
  // Electron 内存 Session 不能显式销毁；限制总次数，避免不受控增长。
  if (diagnosticActive || diagnosticRuns >= RESOURCE_LIMITS.subapp.maxDiagnosticRuns) throw new SubappPackageError("当前进程的 Subapp 运行诊断正在使用或已达到次数上限。")
  diagnosticActive = true
  diagnosticRuns += 1
  const installationId = `diagnostic-${randomUUID()}`
  const now = Date.now()
  const capabilities = input.temporaryStorage === true ? diagnosticStorageCapabilities.filter(name => input.manifest.capabilities.some(capability => capability.name === name)) : []
  if (fixtures.size > 0) capabilities.push("network.fetch")
  const diagnosticAi = input.manifest.capabilities.some(capability => capability.name === "ai.run")
  if (diagnosticAi) capabilities.push("ai.run")
  if ((input.jobInput !== undefined || input.temporaryStorage === true) && input.manifest.capabilities.some(capability => capability.name === "jobs.manage")) capabilities.push("jobs.manage")
  const networkScopes = [...new Set([...fixtures.values()].flatMap(fixture => [`host:${fixture.host}`, `method:${fixture.method}`]))]
  const installation: SubappInstallation = {
    installationId, packageId: input.manifest.packageId, packageVersion: input.manifest.packageVersion,
    packageHash: "0".repeat(64), state: "starting", createdAt: now, updatedAt: now,
    grant: { installationId, packageId: input.manifest.packageId, packageVersion: input.manifest.packageVersion, grantedAt: now, capabilities, scopedCapabilities: networkScopes.length === 0 ? [] : [{ name: "network.fetch", scopes: networkScopes }] },
  }
  let deniedRequests = 0
  let fixtureRequests = 0
  let aiFixtureRequests = 0
  const usedNetworkFixtures = new Set<string>()
  const usedAiFixtures = new Set<string>()
  let runtime: SubappDiagnosticRuntime | undefined
  let diagnosticRoot: string | undefined
  let storage: SubappSdkBrokerDispatcher | undefined
  let scheduler: SubappJobScheduler | undefined
  let timer: ReturnType<typeof setTimeout> | undefined
  let diagnosticReady = false
  let progressCount = 0
  let eventJobs: SubappRuntimeDiagnosticResult["eventJobs"]
  try {
    if (input.temporaryStorage === true || diagnosticAi || (input.jobInput !== undefined && capabilities.includes("jobs.manage"))) {
      // 数据和任务位于构建任务临时目录，不复用生产 installation 或审计数据。
      diagnosticRoot = await mkdtemp(path.join(path.dirname(input.directory), "diagnostic-data-"))
    }
    if (diagnosticRoot !== undefined && capabilities.includes("jobs.manage")) {
      const executor = createJobExecutor()
      scheduler = new SubappJobScheduler({
        dataRoot: diagnosticRoot, concurrency: 1, perInstallationConcurrency: 1, maxQueuedPerInstallation: 4, maxStoredSubappJobsPerInstallation: 4, maxAttempts: 1, maxRuntimeMs: 3_000,
        canExecute: async id => diagnosticReady && id === installationId,
        executor: { settlesCancellation: true, async execute(value, signal, reportProgress) {
          await executor.execute(value, signal, async progress => {
            if (progressCount >= 100) throw new SubappPackageError("诊断 Job progress 超过上限。")
            await reportProgress(progress)
            progressCount += 1
          })
        } },
      })
    }
    if ((input.temporaryStorage === true || diagnosticAi) && diagnosticRoot !== undefined) {
      const diagnosticSessions = new Map<string, { sessionKey: string; profile: "analysis" | "coding-readonly" | "coding-workspace" | "coding-git" | "coding-networked" | "automation"; permissionMode?: "ask" | "auto" | "full"; instructions?: string; context?: unknown; modelId?: string }>()
      const sessionIdOf = (installationId: string, sessionKey: string): string => `subapp:${installationId}:${sessionKey}`
      const sessionInfoOf = (sessionId: string) => {
        const state = diagnosticSessions.get(sessionId)
        if (state === undefined) throw new SubappPackageError("AI 诊断 Session 不存在。")
        return { sessionId, sessionKey: state.sessionKey, profile: state.profile, permissionMode: state.permissionMode ?? "auto", ...(state.modelId === undefined ? {} : { modelId: state.modelId }), ...(state.instructions === undefined ? {} : { instructions: state.instructions }), ...(state.context === undefined ? {} : { context: state.context }), running: false }
      }
      const aiSession = aiFixtures.size === 0 ? undefined : {
        open: async ({ sessionKey, profile, modelId, permissionMode }: { sessionKey: string; profile: "analysis" | "coding-readonly" | "coding-workspace" | "coding-git" | "coding-networked" | "automation"; modelId?: string; permissionMode?: "ask" | "auto" | "full" }) => {
          if (modelId !== undefined && modelId !== "diagnostic-model") throw new SubappPackageError("AI 诊断只能使用模拟模型。")
          const sessionId = sessionIdOf(installationId, sessionKey)
          diagnosticSessions.set(sessionId, { sessionKey, profile, permissionMode: permissionMode ?? "auto", ...(modelId === undefined ? {} : { modelId }) })
          return sessionInfoOf(sessionId)
        },
        configure: async ({ sessionId, instructions, context, modelId, permissionMode }: { sessionId: string; instructions?: string | null; context?: unknown; modelId?: string | null; permissionMode?: "ask" | "auto" | "full" | null }) => {
          const state = diagnosticSessions.get(sessionId)
          if (state === undefined) throw new SubappPackageError("AI 诊断 Session 不存在。")
          if (modelId !== undefined && modelId !== null && modelId !== "diagnostic-model") throw new SubappPackageError("AI 诊断只能使用模拟模型。")
          if (instructions !== undefined) { if (instructions === null) delete state.instructions; else state.instructions = instructions }
          if (context !== undefined) { if (context === null) delete state.context; else state.context = context }
          if (modelId !== undefined) { if (modelId === null) delete state.modelId; else state.modelId = modelId }
          if (permissionMode !== undefined) state.permissionMode = permissionMode === null ? "auto" : permissionMode
          return sessionInfoOf(sessionId)
        },
        send: async ({ sessionId, input, modelId }: { sessionId: string; input: string; modelId?: string }) => {
          const state = diagnosticSessions.get(sessionId)
          if (state === undefined) throw new SubappPackageError("AI 诊断 Session 不存在。")
          if ((modelId ?? state.modelId) !== undefined && (modelId ?? state.modelId) !== "diagnostic-model") throw new SubappPackageError("AI 诊断只能使用模拟模型。")
          const key = JSON.stringify([state.sessionKey, state.profile, input])
          const result = aiFixtures.get(key)
          if (result === undefined || aiFixtureRequests >= RESOURCE_LIMITS.subapp.maxDiagnosticFixtureRequests) throw new SubappPackageError("AI 诊断没有匹配的模拟响应或已达请求上限。")
          aiFixtureRequests += 1
          usedAiFixtures.add(key)
          return { sessionId, output: result, modelId: "diagnostic-model", chargedTokens: 0 }
        },
        abort: async () => undefined,
        history: async ({ sessionId }: { sessionId: string }) => ({ sessionId, messages: [] }),
        close: async ({ sessionId }: { sessionId: string }) => { diagnosticSessions.delete(sessionId) },
      }
      storage = new SubappSdkBrokerDispatcher(diagnosticRoot, { id: "diagnostic", root: diagnosticRoot }, undefined, scheduler === undefined ? undefined : {
        scheduler, canEnqueue: async id => diagnosticReady && id === installationId,
        canDeliver: async id => diagnosticReady && id === installationId,
      }, undefined, async () => aiFixtures.size === 0 ? { models: [] } : { models: [{ id: "diagnostic-model", name: "诊断模拟模型" }], modelId: "diagnostic-model" }, undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, aiSession)
      if (input.temporaryStorage === true) {
        await storage.configureRecordModels(installationId, input.manifest.recordModels ?? [])
        storage.configureJobEvents(installationId, input.manifest.jobEvents ?? [])
        if (scheduler !== undefined) eventJobs = { status: "passed", count: 0 }
      }
    }
    runtime = createRuntime({
      host: input.host, preload: input.preload, installation, packageRoot: input.directory,
      dispatcher: { async dispatch(request) {
        if (request.request.operation === "browser.open") {
          if (request.source !== "ui") { deniedRequests += 1; throw new SubappPackageError("浏览器只能由子应用页面打开。") }
          try { subappBrowserUrl(request.request.payload["url"]) } catch (error) { deniedRequests += 1; throw error }
          // 诊断只模拟请求成功，绝不创建浏览器或访问真实网络。
          return undefined
        }
        if (request.request.operation === "network.fetch") {
          request.signal?.throwIfAborted()
          const value = request.request.payload["url"]
          const requestedMethod = request.request.payload["method"]
          try {
            if (typeof value !== "string" || value.length > 8_192 || typeof requestedMethod !== "string") throw new Error()
            const url = new URL(value)
            url.hash = ""
            const method = requestedMethod.toUpperCase()
            const key = `${method} ${url.href}`
            const fixture = fixtures.get(key)
            if (fixture === undefined || fixtureRequests >= RESOURCE_LIMITS.subapp.maxDiagnosticFixtureRequests) throw new Error()
            fixtureRequests += 1
            usedNetworkFixtures.add(key)
            return { status: fixture.status, body: fixture.body }
          } catch {
            deniedRequests += 1
            throw new SubappPackageError("网络诊断没有匹配的已声明模拟响应。")
          }
        }
        if (storage !== undefined && ((input.temporaryStorage === true && diagnosticStorageOperations.has(request.request.operation)) || (input.temporaryStorage === true && (input.uiSteps?.length ?? 0) > 0 && ["jobs.get", "jobs.list"].includes(request.request.operation)) || (aiFixtures.size > 0 && ((request.request.operation as string) === "ai.run" || request.request.operation.startsWith("ai.session."))) || (diagnosticAi && request.request.operation === "ai.models"))) {
          try { return await storage.dispatch(request) }
          catch (error) {
            if (error instanceof SubappPackageError || error instanceof StorageDeniedError || error instanceof StorageQuotaError || error instanceof SubappResourceQuotaError) deniedRequests += 1
            throw error
          }
        }
        deniedRequests += 1
        throw new SubappPackageError("运行诊断不授予该平台能力。")
      } },
      manifest: input.manifest, allowedOrigins: new Set(), diagnostic: true, diagnosticUiCalls: (input.uiSteps?.length ?? 0) > 0,
    })
    const start = runtime.start()
    const timeout = new Promise<never>((_resolve, reject) => { timer = setTimeout(() => reject(new SubappPackageError("Subapp 运行诊断启动超时。")), 8_000) })
    await Promise.race([start, timeout])
    if (timer !== undefined) clearTimeout(timer)
    diagnosticReady = true
    runtime.releaseDiagnosticUiCalls()
    if ((input.uiSteps?.length ?? 0) > 0 && (input.manifest.sharedModules?.length ?? 0) > 0) await runtime.setUiVisible(true)
    const settleJobs = async (): Promise<boolean> => {
      if (scheduler === undefined) return true
      const deadline = Date.now() + 3_000
      const bounded = async <T>(work: Promise<T>, remaining: number): Promise<T | undefined> => {
        let limit: ReturnType<typeof setTimeout> | undefined
        try { return await Promise.race([work, new Promise<undefined>(resolve => { limit = setTimeout(() => resolve(undefined), remaining) })]) }
        finally { if (limit !== undefined) clearTimeout(limit) }
      }
      for (;;) {
        const remaining = deadline - Date.now()
        if (remaining <= 0) return false
        const pending = storage === undefined || input.temporaryStorage !== true ? 0 : await bounded(storage.flushPendingEvents(installationId), remaining)
        if (pending === undefined) return false
        const jobs = await scheduler.list({ installationId, limit: 5 })
        const events = jobs.filter(item => item.idempotencyNamespace === "outbox")
        if (events.length > 0 || pending > 0) eventJobs = { status: events.some(item => item.state === "failed" || item.state === "cancelled") ? "failed" : "passed", count: events.length }
        if (pending === 0 && jobs.every(item => item.state !== "queued" && item.state !== "running")) {
          const left = deadline - Date.now()
          if (left <= 0 || await bounded(scheduler.waitForRunning().then(() => true), left) !== true) return false
          const again = deadline - Date.now()
          if (again <= 0) return false
          const pendingAfterJobs = storage === undefined || input.temporaryStorage !== true ? 0 : await bounded(storage.flushPendingEvents(installationId), again)
          if (pendingAfterJobs === undefined) return false
          const afterJobs = await scheduler.list({ installationId, limit: 5 })
          if (pendingAfterJobs === 0 && afterJobs.every(item => item.state !== "queued" && item.state !== "running")) {
            const afterEvents = afterJobs.filter(item => item.idempotencyNamespace === "outbox")
            if (afterEvents.length > 0) eventJobs = { status: afterEvents.some(item => item.state === "failed" || item.state === "cancelled") ? "failed" : "passed", count: afterEvents.length }
            return eventJobs?.status !== "failed"
          }
        }
        await new Promise<void>(resolve => setTimeout(resolve, Math.min(25, Math.max(1, deadline - Date.now()))))
      }
    }
    const setupCases: SubappRuntimeDiagnosticResult["setupCases"] = []
    const saved = new Map<string, unknown>()
    const runCase = async (item: SubappRuntimeDiagnosticCase, index: number): Promise<SubappRuntimeDiagnosticCaseResult> => {
      let resolved: unknown
      try { resolved = diagnosticInput(item, saved) }
      catch { return { method: item.method, status: "failed", code: "invalid_binding", hint: "检查前置用例是否成功、结果及输入路径是否存在。" } }
      return await runtime!.diagnoseCase({ ...item, input: resolved }, index, value => { if (item.saveAs !== undefined) saved.set(item.saveAs, value) })
    }
    let uiServiceSettled = (input.uiSteps?.length ?? 0) === 0 || await runtime.waitForDiagnosticUiIdle()
    let setupIncomplete = !uiServiceSettled
    if (!setupIncomplete && (input.uiSteps?.length ?? 0) > 0 && !await settleJobs()) {
      eventJobs = { status: "failed", count: eventJobs?.count ?? 0, code: "event_job_failed_or_timeout" }
      setupIncomplete = true
    }
    for (const [index, item] of (input.setupCases ?? []).entries()) {
      const result = setupIncomplete ? { method: item.method, status: "skipped" as const, code: "setup_incomplete" } : await runCase(item, index)
      setupCases.push(result)
      if (result.status !== "passed") setupIncomplete = true
      else if (!await settleJobs()) { eventJobs = { status: "failed", count: eventJobs?.count ?? 0, code: "event_job_failed_or_timeout" }; setupIncomplete = true }
    }
    const uiSteps: SubappRuntimeDiagnosticUiResult[] = []
    let uiIncomplete = false
    for (const step of input.uiSteps ?? []) {
      const result = setupIncomplete || uiIncomplete ? { action: step.action, status: "skipped" as const, code: "previous_step_incomplete" } : await runtime.diagnoseUiStep(step)
      uiSteps.push(result)
      if (result.status !== "passed") uiIncomplete = true
    }
    if ((input.uiSteps?.length ?? 0) > 0 && !uiIncomplete && !setupIncomplete) {
      uiServiceSettled = await runtime.waitForDiagnosticUiIdle()
      runtime.closeDiagnosticUiCalls()
      if (uiServiceSettled) uiServiceSettled = await runtime.waitForDiagnosticUiIdle()
      if (!uiServiceSettled) uiIncomplete = true
      else if (!await settleJobs()) { eventJobs = { status: "failed", count: eventJobs?.count ?? 0, code: "event_job_failed_or_timeout" }; uiIncomplete = true }
    } else runtime.closeDiagnosticUiCalls()
    let job: SubappRuntimeDiagnosticResult["job"]
    let jobTimedOut = false
    let jobIncomplete = false
    if (input.jobInput !== undefined) {
      if (setupIncomplete || uiIncomplete) job = { status: "skipped", code: "setup_incomplete" }
      else if (!capabilities.includes("jobs.manage")) job = { status: "skipped", code: "capability_required" }
      else {
        if (diagnosticRoot === undefined) throw new SubappPackageError("无法创建诊断任务目录。")
        if (scheduler === undefined) throw new SubappPackageError("无法创建诊断调度器。")
        let jobPayload: unknown
        try { jobPayload = diagnosticInput({ method: "job", input: input.jobInput, bindings: input.jobBindings }, saved) }
        catch { jobPayload = undefined }
        if (typeof jobPayload !== "object" || jobPayload === null || Array.isArray(jobPayload) || !isServiceJson(jobPayload)) {
          job = { status: "failed", code: "invalid_binding" }
          jobIncomplete = true
        } else {
          const previousProgress = progressCount
          const submitted = await scheduler.enqueue({ installationId, trigger: "manual", origin: "subapp", input: jobPayload as Record<string, unknown> })
          const settled = await settleJobs()
          const result = await scheduler.get(submitted.jobId)
          if (!settled && (result?.state === "queued" || result?.state === "running")) {
            jobTimedOut = true
            diagnosticReady = false
            scheduler.beginShutdown()
            await runtime.stop()
            await scheduler.waitForRunning()
            job = { status: "failed", code: "timeout", progressCount: progressCount - previousProgress, mode: "temporary-scheduler" }
          } else {
            jobTimedOut = result?.error?.code === "job_timeout"
            job = result?.state === "succeeded" && settled ? { status: "passed", progressCount: progressCount - previousProgress, mode: "temporary-scheduler" } : { status: "failed", code: jobTimedOut ? "timeout" : "execution_failed", progressCount: progressCount - previousProgress, mode: "temporary-scheduler" }
          }
        }
      }
      jobIncomplete = job?.status !== "passed"
    }
    const cases: SubappRuntimeDiagnosticResult["cases"] = []
    for (let index = 0; index < input.cases.length; index += 1) {
      const item = input.cases[index]!
      const result = setupIncomplete || uiIncomplete ? { method: item.method, status: "skipped" as const, code: "setup_incomplete" } : jobTimedOut ? { method: item.method, status: "skipped" as const, code: "runtime_unavailable" } : jobIncomplete ? { method: item.method, status: "skipped" as const, code: "job_incomplete" } : await runCase(item, setupCases.length + index)
      cases.push(result)
      if (result.status === "passed" && !await settleJobs()) { eventJobs = { status: "failed", count: eventJobs?.count ?? 0, code: "event_job_failed_or_timeout" }; setupIncomplete = true }
    }
    return { startup: "loaded", consoleErrors: runtime.diagnosticConsoleErrors, consoleLocations: runtime.diagnosticConsoleLocations, deniedRequests, storageMode: input.temporaryStorage === true ? "temporary" : "denied", temporaryStorageCapabilities: capabilities.filter(capability => diagnosticStorageCapabilities.includes(capability)), networkMode: fixtures.size === 0 ? "denied" : "fixtures", networkFixturesUsed: usedNetworkFixtures.size, aiMode: aiFixtures.size === 0 ? "denied" : "fixtures", aiFixtureRequests, aiFixturesUsed: usedAiFixtures.size, uiServiceCalls: runtime.diagnosticUiServiceCalls, uiServiceErrors: runtime.diagnosticUiServiceErrors, uiServiceFailures: runtime.diagnosticUiServiceFailures, uiServiceSettled, uiSteps, ...(job === undefined ? {} : { job }), ...(eventJobs === undefined ? {} : { eventJobs }), setupCases, cases }
  } finally {
    if (timer !== undefined) clearTimeout(timer)
    diagnosticReady = false
    scheduler?.beginShutdown()
    try { await runtime?.stop() }
    finally {
      try { await scheduler?.waitForRunning() }
      finally {
        try { await storage?.close() }
        finally {
          try { if (diagnosticRoot !== undefined) await rm(diagnosticRoot, { recursive: true, force: true }) }
          finally { diagnosticActive = false }
        }
      }
    }
  }
}
}
