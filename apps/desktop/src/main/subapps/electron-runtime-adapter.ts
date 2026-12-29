import path from "node:path"
import { randomUUID } from "node:crypto"
import { readFile } from "node:fs/promises"
import { isDeepStrictEqual } from "node:util"

import { ipcMain, nativeTheme, protocol, session, WebContentsView } from "electron"
import type { BrowserWindow, WebContents } from "electron"
import { RESOURCE_LIMITS } from "@pi/shared-types"
import type { SubappAppCall, SubappAppCallerTarget, SubappAppCallSource, SubappDataOperationManifest, SubappDataOperationTarget, SubappInstallation, SubappPackageManifest, SubappSdkRequest, SubappServiceMethod, SubappServiceResult, ViewSnapshot } from "@pi/shared-types"
import type { SubappJobExecutor } from "./job-scheduler.ts"
import type { SubappToolRpc, SubappToolRpcResponse } from "./extension-proxy.ts"

import type { SubappAppRpc } from "./app-rpc.ts"
import type { SubappEventBusApi } from "./event-bus.ts"
import type { SubappEventMessage, SubappEventSubscription } from "@pi/shared-types"
import { dataServiceInput, isDataRecordWrite, readDataCall } from "./data-gateway.ts"
import { appCallerTarget, sameAppCaller } from "./installation-store.ts"
import type { SubappRuntimeFactory, SubappRuntimeHandle } from "./runtime-manager.ts"
import { SubappPackageError } from "./package-store.ts"
import { isAppCall, isAppInstallationId, isAppJobId, isServiceJson, matchesServiceSchema } from "./service-schema.ts"
import { diagnosticMismatch } from "./diagnostic-assertions.ts"
import { resolveSharedCapabilities, sharedCapabilityPrefix } from "../../capabilities/registry.ts"

import { registerSubappScheme, subappScheme as scheme } from "./scheme.ts"
export { registerSubappScheme }
import { createSubappRuntimeDiagnostic, restrictLocalSession, type SubappRuntimeDiagnosticCase, type SubappRuntimeDiagnosticResult, type SubappRuntimeDiagnosticUiResult, type SubappRuntimeDiagnosticUiServiceFailure, type SubappRuntimeDiagnosticUiStep } from "./runtime-diagnostic.ts"
export type { SubappRuntimeDiagnosticAiFixture, SubappRuntimeDiagnosticCase, SubappRuntimeDiagnosticCaseResult, SubappRuntimeDiagnosticNetworkFixture, SubappRuntimeDiagnosticResult, SubappRuntimeDiagnosticUiResult, SubappRuntimeDiagnosticUiServiceFailure, SubappRuntimeDiagnosticUiStep } from "./runtime-diagnostic.ts"
const packageRoots = new Map<string, { directory: string; policy: string; sharedAssets: ReadonlySet<string> }>()
let sharedChatDirectory: string | undefined
export const configureSubappSharedChat = (directory: string): void => { sharedChatDirectory = path.resolve(directory) }
let sharedCapabilitiesDirectory: string | undefined
export const configureSubappSharedCapabilities = (directory: string): void => { sharedCapabilitiesDirectory = path.resolve(directory) }
let protocolInstalled = false
const uiAppRpc = new Map<number, { url: string; dispatch: (command: Record<string, unknown>) => Promise<unknown> }>()
const sdkSenders = new Map<number, (request: SubappSdkRequest) => Promise<unknown>>()
const isClipboardPermission = (permission: string): boolean => ["clipboard-read", "clipboard-sanitized-write", "deprecated-sync-clipboard-read"].includes(permission)
const serviceSenders = new Map<string, WebContents>()
const serviceRestarters = new Map<number, () => Promise<void>>()
const uiServiceCancellers = new Map<number, (callId: string) => void>()
const pendingServiceCalls = new Map<string, { senderId: number; resolve: (value: { ok: boolean; value?: unknown }) => void }>()
const pendingToolCalls = new Map<string, { installationId: string; resolve: (response: SubappToolRpcResponse) => void; timer: ReturnType<typeof setTimeout> }>()
const activeJobByInstallation = new Map<string, { jobId: string; occurrenceId: string; signal: AbortSignal }>()
const pendingJobs = new Map<string, { installationId: string; executionId: string; cancelled: boolean; finishCancellation: () => Promise<void>; resolve: () => void; reject: (error: Error) => void; reportProgress: (progress: { current: number; total?: number; message?: string }) => Promise<void> }>()
const toolTimeoutMs = RESOURCE_LIMITS.subapp.toolTimeoutMs
const jobCancellationGraceMs = 500
const installedProtocolSessions = new WeakSet<object>()

const normalizedOrigin = (value: string): string | undefined => {
  try { return new URL(value).origin } catch { return undefined }
}

/** Host allows only the declared app origin and its auth redirect origins for top-level UI navigation. */
const externalUiAllowedOrigins = (manifestUrl: string, redirectOrigins: ReadonlySet<string>): ReadonlySet<string> => {
  const origin = normalizedOrigin(manifestUrl)
  return new Set([
    ...(origin === undefined ? [] : [origin]),
    ...redirectOrigins,
  ])
}

/** 仅授予的 origin 可在 UI frame 中加载；Host 页面自身仍锁定在 pi-subapp origin。 */
const allowedEmbedOrigins = (installation: SubappInstallation): ReadonlySet<string> => {
  const grant = installation.grant.scopedCapabilities.find(capability => capability.name === "external.embed")
  if (!installation.grant.capabilities.includes("external.embed") || grant === undefined) return new Set()
  return new Set(grant.scopes.filter(scope => !scope.startsWith("redirect:")).map(scope => normalizedOrigin(scope.replace(/^origin:/, ""))).filter((origin): origin is string => origin !== undefined))
}

const allowedEmbedRedirectOrigins = (installation: SubappInstallation): ReadonlySet<string> => {
  const grant = installation.grant.scopedCapabilities.find(capability => capability.name === "external.embed")
  if (!installation.grant.capabilities.includes("external.embed") || grant === undefined) return new Set()
  return new Set(grant.scopes.filter(scope => scope.startsWith("redirect:")).map(scope => normalizedOrigin(scope.slice("redirect:".length))).filter((origin): origin is string => origin !== undefined))
}

/** 本地页面的网络规则由 Host 添加到响应头，应用自身的 meta 标签不能放宽它。 */
const localContentPolicy = (installation: SubappInstallation): string => {
  const frames = [...allowedEmbedOrigins(installation), ...allowedEmbedRedirectOrigins(installation)]
  return [
    "default-src 'self'",
    "script-src 'self' 'unsafe-inline' http: https:",
    "style-src 'self' 'unsafe-inline' http: https:",
    "img-src 'self' data: blob: http: https:",
    "font-src 'self' data: http: https:",
    "media-src 'self' blob: http: https:",
    // 本地 SubApp 不能直接访问外部网络；所有网络能力必须走宿主 network.fetch / 浏览器代理。
    "connect-src 'self'",
    `frame-src ${frames.length === 0 ? "'none'" : frames.join(" ")}`,
    "object-src 'none'",
    "base-uri 'none'",
    "form-action 'self' http: https:",
  ].join("; ")
}

/** Host Proxy 唯一可用的 Service RPC；Service Runtime 停止或未注册时失败关闭。 */
export const createElectronSubappJobExecutor = (): SubappJobExecutor => ({
  settlesCancellation: true,
  async execute(job, signal, reportProgress) {
    const service = serviceSenders.get(job.installationId)
    if (service === undefined || service.isDestroyed()) throw new Error("Subapp Service Runtime 未运行。")
    if (signal.aborted) throw new Error("Subapp Job 已取消。")
    await new Promise<void>((resolve, reject) => {
      const executionId = randomUUID()
      let graceTimer: ReturnType<typeof setTimeout> | undefined
      let cancellation: Promise<void> | undefined
      const cleanup = (): void => {
        if (graceTimer !== undefined) clearTimeout(graceTimer)
        if (activeJobByInstallation.get(job.installationId)?.jobId === job.jobId) activeJobByInstallation.delete(job.installationId)
        signal.removeEventListener("abort", abort)
      }
      const finishCancellation = (): Promise<void> => {
        cancellation ??= (async () => {
          const pending = pendingJobs.get(job.jobId)
          if (pending === undefined) return
          pendingJobs.delete(job.jobId)
          if (activeJobByInstallation.get(job.installationId)?.jobId === job.jobId) activeJobByInstallation.delete(job.installationId)
          try { await serviceRestarters.get(service.id)?.() }
          finally { pending.reject(new Error("Subapp Job 已取消。")) }
        })()
        return cancellation
      }
      const abort = (): void => {
        const pending = pendingJobs.get(job.jobId)
        if (pending === undefined || pending.cancelled) return
        pending.cancelled = true
        // 即使 handler 忽略取消，旧 sender 也不能再发起 Broker 操作。
        sdkSenders.delete(service.id)
        try { service.send("pi-subapp:job-cancel", { jobId: job.jobId, executionId }) } catch { /* Service 已退出，仍需收敛。 */ }
        graceTimer = setTimeout(() => { void finishCancellation().catch(() => {}) }, jobCancellationGraceMs)
      }
      signal.addEventListener("abort", abort, { once: true })
      pendingJobs.set(job.jobId, { installationId: job.installationId, executionId, cancelled: false, finishCancellation, reportProgress, resolve: () => { cleanup(); resolve() }, reject: error => { cleanup(); reject(error) } })
      const occurrenceId = job.recurrence === undefined ? job.jobId : `${job.jobId}:${job.scheduledAt}`
      activeJobByInstallation.set(job.installationId, { jobId: job.jobId, occurrenceId, signal })
      try { service.send("pi-subapp:job-request", { jobId: job.jobId, executionId, occurrenceId, input: job.input }) }
      catch (error) {
        const pending = pendingJobs.get(job.jobId)
        pendingJobs.delete(job.jobId)
        pending?.reject(error instanceof Error ? error : new Error(String(error)))
      }
    })
  },
})

export const runSubappRuntimeDiagnostic = createSubappRuntimeDiagnostic({
  createRuntime: input => new ElectronSubappRuntime(input),
  createJobExecutor: createElectronSubappJobExecutor,
})

export const createElectronSubappToolRpc = (): SubappToolRpc => ({
  async invoke(request, signal) {
    const service = serviceSenders.get(request.installationId)
    if (service === undefined || service.isDestroyed()) return { ok: false, code: "runtime_unavailable", message: "Subapp Service Runtime 未运行。" }
    if (signal?.aborted) return { ok: false, code: "cancelled", message: "Subapp Tool 调用已取消。" }
    const timeoutMs = request.timeoutMs !== undefined && Number.isInteger(request.timeoutMs) && request.timeoutMs >= 1 && request.timeoutMs <= RESOURCE_LIMITS.subapp.serviceMaxTimeoutMs ? request.timeoutMs : toolTimeoutMs
    return await new Promise<SubappToolRpcResponse>(resolve => {
      let settled = false
      const handle: { timer?: ReturnType<typeof setTimeout>; onAbort?: () => void } = {}
      const finish = (response: SubappToolRpcResponse): void => {
        if (settled) return
        settled = true
        if (handle.timer !== undefined) clearTimeout(handle.timer)
        if (handle.onAbort !== undefined) signal?.removeEventListener("abort", handle.onAbort)
        pendingToolCalls.delete(request.requestId)
        resolve(response)
      }
      const cancelServiceTool = (): void => {
        try { if (!service.isDestroyed()) service.send("pi-subapp:tool-cancel", { requestId: request.requestId }) } catch { /* Service 已退出。 */ }
      }
      const timer = setTimeout(() => {
        cancelServiceTool()
        finish({ ok: false, code: "timeout", message: "Subapp Tool 调用超时。" })
      }, timeoutMs)
      handle.timer = timer
      const onAbort = (): void => {
        cancelServiceTool()
        finish({ ok: false, code: "cancelled", message: "Subapp Tool 调用已取消。" })
      }
      handle.onAbort = onAbort
      pendingToolCalls.set(request.requestId, { installationId: request.installationId, resolve: finish, timer })
      signal?.addEventListener("abort", onAbort, { once: true })
      try { service.send("pi-subapp:tool-request", request) }
      catch (error) { finish({ ok: false, code: "runtime_unavailable", message: error instanceof Error ? error.message : "Subapp Service Runtime 不可用。" }) }
    })
  },
})

export interface SubappSdkDispatcher {
  dispatch(input: { installation: SubappInstallation; source: "ui" | "service"; request: SubappSdkRequest; uiStorageWritesAllowed?: boolean; jobId?: string; occurrenceId?: string; signal?: AbortSignal; onAiProgress?: (snapshot: ViewSnapshot) => void }): Promise<unknown>
}

/** 在 app ready 后安装一次受控 package 协议。 */
export const installSubappProtocol = (): void => {
  if (protocolInstalled) return
  protocolInstalled = true
  // 常驻 Service 使用默认 Session；仅为 Subapp Service 放行剪贴板，其余权限仍保持原有处理。
  session.defaultSession.setPermissionRequestHandler((contents, permission, callback) => callback(sdkSenders.has(contents.id) && isClipboardPermission(permission)))
  session.defaultSession.setPermissionCheckHandler((contents, permission) => contents !== null && sdkSenders.has(contents.id) && isClipboardPermission(permission))
  ipcMain.handle("pi-subapp:job-progress", async (event, input: unknown) => {
    if (!isJobProgress(input)) throw new SubappPackageError("无效 Subapp Job progress。")
    const pending = pendingJobs.get(input.jobId)
    if (pending === undefined || pending.executionId !== input.executionId || pending.cancelled || serviceSenders.get(pending.installationId)?.id !== event.sender.id) throw new SubappPackageError("不受信任的 Subapp Job progress。")
    await pending.reportProgress(input.progress)
  })
  ipcMain.handle("pi-subapp:job-result", async (event, input: unknown) => {
    if (!isJobResult(input)) throw new SubappPackageError("无效 Subapp Job 响应。")
    const pending = pendingJobs.get(input.jobId)
    if (pending === undefined || pending.executionId !== input.executionId || serviceSenders.get(pending.installationId)?.id !== event.sender.id) throw new SubappPackageError("不受信任的 Subapp Job 响应。")
    if (pending.cancelled) { await pending.finishCancellation(); return }
    pendingJobs.delete(input.jobId)
    if (input.ok) pending.resolve(); else pending.reject(new Error(input.message ?? "Subapp Job 执行失败。"))
  })
  ipcMain.handle("pi-subapp:tool-result", async (event, input: unknown) => {
    if (!isToolResult(input)) throw new SubappPackageError("无效 Subapp Tool 响应。")
    const pending = pendingToolCalls.get(input.requestId)
    if (pending === undefined) return
    if (serviceSenders.get(pending.installationId)?.id !== event.sender.id) throw new SubappPackageError("不受信任的 Subapp Tool 响应。")
    pending.resolve(input.response)
  })
  ipcMain.handle("pi-subapp:service-result", async (event, input: unknown) => {
    if (typeof input !== "object" || input === null || typeof (input as { requestId?: unknown }).requestId !== "string" || typeof (input as { ok?: unknown }).ok !== "boolean") throw new SubappPackageError("无效的 Subapp Service 响应。")
    const result = input as { requestId: string; ok: boolean; value?: unknown }
    const pending = pendingServiceCalls.get(result.requestId)
    if (pending === undefined || pending.senderId !== event.sender.id || event.senderFrame !== event.sender.mainFrame) throw new SubappPackageError("不受信任的 Subapp Service 响应。")
    pendingServiceCalls.delete(result.requestId)
    pending.resolve({ ok: result.ok, value: result.value })
  })
  ipcMain.handle("pi-subapp:service-cancel", async (event, input: unknown) => {
    if (typeof input !== "object" || input === null || typeof (input as { callId?: unknown }).callId !== "string") throw new SubappPackageError("无效的 Subapp Service 取消请求。")
    const cancel = uiServiceCancellers.get(event.sender.id)
    if (cancel === undefined) throw new SubappPackageError("不受信任的 Subapp Service 取消请求。")
    cancel((input as { callId: string }).callId)
  })
  ipcMain.handle("pi-subapp:app-rpc", async (event, input: unknown) => {
    const caller = uiAppRpc.get(event.sender.id)
    const frame = event.senderFrame
    if (caller === undefined || frame === null || frame !== event.sender.mainFrame ||
        frame.url.split(/[?#]/, 1)[0] !== caller.url || input === null || typeof input !== "object" || Array.isArray(input))
      throw new SubappPackageError("仅声明互联请求的本地 SubApp 主页面可以调用 App RPC。")
    return await caller.dispatch(input as Record<string, unknown>)
  })
  ipcMain.handle("pi-subapp:sdk", async (event, request: unknown) => {
    const dispatch = sdkSenders.get(event.sender.id)
    if (dispatch === undefined || !isSdkRequest(request)) throw new SubappPackageError("不受信任或无效的 Subapp SDK 请求。")
    if (request.operation.startsWith("events.") &&
        (event.senderFrame === null || event.senderFrame !== event.sender.mainFrame ||
          !/^pi-subapp:\/\/[a-zA-Z0-9_-]+\/(ui|service)\/index\.html$/.test(event.senderFrame.url.split(/[?#]/, 1)[0] ?? "")))
      throw new SubappPackageError("互联事件仅适用于本地 SubApp 主文档。")
    return await dispatch(request)
  })
  installPackageProtocol(protocol)
}

const installPackageProtocol = (targetProtocol: Pick<typeof protocol, "handle">, access?: { uiInstallationId?: string; readOnlyInstallationId?: string }): void => {
  if (installedProtocolSessions.has(targetProtocol)) return
  installedProtocolSessions.add(targetProtocol)
  targetProtocol.handle(scheme, async request => {
    const url = new URL(request.url)
    if (access?.readOnlyInstallationId !== undefined && (url.hostname !== access.readOnlyInstallationId || request.method !== "GET"))
      return new Response("forbidden", { status: 403 })
    const packageInfo = packageRoots.get(url.hostname)
    if (packageInfo === undefined) return new Response("not found", { status: 404 })
    let relative: string
    try { relative = decodeURIComponent(url.pathname).replace(/^\/+/, "") }
    catch { return new Response("not found", { status: 404 }) }
    // 保留路径由宿主提供，应用包不能覆盖；只暴露固定的 UI 资源，不授予额外权限。
    if (relative.startsWith("__pi_host/")) {
      if (relative.startsWith(sharedCapabilityPrefix.slice(1))) {
        const asset = relative.slice(sharedCapabilityPrefix.length - 1)
        if (access?.uiInstallationId !== url.hostname || sharedCapabilitiesDirectory === undefined ||
            request.method !== "GET" || !packageInfo.sharedAssets.has(asset)) return new Response("not found", { status: 404 })
        try {
          const bytes = await readFile(path.join(sharedCapabilitiesDirectory, asset))
          return new Response(bytes, { headers: {
            "content-type": asset.endsWith(".js") ? "text/javascript; charset=utf-8" : "text/css; charset=utf-8",
            "cache-control": "no-store", "cross-origin-resource-policy": "same-origin", "x-content-type-options": "nosniff",
          } })
        } catch { return new Response("not found", { status: 404 }) }
      }
      const chatPrefix = "__pi_host/chat/v1/"
      if (relative.startsWith(chatPrefix)) {
        const asset = relative.slice(chatPrefix.length)
        if (sharedChatDirectory === undefined || request.method !== "GET" ||
            !/^[A-Za-z0-9][A-Za-z0-9._-]*\.(?:js|css)$/.test(asset) || path.basename(asset) !== asset) return new Response("not found", { status: 404 })
        try {
          const bytes = await readFile(path.join(sharedChatDirectory, asset))
          return new Response(bytes, { headers: { "content-type": asset.endsWith(".js") ? "text/javascript; charset=utf-8" : "text/css; charset=utf-8", "cache-control": "no-store", "x-content-type-options": "nosniff" } })
        } catch { return new Response("not found", { status: 404 }) }
      }
    }
    if (relative === "service/index.html") {
      const policy = access?.readOnlyInstallationId === undefined
        ? "default-src 'self'; script-src 'self'; connect-src 'self'; object-src 'none'"
        : "default-src 'self'; script-src 'self'; connect-src 'none'; frame-src 'none'; form-action 'none'; base-uri 'none'; object-src 'none'"
      return new Response('<!doctype html><script src="./index.js"></script>', {
        headers: { "content-type": "text/html; charset=utf-8", "content-security-policy": policy },
      })
    }
    const target = path.resolve(packageInfo.directory, relative)
    if (!target.startsWith(`${packageInfo.directory}${path.sep}`)) return new Response("forbidden", { status: 403 })
    try {
      const bytes = await readFile(target)
      const type = target.endsWith(".html") ? "text/html; charset=utf-8" : target.endsWith(".js") ? "text/javascript; charset=utf-8" : target.endsWith(".css") ? "text/css; charset=utf-8" : "application/octet-stream"
      return new Response(bytes, { headers: { "content-type": type, "content-security-policy": packageInfo.policy } })
    } catch {
      return new Response("not found", { status: 404 })
    }
  })
}

/**
 * 正式 Runtime Adapter：package JS 仅在两个 sandboxed WebContentsView 中加载。
 * UI view 可挂到宿主窗口；Service view 以 1px 隐藏视图运行，页面关闭后仍可继续承载后续工具 RPC。
 */
export class ElectronSubappRuntimeFactory implements SubappRuntimeFactory {
  #host: BrowserWindow
  readonly #preload: string
  readonly #appRpc?: () => SubappAppRpc
  readonly #eventBus?: () => SubappEventBusApi
  readonly #resolvePackage: (installation: SubappInstallation) => Promise<{ directory: string; manifest: SubappPackageManifest }>
  readonly #dispatcher: SubappSdkDispatcher
  readonly #onServiceCrash?: (installationId: string, message: string, runtime: SubappRuntimeHandle) => void
  readonly #onUiClose?: (installationId: string) => void

  constructor(input: { host: BrowserWindow; preload: string; resolvePackage: (installation: SubappInstallation) => Promise<{ directory: string; manifest: SubappPackageManifest }>; dispatcher: SubappSdkDispatcher; appRpc?: () => SubappAppRpc; eventBus?: () => SubappEventBusApi; onServiceCrash?: (installationId: string, message: string, runtime: SubappRuntimeHandle) => void; onUiClose?: (installationId: string) => void }) {
    this.#host = input.host
    this.#preload = input.preload
    this.#resolvePackage = input.resolvePackage
    this.#dispatcher = input.dispatcher
    this.#appRpc = input.appRpc
    this.#eventBus = input.eventBus
    this.#onServiceCrash = input.onServiceCrash
    this.#onUiClose = input.onUiClose
  }

  rebindHost(next: BrowserWindow): void {
    this.#host = next
  }

  async create(installation: SubappInstallation): Promise<SubappRuntimeHandle> {
    const { directory: packageRoot, manifest } = await this.#resolvePackage(installation)
    const externalUi = manifest.externalUi?.url
    if (externalUi !== undefined && !allowedEmbedOrigins(installation).has(normalizedOrigin(externalUi) ?? ""))
      throw new SubappPackageError("外部页面的 origin 未获 external.embed 授权。")
    return new ElectronSubappRuntime({ host: this.#host, preload: this.#preload, installation, packageRoot, dispatcher: this.#dispatcher, appRpc: this.#appRpc?.(), eventBus: this.#eventBus?.(), manifest, externalUi, allowedOrigins: externalUi === undefined ? new Set() : externalUiAllowedOrigins(externalUi, allowedEmbedRedirectOrigins(installation)), onServiceCrash: this.#onServiceCrash, onUiClose: this.#onUiClose })
  }
}

const isJobProgress = (value: unknown): value is { jobId: string; executionId: string; progress: { current: number; total?: number; message?: string } } =>
  typeof value === "object" && value !== null && typeof (value as { jobId?: unknown }).jobId === "string" && typeof (value as { executionId?: unknown }).executionId === "string" && typeof (value as { progress?: unknown }).progress === "object" && (value as { progress?: unknown }).progress !== null

const isJobResult = (value: unknown): value is { jobId: string; executionId: string; ok: boolean; message?: string } =>
  typeof value === "object" && value !== null && typeof (value as { jobId?: unknown }).jobId === "string" && typeof (value as { executionId?: unknown }).executionId === "string" && typeof (value as { ok?: unknown }).ok === "boolean"

const isToolResult = (value: unknown): value is { requestId: string; response: SubappToolRpcResponse } =>
  typeof value === "object" && value !== null && typeof (value as { requestId?: unknown }).requestId === "string"
  && typeof (value as { response?: unknown }).response === "object" && (value as { response?: unknown }).response !== null

const isSdkRequest = (value: unknown): value is SubappSdkRequest =>
  typeof value === "object" && value !== null
  && typeof (value as { operation?: unknown }).operation === "string"
  && typeof (value as { payload?: unknown }).payload === "object"
  && (value as { payload?: unknown }).payload !== null

type ServiceCallCancellation = "cancelled" | "timeout" | "runtime_unavailable"
type ActiveServiceCall = { callId: string; senderId?: number; cancel: (reason: ServiceCallCancellation) => void; done: Promise<void> }

const serviceError = (code: string, message: string): SubappServiceResult => ({ ok: false, code, message })
const readOnlyServiceOperations = new Set<SubappSdkRequest["operation"]>([
  "storage.kv.get", "storage.records.get", "storage.records.list", "storage.records.query", "storage.blobs.get",
])

class ElectronSubappRuntime implements SubappRuntimeHandle {
  readonly uiStartsOnDemand: boolean
  readonly #host: BrowserWindow
  readonly #preload: string
  readonly #installation: SubappInstallation
  readonly #packageRoot: string
  readonly #sharedAssets: ReadonlySet<string>
  readonly #dispatcher: SubappSdkDispatcher
  readonly #appRpc?: SubappAppRpc
  readonly #eventBus?: SubappEventBusApi
  readonly #interop: SubappPackageManifest["interop"]
  readonly #methods: ReadonlyMap<string, SubappServiceMethod>
  readonly #uiStorageWritesAllowed: boolean
  readonly #onServiceCrash?: (installationId: string, message: string, runtime: SubappRuntimeHandle) => void
  readonly #onUiClose?: (installationId: string) => void
  readonly #externalUi: string | undefined
  readonly #allowedOrigins: ReadonlySet<string>
  readonly #diagnostic: boolean
  readonly #diagnosticUiCalls: boolean
  #diagnosticUiServiceCalls = 0
  #diagnosticUiServiceErrors = 0
  readonly #diagnosticUiServiceFailures: SubappRuntimeDiagnosticUiServiceFailure[] = []
  #diagnosticUiClosed = false
  #releaseUiReady: () => void = () => {}
  readonly #uiReady = new Promise<void>(resolve => { this.#releaseUiReady = resolve })
  #diagnosticConsoleErrors = 0
  readonly #diagnosticConsoleLocations: { source: string; line: number }[] = []
  readonly #lifetime = new AbortController()
  #ui: WebContentsView | undefined
  #uiVisible = false
  #uiBounds: { x: number; y: number; width: number; height: number } | undefined
  #uiRecovery: Promise<void> | undefined
  #service: WebContentsView | undefined
  #stopping = false
  #activeServiceCall: ActiveServiceCall | undefined
  readonly #inflightSdk = new Set<Promise<unknown>>()
  readonly #inflightServiceSdk = new Set<Promise<unknown>>()
  #stopThemeListener: (() => void) | undefined
  #stopFrameHeaders: (() => void) | undefined
  #stopDownloadListener: (() => void) | undefined

  constructor(input: { host: BrowserWindow; preload: string; installation: SubappInstallation; packageRoot: string; dispatcher: SubappSdkDispatcher; manifest: SubappPackageManifest; appRpc?: SubappAppRpc; eventBus?: SubappEventBusApi; externalUi?: string; allowedOrigins: ReadonlySet<string>; onServiceCrash?: (installationId: string, message: string, runtime: SubappRuntimeHandle) => void; onUiClose?: (installationId: string) => void; diagnostic?: boolean; diagnosticUiCalls?: boolean }) {
    this.#host = input.host
    this.#preload = input.preload
    this.#installation = input.installation
    this.#packageRoot = input.packageRoot
    this.#dispatcher = input.dispatcher
    this.#appRpc = input.appRpc
    this.#eventBus = input.eventBus
    this.#interop = input.manifest.interop
    this.#methods = new Map((input.manifest.service.methods ?? []).map(method => [method.name, method]))
    this.#uiStorageWritesAllowed = input.manifest.formatVersion === 1 && input.diagnostic !== true
    this.#sharedAssets = new Set(resolveSharedCapabilities(input.manifest).flatMap(capability => [capability.entry, capability.stylesheet]))
    this.#onServiceCrash = input.onServiceCrash
    this.#onUiClose = input.onUiClose
    this.#externalUi = input.externalUi
    this.#allowedOrigins = input.allowedOrigins
    this.#diagnostic = input.diagnostic === true
    this.#diagnosticUiCalls = this.#diagnostic && input.diagnosticUiCalls === true
    this.uiStartsOnDemand = !this.#diagnostic && input.manifest.formatVersion >= 5 && this.#externalUi === undefined
  }

  get diagnosticConsoleErrors(): number { return this.#diagnosticConsoleErrors }
  get diagnosticConsoleLocations(): { source: string; line: number }[] { return [...this.#diagnosticConsoleLocations] }
  get diagnosticUiServiceCalls(): number { return this.#diagnosticUiServiceCalls }
  get diagnosticUiServiceErrors(): number { return this.#diagnosticUiServiceErrors }
  get diagnosticUiServiceFailures(): SubappRuntimeDiagnosticUiServiceFailure[] { return [...this.#diagnosticUiServiceFailures] }
  releaseDiagnosticUiCalls(): void { this.#releaseUiReady() }
  closeDiagnosticUiCalls(): void { this.#diagnosticUiClosed = true }

  #recordDiagnosticUiServiceFailure(payload: Record<string, unknown>, code: string): void {
    this.#diagnosticUiServiceErrors += 1
    if (this.#diagnosticUiServiceFailures.length >= 8) return
    const method = payload["method"]
    const safeMethod = typeof method === "string" && /^[a-z][a-z0-9_]{0,63}$/.test(method) ? method : undefined
    const safeCode = /^[a-z_]{1,32}$/.test(code) ? code : "runtime_unavailable"
    this.#diagnosticUiServiceFailures.push({ ...(safeMethod === undefined ? {} : { method: safeMethod }), code: safeCode })
  }

  async waitForDiagnosticUiIdle(): Promise<boolean> {
    const deadline = Date.now() + 3_000
    while (Date.now() < deadline && !this.#stopping) {
      await new Promise<void>(resolve => setTimeout(resolve, 25))
      const active = this.#activeServiceCall
      if (active === undefined) return true
      let timer: ReturnType<typeof setTimeout> | undefined
      try {
        const settled = await Promise.race([active.done.then(() => true), new Promise<false>(resolve => { timer = setTimeout(() => resolve(false), Math.max(1, deadline - Date.now())) })])
        if (!settled) return false
      } finally { if (timer !== undefined) clearTimeout(timer) }
    }
    return false
  }

  /** Fixed DOM operations only; the page stays in its sandbox and supplies no code to the host. */
  async diagnoseUiStep(step: SubappRuntimeDiagnosticUiStep): Promise<SubappRuntimeDiagnosticUiResult> {
    if (!this.#diagnosticUiCalls || this.#ui === undefined) throw new SubappPackageError("页面诊断尚未启用。")
    const contents = this.#ui.webContents
    const deadline = Date.now() + 3_000
    const code = `(() => {
      const step = ${JSON.stringify(step)};
      let node;
      try { node = document.querySelector(step.selector); } catch { return "invalid_selector"; }
      if (!node) return "missing";
      if (step.action === "exists") return "passed";
      if (step.action === "textIncludes") return (node.textContent || "").includes(step.value) ? "passed" : "missing";
      if (step.action === "fill") {
        if (!(node instanceof HTMLInputElement || node instanceof HTMLTextAreaElement) || node.disabled || node.readOnly || (node instanceof HTMLInputElement && ["file", "checkbox", "radio", "button", "submit", "reset", "hidden"].includes(node.type))) return "invalid_element";
        const proto = node instanceof HTMLInputElement ? HTMLInputElement.prototype : HTMLTextAreaElement.prototype;
        Object.getOwnPropertyDescriptor(proto, "value").set.call(node, step.value);
        node.dispatchEvent(new Event("input", { bubbles: true }));
        node.dispatchEvent(new Event("change", { bubbles: true }));
        return "passed";
      }
      if (!(node instanceof HTMLElement) || node.matches(":disabled") || (node instanceof HTMLInputElement && node.type === "file")) return "invalid_element";
      node.click();
      return "passed";
    })()`
    for (;;) {
      const remaining = deadline - Date.now()
      if (remaining <= 0 || contents.isDestroyed()) return { action: step.action, status: "failed", code: "timeout" }
      let timer: ReturnType<typeof setTimeout> | undefined
      let result: unknown
      try {
        result = await Promise.race([
          contents.executeJavaScriptInIsolatedWorld(999, [{ code }]),
          new Promise<undefined>(resolve => { timer = setTimeout(() => resolve(undefined), remaining) }),
        ])
      } catch { return { action: step.action, status: "failed", code: "runtime_unavailable" } }
      finally { if (timer !== undefined) clearTimeout(timer) }
      if (result === "passed") return { action: step.action, status: "passed" }
      if (result !== "missing") return { action: step.action, status: "failed", code: result === "invalid_selector" || result === "invalid_element" ? result : "timeout" }
      await new Promise<void>(resolve => setTimeout(resolve, Math.min(100, Math.max(1, deadline - Date.now()))))
    }
  }

  #recordDiagnosticConsole(sourceId: string, line: number): void {
    this.#diagnosticConsoleErrors = Math.min(100, this.#diagnosticConsoleErrors + 1)
    if (this.#diagnosticConsoleLocations.length >= 8 || !Number.isSafeInteger(line) || line < 1 || line > 1_000_000) return
    try {
      const url = new URL(sourceId)
      const source = url.pathname.replace(/^\/+/, "")
      if (url.protocol !== `${scheme}:` || url.hostname !== this.#installation.installationId || source.length > 180 || !/^(?:ui|service)\/[a-zA-Z0-9._/-]+$/.test(source) || source.split("/").some(part => part === ".." || part === "." || part === "")) return
      if (!this.#diagnosticConsoleLocations.some(item => item.source === source && item.line === line)) this.#diagnosticConsoleLocations.push({ source, line })
    } catch { /* 不返回页面自定义日志或外部地址。 */ }
  }

  async diagnoseCase(item: SubappRuntimeDiagnosticCase, index: number, capture?: (value: unknown) => void): Promise<SubappRuntimeDiagnosticResult["cases"][number]> {
    if (!this.#diagnostic || this.#ui === undefined) throw new SubappPackageError("运行诊断尚未启动。")
    const method = this.#methods.get(item.method)
    const missing = method?.requiredCapabilities.filter(capability => capability !== "network.fetch" && capability !== "network.directFetch" && !this.#installation.grant.capabilities.includes(capability)) ?? []
    if (missing.length > 0) return { method: item.method, status: "skipped", code: "capability_required", missingCapabilities: missing, hint: "检查 manifest 和 requiredCapabilities；临时诊断只提供所选存储、模拟网络及任务能力。" }
    const payload = { callId: String(index + 1), method: item.method, input: item.input, timeoutMs: 3_000 }
    const result = await this.#callService(payload, method?.exposure === undefined ? { ui: this.#ui } : {
      requestId: randomUUID(), signal: this.#lifetime.signal, queued: false,
      source: method.allowedCallers.includes("host") ? "host" : method.allowedCallers.includes("subapp") ? "subapp" : "agent",
    })
    if (!result.ok) {
      if (item.expectedError === result.code) return { method: item.method, status: "passed", code: result.code }
      if (item.expectedError !== undefined) return { method: item.method, status: "failed", code: result.code, hint: `预期错误码 ${item.expectedError}，实际错误码 ${result.code}。` }
      const hints: Record<string, string> = {
        undeclared: "在 manifest 中声明该方法并允许 UI 调用。",
        invalid_argument: "检查用例输入是否符合方法的 inputSchema。",
        invalid_result: "检查 Service 返回值是否符合 outputSchema 和 JSON 限制。",
        execution_failed: "检查方法注册、Service 实现及受限 SDK 请求。",
        timeout: "检查方法是否等待未完成的操作；诊断用例限时三秒。",
        denied: "检查方法授权和临时诊断支持的能力。",
        runtime_unavailable: "检查 Service 是否正常启动以及是否在调用中退出。",
      }
      return { method: item.method, status: "failed", code: result.code, ...(hints[result.code] === undefined ? {} : { hint: hints[result.code] }) }
    }
    if (item.expectedError !== undefined) return { method: item.method, status: "failed", code: "unexpected_success", hint: `预期错误码 ${item.expectedError}，但方法调用成功。` }
    const subset = Object.hasOwn(item, "expectedSubset")
    const hasExpected = Object.hasOwn(item, "expected")
    const mismatch = subset || hasExpected ? diagnosticMismatch(result.value, subset ? item.expectedSubset : item.expected, subset) : undefined
    if (mismatch !== undefined || (hasExpected && !isDeepStrictEqual(result.value, item.expected))) {
      const reasons = { value: "值或类型不同", missing_field: "缺少预期字段", extra_fields: "实际对象包含额外字段", array_length: "数组长度不同" } as const
      const location = mismatch === undefined ? "结果类型不同" : `${mismatch.path}：${reasons[mismatch.reason]}`
      return { method: item.method, status: "failed", code: "unexpected_result", hint: `${location}。检查 Service 返回结构和前置数据；时间、随机 ID 等动态字段可用 expectedSubset 省略。数组长度和顺序仍须匹配。` }
    }
    capture?.(result.value)
    return { method: item.method, status: "passed" }
  }

  async start(): Promise<void> {
    if (this.#host.isDestroyed()) throw new SubappPackageError("宿主窗口已关闭，拒绝启动 Subapp Runtime。")
    packageRoots.set(this.#installation.installationId, { directory: this.#packageRoot, policy: localContentPolicy(this.#installation), sharedAssets: this.#sharedAssets })
    const ui = this.uiStartsOnDemand ? undefined : this.#createUi()
    const servicePartition = this.#diagnostic ? this.#diagnosticServicePartition() : undefined
    const service = new WebContentsView({ webPreferences: { ...this.#webPreferences(), ...(servicePartition === undefined ? {} : { partition: servicePartition }) } })
    this.#service = service
    this.#host.contentView.addChildView(service)
    service.setBounds({ x: 0, y: 0, width: 1, height: 1 })
    this.#configureView("service", service)
    const serviceUrl = `${scheme}://${this.#installation.installationId}/service/index.html`
    if (ui !== undefined && this.#externalUi !== undefined) {
      await Promise.all([this.#loadUi(ui), service.webContents.loadURL(serviceUrl)])
    } else {
      if (ui !== undefined) await this.#loadUi(ui)
      await service.webContents.loadURL(serviceUrl)
    }
    if (this.#stopping || service.webContents.isDestroyed() || service.webContents.isCrashed()) throw new SubappPackageError("Subapp Service Runtime 启动失败。")
    serviceSenders.set(this.#installation.installationId, service.webContents)
  }

  #webPreferences(): Electron.WebPreferences {
    return { preload: this.#preload, sandbox: true, contextIsolation: true, nodeIntegration: false, webSecurity: true, backgroundThrottling: false, ...(this.#diagnostic ? { disableDialogs: true, disableWakeLocks: true, devTools: false } : {}) }
  }

  #createUi(): WebContentsView {
    if (this.#stopping || this.#host.isDestroyed()) throw new SubappPackageError("Subapp UI Runtime 已停止。")
    const embedOrigins = allowedEmbedOrigins(this.#installation)
    const redirectOrigins = allowedEmbedRedirectOrigins(this.#installation)
    const partition = `${this.#diagnostic ? "" : "persist:"}subapp-${this.#installation.installationId}`
    const isolatedSession = session.fromPartition(partition)
    installPackageProtocol(isolatedSession.protocol, { uiInstallationId: this.#installation.installationId })
    if (this.#diagnostic) restrictLocalSession(isolatedSession, this.#installation.installationId)
    isolatedSession.setPermissionRequestHandler((_contents, permission, callback) => callback(!this.#diagnostic && isClipboardPermission(permission)))
    isolatedSession.setPermissionCheckHandler((_contents, permission) => !this.#diagnostic && isClipboardPermission(permission))
    // 第三方嵌入不接管系统下载；避免意外写入用户目录或触发未知文件类型。
    const preventDownload = (event: { preventDefault(): void }): void => event.preventDefault()
    isolatedSession.on("will-download", preventDownload)
    this.#stopDownloadListener = () => isolatedSession.removeListener("will-download", preventDownload)
    // 单独持久 partition 保存第三方登录态；不混入 Host 主窗口 cookie。
    const ui = new WebContentsView({ webPreferences: { ...this.#webPreferences(), ...(this.#externalUi === undefined ? {} : { preload: undefined }), partition } })
    this.#ui = ui
    this.#host.contentView.addChildView(ui)
    ui.setBorderRadius(12)
    ui.setBounds({ x: 0, y: 0, width: 1, height: 1 })
    this.#configureView("ui", ui)
    const publishTheme = (): void => {
      if (!ui.webContents.isDestroyed()) ui.webContents.send("pi-subapp:theme", nativeTheme.shouldUseDarkColors ? "dark" : "light")
    }
    ui.webContents.on("did-finish-load", () => {
      if (this.#stopping || !this.#uiVisible || this.#uiRecovery !== undefined) return
      // Reload keeps the native view open but replaces the page's lifecycle listeners.
      ui.webContents.send("pi-subapp:lifecycle", { type: "shown" })
      publishTheme()
    })
    nativeTheme.on("updated", publishTheme)
    this.#stopThemeListener = () => nativeTheme.removeListener("updated", publishTheme)
    const embedResponseOrigins = new Set([...embedOrigins, ...redirectOrigins])
    if (embedResponseOrigins.size > 0) {
      isolatedSession.webRequest.onHeadersReceived({ urls: [...embedResponseOrigins].map(origin => `${origin}/*`) }, (details, callback) => {
        if (details.resourceType !== "subFrame") { callback({}); return }
        const headers = { ...details.responseHeaders }
        for (const key of Object.keys(headers)) {
          if (/^x-frame-options$/i.test(key)) delete headers[key]
          else if (/^content-security-policy$/i.test(key)) {
            // 只去掉嵌入限制，保留脚本、网络和其他 CSP 防护。
            const policies = headers[key]?.map(value => value.split(";").filter(directive => !/^\s*frame-ancestors(?:\s|$)/i.test(directive)).join(";").trim()).filter(Boolean)
            if (policies === undefined || policies.length === 0) delete headers[key]
            else headers[key] = policies
          }
        }
        callback({ responseHeaders: headers })
      })
      this.#stopFrameHeaders = () => { isolatedSession.webRequest.onHeadersReceived(null) }
    }
    return ui
  }

  async #loadUi(ui: WebContentsView): Promise<void> {
    const url = this.#externalUi ?? `${scheme}://${this.#installation.installationId}/ui/index.html`
    try { await ui.webContents.loadURL(url) }
    catch (error) {
      // 外部站点登录页可能主动终止首次导航，后续跳转仍可继续。
      if (this.#externalUi === undefined || !(error instanceof Error) || !/ERR_ABORTED/.test(error.message)) throw error
    }
    if (!ui.webContents.isDestroyed()) ui.webContents.send("pi-subapp:theme", nativeTheme.shouldUseDarkColors ? "dark" : "light")
  }

  #configureView(source: "ui" | "service", view: WebContentsView): void {
    if (this.#diagnostic) {
      view.webContents.setAudioMuted(true)
      view.webContents.on("console-message", details => { if (details.level === "error") this.#recordDiagnosticConsole(details.sourceId, details.lineNumber) })
    }
    const embedOrigins = allowedEmbedOrigins(this.#installation)
    const redirectOrigins = allowedEmbedRedirectOrigins(this.#installation)
    let eventDocument = new AbortController()
    sdkSenders.set(view.webContents.id, async request => {
      if (this.#stopping) throw new SubappPackageError("Subapp Runtime 正在停止。")
      if (request.operation.startsWith("events.")) {
        const bus = this.#eventBus
        if (bus === undefined || this.#externalUi !== undefined) throw new SubappPackageError("当前 Runtime 未启用互联事件。")
        if (["events.list", "events.subscribe", "events.unsubscribe"].includes(request.operation)) {
          if (source !== "ui") throw new SubappPackageError("在线事件订阅仅适用于本地 UI。")
          const owner = view.webContents.id
          const { id, filter } = request.payload
          if (request.operation === "events.unsubscribe") return bus.unsubscribe(owner, id)
          const caller = appCallerTarget(this.#installation)
          if (request.operation === "events.list") return bus.listSources(caller)
          if (!this.#uiVisible) throw new SubappPackageError("仅可见页面可以订阅事件。")
          return bus.subscribe(owner, id, filter, caller, message => view.webContents.send("pi-subapp:event", { id, message }))
        }
      }
      if (request.operation === "service.call") {
        if (this.#diagnostic && !this.#diagnosticUiCalls) return serviceError("denied", "诊断期间 UI 不自动调用 Service。")
        if (source !== "ui" || this.#externalUi !== undefined) return serviceError("denied", "仅本地 UI 可以调用 Service。")
        if (this.#diagnostic && this.#diagnosticUiClosed) { this.#recordDiagnosticUiServiceFailure(request.payload, "denied"); return serviceError("denied", "页面诊断交互阶段已结束。") }
        if (this.#diagnostic && this.#diagnosticUiServiceCalls >= RESOURCE_LIMITS.subapp.maxDiagnosticPageServiceCalls) { this.#recordDiagnosticUiServiceFailure(request.payload, "denied"); return serviceError("denied", "页面诊断的 Service 调用已达上限。") }
        if (this.#diagnostic) this.#diagnosticUiServiceCalls += 1
        if (this.#diagnostic) await this.#uiReady
        if (this.#stopping) return serviceError("runtime_unavailable", "Subapp Runtime 正在停止。")
        const requestedTimeout = request.payload["timeoutMs"]
        const timeoutMs = requestedTimeout === undefined ? 3_000 : typeof requestedTimeout === "number" && Number.isInteger(requestedTimeout) && requestedTimeout >= 1 && requestedTimeout <= 300_000 ? Math.min(requestedTimeout, 3_000) : requestedTimeout
        const result = await this.#callService(this.#diagnostic ? { ...request.payload, timeoutMs } : request.payload, { ui: view })
        if (this.#diagnostic && !result.ok) this.#recordDiagnosticUiServiceFailure(request.payload, result.code)
        return result
      }
      const job = source === "service" ? activeJobByInstallation.get(this.#installation.installationId) : undefined
      const lifetime = source === "ui" && request.operation === "events.publish"
        ? AbortSignal.any([this.#lifetime.signal, eventDocument.signal]) : this.#lifetime.signal
      const signal = job?.signal === undefined ? lifetime : AbortSignal.any([lifetime, job.signal])
      const onAiProgress = source === "ui" && request.operation === "ai.session.send" && typeof request.payload["sessionId"] === "string"
        ? (snapshot: ViewSnapshot): void => {
          if (this.#stopping || view.webContents.isDestroyed()) return
          try { view.webContents.send("pi-subapp:ai-session-event", { sessionId: request.payload["sessionId"], type: "progress", snapshot }) } catch { /* UI 已关闭。 */ }
        }
        : undefined
      const pending = this.#dispatcher.dispatch({ installation: this.#installation, source, request, uiStorageWritesAllowed: this.#uiStorageWritesAllowed, jobId: job?.jobId, occurrenceId: job?.occurrenceId, signal, ...(onAiProgress === undefined ? {} : { onAiProgress }) })
      this.#inflightSdk.add(pending)
      if (source === "service") this.#inflightServiceSdk.add(pending)
      try { return await pending } finally { this.#inflightSdk.delete(pending); this.#inflightServiceSdk.delete(pending) }
    })
    if (source === "service") {
      serviceRestarters.set(view.webContents.id, async () => await this.#restartService(view))
    } else {
      const senderId = view.webContents.id
      const cancelRpcCalls = this.#registerAppRpc(view)
      const cancelUiCall = (): void => {
        eventDocument.abort()
        eventDocument = new AbortController()
        this.#eventBus?.closeDocument(senderId)
        cancelRpcCalls?.()
        if (this.#activeServiceCall?.senderId === senderId) this.#activeServiceCall.cancel("runtime_unavailable")
      }
      uiServiceCancellers.set(senderId, callId => {
        const active = this.#activeServiceCall
        if (active?.senderId === senderId && active.callId === callId) active.cancel("cancelled")
      })
      // WebContents 可在刷新或渲染进程崩溃后复用，但旧文档的调用不能继续占用新页面的调用槽。
      view.webContents.on("did-start-navigation", details => {
        if (details.isMainFrame && !details.isSameDocument) cancelUiCall()
      })
      view.webContents.on("render-process-gone", cancelUiCall)
      view.webContents.once("destroyed", () => {
        sdkSenders.delete(senderId)
        uiServiceCancellers.delete(senderId)
        uiAppRpc.delete(senderId)
        cancelUiCall()
      })
    }
    // 顶层 externalUi 是浏览器页面，不是 iframe；只允许其声明 origin 的主框导航。
    view.webContents.setWindowOpenHandler(() => ({ action: "deny" }))
    view.webContents.on("will-navigate", event => {
      if (source !== "ui" || this.#externalUi === undefined) { event.preventDefault(); return }
      const origin = normalizedOrigin(event.url)
      if (origin === undefined || !this.#allowedOrigins.has(origin)) event.preventDefault()
    })
    view.webContents.on("will-frame-navigate", event => {
      const origin = normalizedOrigin(event.url)
      const topLevelExternalUi = event.isMainFrame && source === "ui" && this.#externalUi !== undefined
      if ((event.isMainFrame && !topLevelExternalUi) || source === "service" || origin === undefined || (topLevelExternalUi ? !this.#allowedOrigins.has(origin) : (!embedOrigins.has(origin) && !redirectOrigins.has(origin)))) event.preventDefault()
    })
    view.webContents.on("will-redirect", event => {
      const origin = normalizedOrigin(event.url)
      const topLevelExternalUi = event.isMainFrame && source === "ui" && this.#externalUi !== undefined
      if ((event.isMainFrame && !topLevelExternalUi) || source === "service" || origin === undefined || (topLevelExternalUi ? !this.#allowedOrigins.has(origin) : (!embedOrigins.has(origin) && !redirectOrigins.has(origin)))) event.preventDefault()
    })
    view.webContents.on("will-attach-webview", event => event.preventDefault())
    if (source === "ui") view.webContents.on("before-input-event", (event, input) => {
      if (input.type !== "keyDown") return
      if (input.key === "Escape") { event.preventDefault(); this.#onUiClose?.(this.#installation.installationId); return }
    })
    if (source === "service") view.webContents.once("render-process-gone", (_event, details) => {
      if (!this.#stopping && this.#service === view) this.#onServiceCrash?.(this.#installation.installationId, `Service Runtime 崩溃：${details.reason}`, this)
    })
  }

  #registerAppRpc(view: WebContentsView): (() => void) | undefined {
    const router = this.#appRpc
    if (router === undefined || (this.#interop?.requests?.length ?? 0) === 0 || this.#externalUi !== undefined || this.#diagnostic) return undefined
    const caller = appCallerTarget(this.#installation)
    const pending = new Map<string, AbortController>()
    uiAppRpc.set(view.webContents.id, {
      url: `${scheme}://${caller.installationId}/ui/index.html`,
      dispatch: async command => {
        if (this.#stopping) throw new SubappPackageError("Subapp Runtime 正在停止。")
        const { action, callId, jobId, request } = command
        if (action === "list") return await router.list(undefined, caller)
        if (action === "data.list" && (command["installationId"] === undefined || isAppInstallationId(command["installationId"])))
          return await router.listData(command["installationId"], caller)
        if (action === "job" && isAppJobId(jobId)) return await router.jobStatus(jobId, caller)
        if (action === "cancelJob" && isAppJobId(jobId)) return await router.cancelJob(jobId, caller)
        if (typeof callId !== "string" || !/^[0-9]{1,20}$/.test(callId)) throw new SubappPackageError("应用调用标识无效。")
        if (action === "cancel") { pending.get(callId)?.abort(); return }
        const rpc = action === "call" && isAppCall(request) ? request : undefined
        const data = action === "data.call" ? readDataCall(command["operation"], request) : undefined
        if (rpc === undefined && data === undefined) return { requestId: randomUUID(), ...serviceError("invalid_argument", "应用调用参数无效。") }
        if (pending.size >= RESOURCE_LIMITS.subapp.maxServiceConcurrentSdkCalls || pending.has(callId)) return { requestId: randomUUID(), ...serviceError("busy", "此应用的并发调用已达上限。") }
        const controller = new AbortController()
        pending.set(callId, controller)
        const signal = AbortSignal.any([controller.signal, this.#lifetime.signal])
        try { return data === undefined ? await router.call(rpc!, signal, caller) : await router.callData(data, signal, caller) }
        finally { if (pending.get(callId) === controller) pending.delete(callId) }
      },
    })
    return () => {
      for (const controller of pending.values()) controller.abort()
      pending.clear()
    }
  }

  interop(): SubappPackageManifest["interop"] { return this.#interop }

  publicMethods(): readonly SubappServiceMethod[] {
    return [...this.#methods.values()].filter(method => method.exposure !== undefined)
  }

  async callPublicMethod(request: SubappAppCall, requestId: string, signal: AbortSignal, source: SubappAppCallSource, queued: boolean): Promise<SubappServiceResult> {
    if (request.packageHash !== this.#installation.packageHash || this.#methods.get(request.method)?.exposure?.apiVersion !== request.apiVersion)
      return serviceError("undeclared", "应用版本或公开方法已变更。")
    if (queued) await this.#waitForService(signal)
    return await this.#callService({ method: request.method, input: request.input, timeoutMs: request.timeoutMs }, { requestId, signal, source, queued })
  }

  async callDataOperation(target: SubappDataOperationTarget, input: unknown, timeoutMs: number | undefined, requestId: string, signal: AbortSignal, source: SubappAppCallSource): Promise<SubappServiceResult> {
    const operation = this.#interop?.resources?.find(resource => resource.name === target.resource && resource.apiVersion === target.apiVersion)
      ?.operations.find(operation => operation.operation === target.operation)
    if (target.packageHash !== this.#installation.packageHash || operation === undefined)
      return serviceError("undeclared", "应用版本或数据操作已变更。")
    return await this.#callService({ method: operation.handler, input, timeoutMs }, { requestId, signal, source, queued: false, data: operation })
  }

  async callEvent(target: SubappAppCallerTarget, message: SubappEventMessage, requestId: string, signal: AbortSignal): Promise<SubappServiceResult> {
    const background = this.#interop?.events?.subscriptions?.find(subscription => subscription.packageId === message.publisherPackageId &&
      subscription.name === message.name && subscription.apiVersion === message.apiVersion)?.background
    if (!sameAppCaller(target, appCallerTarget(this.#installation)) || background === undefined)
      return serviceError("undeclared", "应用版本或后台事件声明已变更。")
    await this.#waitForService(signal)
    return await this.#callService({ method: background.handler, input: message, timeoutMs: 30_000 },
      { requestId, signal, source: "subapp", queued: true, background })
  }

  async #waitForService(signal: AbortSignal): Promise<void> {
    let abort!: () => void
    const interrupted = new Promise<void>(resolve => { abort = resolve })
    signal.addEventListener("abort", abort, { once: true })
    try {
      while (this.#activeServiceCall !== undefined && !signal.aborted && !this.#stopping)
        await Promise.race([this.#activeServiceCall.done, interrupted])
    } finally { signal.removeEventListener("abort", abort) }
  }

  async #callService(payload: Record<string, unknown>, caller: { ui: WebContentsView } | { requestId: string; signal: AbortSignal; source: SubappAppCallSource; queued: boolean; data?: SubappDataOperationManifest; background?: SubappEventSubscription["background"] }): Promise<SubappServiceResult> {
    const { method, input, timeoutMs, aiProgress } = payload
    const ui = "ui" in caller ? caller.ui : undefined
    const hostCall = "requestId" in caller ? caller : undefined
    const callId = hostCall?.requestId ?? payload["callId"]
    if (typeof callId !== "string" || (ui !== undefined && !/^[0-9]{1,20}$/.test(callId)) || typeof method !== "string") return serviceError("invalid_argument", "Service 调用参数无效。")
    if (this.#stopping || this.#host.isDestroyed()) return serviceError("runtime_unavailable", "Service Runtime 已停止。")
    if (hostCall?.signal.aborted) return serviceError("cancelled", "Service 调用已取消。")
    const data = hostCall?.data
    const background = hostCall?.background
    const declaration: Omit<SubappServiceMethod, "name"> | undefined = background !== undefined ? {
      allowedCallers: ["subapp"], requiredCapabilities: ["storage.records"], inputSchema: { type: "object" }, outputSchema: { type: "null" },
    } : data === undefined ? this.#methods.get(method) : { ...data, inputSchema: dataServiceInput(data) }
    if (declaration === undefined || !declaration.allowedCallers.includes(hostCall?.source ?? "ui")) return serviceError("undeclared", "Service 方法未声明或未向调用方公开。")
    if (aiProgress !== undefined && (ui === undefined || aiProgress !== true || !this.#installation.grant.capabilities.includes("ai.run"))) return serviceError("invalid_argument", "AI 进度仅可用于已继承 ai.run 权限的 Service 方法。")
    const maxTimeout = hostCall?.queued === true || declaration.requiredCapabilities.includes("ai.run") || this.#installation.grant.capabilities.includes("ai.run") ? RESOURCE_LIMITS.subapp.serviceMaxTimeoutMs : RESOURCE_LIMITS.subapp.serviceDefaultTimeoutMs
    if (timeoutMs !== undefined && (!Number.isInteger(timeoutMs) || typeof timeoutMs !== "number" || timeoutMs < 1 || timeoutMs > maxTimeout)) return serviceError("invalid_argument", `Service 调用超时必须为 1 至 ${maxTimeout} 毫秒。`)
    if (!isServiceJson(input) || !matchesServiceSchema(input, declaration.inputSchema)) return serviceError("invalid_argument", "Service 方法输入不符合声明。")
    if (declaration.requiredCapabilities.some(capability => capability !== "network.fetch" && capability !== "network.directFetch" && !this.#installation.grant.capabilities.includes(capability))) return serviceError("denied", "Service 方法所需能力未获授权。")
    if (this.#activeServiceCall !== undefined) return serviceError("busy", "该应用已有 Service 调用正在执行。")

    let finish!: () => void
    const done = new Promise<void>(resolve => { finish = resolve })
    let interrupt!: (reason: ServiceCallCancellation) => void
    const interrupted = new Promise<ServiceCallCancellation>(resolve => { interrupt = resolve })
    let cancellation: ServiceCallCancellation | undefined
    let view: WebContentsView | undefined
    let requestId: string | undefined
    let reply: Promise<{ ok: boolean; value?: unknown }> | undefined
    const pendingSdk = new Set<Promise<unknown>>()
    const controller = new AbortController()
    const record: ActiveServiceCall = {
      callId, ...(ui === undefined ? {} : { senderId: ui.webContents.id }), done,
      cancel: reason => {
        if (cancellation !== undefined) return
        cancellation = reason
        controller.abort()
        if (view !== undefined) {
          sdkSenders.delete(view.webContents.id)
          if (requestId !== undefined && !view.webContents.isDestroyed()) {
            try { view.webContents.send("pi-subapp:service-cancel", { requestId }) } catch { /* Service 已退出。 */ }
          }
        }
        interrupt(reason)
      },
    }
    this.#activeServiceCall = record
    const abort = (): void => record.cancel("cancelled")
    hostCall?.signal.addEventListener("abort", abort, { once: true })
    const timer = setTimeout(() => record.cancel("timeout"), typeof timeoutMs === "number" ? timeoutMs : hostCall?.queued === true ? maxTimeout : RESOURCE_LIMITS.subapp.serviceDefaultTimeoutMs)
    try {
      // 与常驻 Service 使用不同的内存 Session；销毁本次调用不应影响 Job 或 Tool。
      const partition = `subapp-${hostCall === undefined ? "rpc" : "host-rpc"}-${this.#installation.installationId}`
      const rpcSession = session.fromPartition(partition)
      installPackageProtocol(rpcSession.protocol, hostCall === undefined ? undefined : { readOnlyInstallationId: this.#installation.installationId })
      if (this.#diagnostic || hostCall !== undefined) restrictLocalSession(rpcSession, this.#installation.installationId)
      else {
        rpcSession.setPermissionRequestHandler((_contents, permission, callback) => callback(isClipboardPermission(permission)))
        rpcSession.setPermissionCheckHandler((_contents, permission) => isClipboardPermission(permission))
      }
      view = new WebContentsView({ webPreferences: { ...this.#webPreferences(), partition, ...(hostCall === undefined ? {} : { disableDialogs: true, disableWakeLocks: true, devTools: false }) } })
      if (this.#diagnostic) {
        view.webContents.setAudioMuted(true)
        view.webContents.on("console-message", details => { if (details.level === "error") this.#recordDiagnosticConsole(details.sourceId, details.lineNumber) })
      }
      this.#host.contentView.addChildView(view)
      view.setBounds({ x: 0, y: 0, width: 1, height: 1 })
      const contents = view.webContents
      // SubApp 默认继承主应用权限：Service 调用期间不按单个方法的 requiredCapabilities 裁剪宿主能力。
      const installation = this.#installation
      // 公开写方法与数据写操作共用同一条记录写入边界。
      const writeCollection = data?.writeCollection ?? declaration.exposure?.writeCollection
      sdkSenders.set(contents.id, async request => {
        if (cancellation !== undefined || this.#stopping || request.operation === "service.call") throw new SubappPackageError("Service 调用已结束。")
        if (background !== undefined && !(
          (request.operation === "storage.records.get" && request.payload["collection"] === background.collection) ||
          (request.operation === "storage.records.conditionalBatch" && isDataRecordWrite(request, background.collection))
        )) throw new SubappPackageError("后台事件只能读取和条件写入已声明的记录集合。")
        if (hostCall !== undefined && background === undefined && !readOnlyServiceOperations.has(request.operation) && !isDataRecordWrite(request, writeCollection))
          throw new SubappPackageError("此公开操作未获准执行该存储操作。")
        const onAiProgress = ui === undefined || aiProgress !== true || request.operation !== "ai.session.send" ? undefined : (snapshot: ViewSnapshot): void => {
          if (cancellation !== undefined || this.#activeServiceCall !== record || ui.webContents.isDestroyed() || !isServiceJson(snapshot)) return
          try { ui.webContents.send("pi-subapp:ai-progress", { callId, snapshot }) } catch { /* UI 已关闭。 */ }
        }
        const pending = this.#dispatcher.dispatch({ installation, source: "service", request, uiStorageWritesAllowed: this.#uiStorageWritesAllowed, signal: controller.signal, onAiProgress })
        pendingSdk.add(pending)
        this.#inflightSdk.add(pending)
        try { return await pending } finally { pendingSdk.delete(pending); this.#inflightSdk.delete(pending) }
      })
      contents.setWindowOpenHandler(() => ({ action: "deny" }))
      contents.on("will-navigate", event => event.preventDefault())
      contents.on("will-frame-navigate", event => event.preventDefault())
      contents.on("will-redirect", event => event.preventDefault())
      contents.on("will-attach-webview", event => event.preventDefault())
      contents.once("render-process-gone", () => record.cancel("runtime_unavailable"))
      const loaded = contents.loadURL(`${scheme}://${this.#installation.installationId}/service/index.html`).then(() => "loaded" as const)
      if (await Promise.race([loaded, interrupted]) !== "loaded") return serviceError(cancellation ?? "runtime_unavailable", "Service 调用未完成。")
      if (cancellation !== undefined) return serviceError(cancellation, "Service 调用未完成。")
      requestId = hostCall?.requestId ?? randomUUID()
      reply = new Promise(resolve => { pendingServiceCalls.set(requestId!, { senderId: contents.id, resolve }) })
      contents.send("pi-subapp:service-request", { requestId, method, input })
      const outcome = await Promise.race([reply, interrupted])
      if (typeof outcome === "string" || cancellation !== undefined) {
        await Promise.race([reply, new Promise<void>(resolve => setTimeout(resolve, jobCancellationGraceMs))])
        return serviceError(cancellation ?? "runtime_unavailable", "Service 调用未完成。")
      }
      // handler 返回后禁止再发起 Broker 请求；已经进入 Broker 的操作仍须先收敛。
      sdkSenders.delete(contents.id)
      await Promise.race([Promise.allSettled([...pendingSdk]), interrupted])
      if (cancellation !== undefined) return serviceError(cancellation, "Service 调用未完成。")
      if (!outcome.ok) return serviceError("execution_failed", "Service 方法执行失败或未注册。")
      if (!isServiceJson(outcome.value) || !matchesServiceSchema(outcome.value, declaration.outputSchema)) return serviceError("invalid_result", "Service 方法输出不符合声明。")
      return { ok: true, value: outcome.value }
    } catch {
      return serviceError(cancellation ?? "runtime_unavailable", "Service Runtime 不可用。")
    } finally {
      clearTimeout(timer)
      hostCall?.signal.removeEventListener("abort", abort)
      if (requestId !== undefined) pendingServiceCalls.delete(requestId)
      if (view !== undefined) {
        sdkSenders.delete(view.webContents.id)
        if (!view.webContents.isDestroyed()) view.webContents.close()
        if (!this.#host.isDestroyed()) { try { this.#host.contentView.removeChildView(view) } catch { /* 宿主正在销毁。 */ } }
      }
      await Promise.allSettled([...pendingSdk])
      if (this.#activeServiceCall === record) this.#activeServiceCall = undefined
      finish()
    }
  }

  async #restartService(previous: WebContentsView): Promise<void> {
    if (this.#stopping || this.#service !== previous) return
    this.#service = undefined
    this.#detachService(previous)
    // 已经进入 Broker 的操作必须先收敛，终态不能承诺撤回其外部副作用。
    await Promise.allSettled([...this.#inflightServiceSdk])
    if (this.#stopping || this.#host.isDestroyed()) return
    const partition = this.#diagnostic ? this.#diagnosticServicePartition() : undefined
    const view = new WebContentsView({ webPreferences: { preload: this.#preload, sandbox: true, contextIsolation: true, nodeIntegration: false, webSecurity: true, backgroundThrottling: false, ...(this.#diagnostic ? { partition, disableDialogs: true, disableWakeLocks: true, devTools: false } : {}) } })
    this.#service = view
    this.#host.contentView.addChildView(view)
    view.setBounds({ x: 0, y: 0, width: 1, height: 1 })
    this.#configureView("service", view)
    try {
      await view.webContents.loadURL(`${scheme}://${this.#installation.installationId}/service/index.html`)
      if (!this.#stopping && this.#service === view) serviceSenders.set(this.#installation.installationId, view.webContents)
    }
    catch (error) {
      if (!this.#stopping) this.#onServiceCrash?.(this.#installation.installationId, "取消后重建 Service Runtime 失败。", this)
      throw error
    }
  }

  #diagnosticServicePartition(): string {
    const partition = `subapp-diagnostic-service-${this.#installation.installationId}`
    const isolatedSession = session.fromPartition(partition)
    installPackageProtocol(isolatedSession.protocol)
    restrictLocalSession(isolatedSession, this.#installation.installationId)
    return partition
  }

  #detachService(view: WebContentsView): void {
    const contents = view.webContents
    sdkSenders.delete(contents.id)
    serviceRestarters.delete(contents.id)
    if (serviceSenders.get(this.#installation.installationId)?.id === contents.id) serviceSenders.delete(this.#installation.installationId)
    for (const [jobId, pending] of pendingJobs) if (pending.installationId === this.#installation.installationId) { pendingJobs.delete(jobId); pending.reject(new Error("Subapp Service Runtime 已停止。")) }
    for (const [requestId, pending] of pendingToolCalls) if (pending.installationId === this.#installation.installationId) { pendingToolCalls.delete(requestId); pending.resolve({ ok: false, code: "runtime_unavailable", message: "Subapp Service Runtime 已停止。" }) }
    if (!contents.isDestroyed()) contents.close()
    if (!this.#host.isDestroyed()) {
      try { this.#host.contentView.removeChildView(view) } catch { /* 宿主可能正在销毁。 */ }
    }
  }

  setUiVisible(visible: boolean, bounds?: { x: number; y: number; width: number; height: number }): void | Promise<void> {
    if (this.#ui === undefined && this.uiStartsOnDemand) {
      if (!visible) return
      return this.#loadUi(this.#createUi()).then(async () => await this.setUiVisible(true, bounds))
    }
    try {
      if (this.#ui === undefined || this.#ui.webContents.isDestroyed()) throw new SubappPackageError("Subapp UI Runtime 未运行。")
      this.#uiVisible = visible
      if (!visible) this.#eventBus?.closeDocument(this.#ui.webContents.id)
      if (visible && bounds !== undefined) this.#uiBounds = bounds
      if (this.#uiRecovery !== undefined) {
        if (visible) return this.#uiRecovery
        this.#ui.setBounds({ x: 0, y: 0, width: 1, height: 1 })
        this.#ui.webContents.setAudioMuted(true)
        return
      }
      if (this.#ui.webContents.isCrashed()) {
        if (!visible) {
          this.#ui.setBounds({ x: 0, y: 0, width: 1, height: 1 })
          this.#ui.webContents.setAudioMuted(true)
          return
        }
        // 只恢复 UI；重新创建整个 Runtime 会中断独立的 Service 和后台任务。
        const view = this.#ui
        const previousUrl = view.webContents.getURL()
        const origin = normalizedOrigin(previousUrl)
        const url = this.#externalUi === undefined
          ? `${scheme}://${this.#installation.installationId}/ui/index.html`
          : origin !== undefined && this.#allowedOrigins.has(origin) ? previousUrl : this.#externalUi
        const recovery = view.webContents.loadURL(url).then(async () => {
          if (this.#stopping || this.#ui !== view || view.webContents.isDestroyed() || view.webContents.isCrashed()) throw new SubappPackageError("Subapp UI Runtime 恢复失败。")
          this.#uiRecovery = undefined
          await this.setUiVisible(this.#uiVisible, this.#uiBounds)
          view.webContents.send("pi-subapp:theme", nativeTheme.shouldUseDarkColors ? "dark" : "light")
        })
        this.#uiRecovery = recovery
        return recovery.finally(() => { if (this.#uiRecovery === recovery) this.#uiRecovery = undefined })
      }
      this.#ui.setBounds(visible && bounds !== undefined ? bounds : { x: 0, y: 0, width: 1, height: 1 })
      this.#ui.webContents.setAudioMuted(!visible)
      this.#ui.webContents.send("pi-subapp:lifecycle", { type: visible ? "shown" : "hidden" })
    } catch (error) {
      // 不把 Electron 的 "Object has been destroyed" 泄漏给用户；交给 RuntimeManager 重建。
      if (error instanceof Error && /destroyed/i.test(error.message)) throw new SubappPackageError("Subapp UI Runtime 已失效，正在重建。")
      throw error
    }
  }

  async reloadUi(): Promise<void> {
    if (this.#ui === undefined || this.#ui.webContents.isDestroyed()) return
    if (this.#ui.webContents.isCrashed()) {
      await this.setUiVisible(this.#uiVisible, this.#ui.getBounds())
      return
    }
    this.#ui.webContents.reload()
  }

  async stop(): Promise<void> {
    this.#stopping = true
    this.#releaseUiReady()
    this.#lifetime.abort()
    const serviceCall = this.#activeServiceCall
    serviceCall?.cancel("runtime_unavailable")
    this.#stopThemeListener?.()
    this.#stopThemeListener = undefined
    this.#stopFrameHeaders?.()
    this.#stopFrameHeaders = undefined
    this.#stopDownloadListener?.()
    this.#stopDownloadListener = undefined
    for (const view of [this.#ui, this.#service]) {
      if (view !== undefined && !view.webContents.isDestroyed()) {
        sdkSenders.delete(view.webContents.id)
        uiServiceCancellers.delete(view.webContents.id)
        uiAppRpc.delete(view.webContents.id)
      }
      if (view !== undefined && view === this.#service) {
        this.#detachService(view)
        continue
      }
      if (view !== undefined && !view.webContents.isDestroyed()) view.webContents.close()
      if (view !== undefined && !this.#host.isDestroyed()) {
        try {
          this.#host.contentView.removeChildView(view)
        } catch {
          // 宿主已进入销毁流程时 contentView 也会失效；视图随后由 Electron 一并清理。
        }
      }
    }
    this.#ui = undefined
    this.#service = undefined
    packageRoots.delete(this.#installation.installationId)
    await serviceCall?.done
    // 已发出的 Broker 操作可能仍有副作用；在撤权、升级或卸载返回前等待其收敛。
    await Promise.allSettled([...this.#inflightSdk])
  }
}
