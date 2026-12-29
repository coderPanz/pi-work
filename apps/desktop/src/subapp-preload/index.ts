import { contextBridge, ipcRenderer } from "electron"

import type { SubappAiSessionConfigureInput, SubappAiSessionEvent, SubappAiSessionHistory, SubappAiSessionInfo, SubappAiSessionOpenInput, SubappAiSessionSendInput, SubappAiSessionSendResult, SubappAppCall, SubappAppCallResult, SubappAppJobStatus, SubappAppMethod, SubappEventMessage, SubappEventSource, SubappEventTopic, SubappEventTransactionResult, SubappToolContext } from "@pi/shared-types"
import type { SubappConditionalBatchResult, SubappDataCall, SubappDataClient, SubappDataOperationName, SubappDataResult, SubappJobStatus, SubappKnowledgeClient, SubappRecordCondition, SubappRecordEventTransactionResult, SubappRecordMutation, SubappRecordPage, SubappRecordQuery, SubappRecordTransactionAction, SubappRecordTransactionResult, SubappSdkOperation, SubappStorageEventTransactionResult, SubappStorageTransactionAction, SubappStorageTransactionCondition, SubappStorageTransactionResult, SubappTransactionalEvent, ViewSnapshot } from "@pi/shared-types"

import { runCallbackTransaction, runCallbackTransactionAndEmit } from "./callback-transaction.ts"
import { createPreloadUuid } from "../preload/uuid.ts"

/** 仅此处可见 ipcRenderer；Subapp bundle 只能调用固定、版本化 SDK。 */
const invoke = async <T>(operation: SubappSdkOperation, payload: Record<string, unknown>): Promise<T> =>
  await ipcRenderer.invoke("pi-subapp:sdk", { operation, payload }) as T

type ToolHandler = (args: unknown, context: SubappToolContext) => Promise<{ output: string; structuredOutput: unknown }> | { output: string; structuredOutput: unknown }
type JobHandler = (input: Record<string, unknown>, job: { id: string; occurrenceId: string; reportProgress: (progress: { current: number; total?: number; message?: string }) => Promise<void>; isCancelled: () => boolean; onCancel: (listener: () => void) => () => void }) => Promise<void> | void
type ServiceHandler = (input: unknown, context: { isCancelled: () => boolean; onCancel: (listener: () => void) => () => void }) => Promise<unknown> | unknown
const toolHandlers = new Map<string, ToolHandler>()
const activeToolCalls = new Map<string, { cancelled: boolean; listeners: Set<() => void> }>()
ipcRenderer.on("pi-subapp:tool-cancel", (_event, request: { requestId: string }) => {
  const state = activeToolCalls.get(request.requestId)
  if (state === undefined || state.cancelled) return
  state.cancelled = true
  for (const listener of state.listeners) { try { listener() } catch { /* 单个回调不能阻止其他回调。 */ } }
  state.listeners.clear()
})
ipcRenderer.on("pi-subapp:tool-request", (_event, request: { requestId: string; toolName: string; args: unknown; runId?: string; sessionName?: string; profile?: string; conversationId?: string; toolContext?: unknown }) => {
  const handler = toolHandlers.get(request.toolName)
  const state = { cancelled: false, listeners: new Set<() => void>() }
  activeToolCalls.set(request.requestId, state)
  const context: SubappToolContext = {
    runId: typeof request.runId === "string" ? request.runId : request.requestId,
    sessionName: typeof request.sessionName === "string" ? request.sessionName : "",
    profile: typeof request.profile === "string" ? request.profile : "",
    ...(typeof request.conversationId === "string" ? { conversationId: request.conversationId } : {}),
    ...(request.toolContext === undefined ? {} : { toolContext: request.toolContext }),
    isCancelled: (): boolean => state.cancelled,
    onCancel: (listener: () => void): (() => void) => {
      if (state.cancelled) { listener(); return () => {} }
      state.listeners.add(listener)
      return () => { state.listeners.delete(listener) }
    },
  }
  void Promise.resolve().then(async () => await handler?.(request.args, context)).then(
    result => ipcRenderer.invoke("pi-subapp:tool-result", { requestId: request.requestId, response: result === undefined ? { ok: false, code: "failed", message: "Subapp 未注册该 Tool。" } : { ok: true, ...result } }),
    error => ipcRenderer.invoke("pi-subapp:tool-result", { requestId: request.requestId, response: { ok: false, code: "failed", message: error instanceof Error ? error.message : "Subapp Tool 执行失败。" } }),
  ).catch(() => {}).finally(() => { activeToolCalls.delete(request.requestId); state.listeners.clear() })
})
const jobHandlers = new Map<string, JobHandler>()
const activeJobs = new Map<string, { cancelled: boolean; listeners: Set<() => void> }>()
ipcRenderer.on("pi-subapp:job-cancel", (_event, request: { jobId: string; executionId: string }) => {
  const state = activeJobs.get(request.executionId)
  if (state === undefined || state.cancelled) return
  state.cancelled = true
  for (const listener of state.listeners) { try { listener() } catch { /* 单个回调不能阻止其他回调。 */ } }
  state.listeners.clear()
})
ipcRenderer.on("pi-subapp:job-request", (_event, request: { jobId: string; executionId: string; occurrenceId?: string; input: Record<string, unknown> }) => {
  const handler = jobHandlers.get("default")
  const state = { cancelled: false, listeners: new Set<() => void>() }
  activeJobs.set(request.executionId, state)
  const job = {
    id: request.jobId,
    occurrenceId: request.occurrenceId ?? request.jobId,
    reportProgress: async (progress: { current: number; total?: number; message?: string }): Promise<void> => await ipcRenderer.invoke("pi-subapp:job-progress", { jobId: request.jobId, executionId: request.executionId, progress }),
    isCancelled: (): boolean => state.cancelled,
    onCancel: (listener: () => void): (() => void) => {
      if (state.cancelled) { listener(); return () => {} }
      state.listeners.add(listener)
      return () => { state.listeners.delete(listener) }
    },
  }
  void Promise.resolve().then(async () => await handler?.(request.input, job)).then(
    () => ipcRenderer.invoke("pi-subapp:job-result", { jobId: request.jobId, executionId: request.executionId, ok: handler !== undefined }),
    error => ipcRenderer.invoke("pi-subapp:job-result", { jobId: request.jobId, executionId: request.executionId, ok: false, message: error instanceof Error ? error.message : "Subapp Job 执行失败。" }),
  ).catch(() => {}).finally(() => { activeJobs.delete(request.executionId); state.listeners.clear() })
})

const serviceHandlers = new Map<string, ServiceHandler>()
const activeServiceCalls = new Map<string, { cancelled: boolean; listeners: Set<() => void> }>()
ipcRenderer.on("pi-subapp:service-cancel", (_event, request: { requestId: string }) => {
  const state = activeServiceCalls.get(request.requestId)
  if (state === undefined || state.cancelled) return
  state.cancelled = true
  for (const listener of state.listeners) { try { listener() } catch { /* 单个回调不能阻止其他回调。 */ } }
  state.listeners.clear()
})
ipcRenderer.on("pi-subapp:service-request", (_event, request: { requestId: string; method: string; input: unknown }) => {
  const handler = serviceHandlers.get(request.method)
  const state = { cancelled: false, listeners: new Set<() => void>() }
  activeServiceCalls.set(request.requestId, state)
  const context = {
    isCancelled: (): boolean => state.cancelled,
    onCancel: (listener: () => void): (() => void) => {
      if (state.cancelled) { listener(); return () => {} }
      state.listeners.add(listener)
      return () => { state.listeners.delete(listener) }
    },
  }
  void Promise.resolve().then(async () => {
    if (handler === undefined) return await ipcRenderer.invoke("pi-subapp:service-result", { requestId: request.requestId, ok: false, message: "Service 未注册该方法。" })
    const value = await handler(request.input, context)
    return await ipcRenderer.invoke("pi-subapp:service-result", { requestId: request.requestId, ok: true, value })
  }).catch(async () => await ipcRenderer.invoke("pi-subapp:service-result", { requestId: request.requestId, ok: false, message: "Service 方法执行失败。" }).catch(() => {}))
    .finally(() => { activeServiceCalls.delete(request.requestId); state.listeners.clear() })
})

// 拖放可携带本机 File 内容；没有显式 Host capability 的 Subapp 一律不能接收它。
for (const type of ["dragenter", "dragover", "drop"] as const)
  window.addEventListener(type, event => { event.preventDefault(); event.stopImmediatePropagation() }, true)

const lifecycleListeners = new Set<(event: { type: "shown" | "hidden" }) => void>()
const themeListeners = new Set<(theme: "light" | "dark") => void>()
const aiProgressListeners = new Map<string, (snapshot: ViewSnapshot) => void>()
const aiSessionEventListeners = new Map<string, Set<(event: SubappAiSessionEvent) => void>>()
const emitAiSessionEvent = (sessionId: string, event: SubappAiSessionEvent): void => {
  for (const listener of aiSessionEventListeners.get(sessionId) ?? []) {
    try { listener(event) } catch { /* 应用回调不能中断 IPC。 */ }
  }
}
ipcRenderer.on("pi-subapp:ai-progress", (_event, value: { callId?: unknown; snapshot?: ViewSnapshot }) => {
  if (typeof value?.callId !== "string" || value.snapshot === undefined) return
  try { aiProgressListeners.get(value.callId)?.(value.snapshot) } catch { /* 应用回调不能中断 IPC。 */ }
})
ipcRenderer.on("pi-subapp:ai-session-event", (_event, value: unknown) => {
  if (typeof value !== "object" || value === null) return
  const event = value as { sessionId?: unknown; type?: unknown; snapshot?: unknown }
  if (typeof event.sessionId !== "string" || event.type !== "progress" || event.snapshot === undefined) return
  for (const listener of aiSessionEventListeners.get(event.sessionId) ?? []) {
    try { listener(event as SubappAiSessionEvent) } catch { /* 应用回调不能中断 IPC。 */ }
  }
})
ipcRenderer.on("pi-subapp:lifecycle", (_event, value: unknown) => {
  if (typeof value !== "object" || value === null || ((value as { type?: unknown }).type !== "shown" && (value as { type?: unknown }).type !== "hidden")) return
  for (const listener of lifecycleListeners) listener(value as { type: "shown" | "hidden" })
})
ipcRenderer.on("pi-subapp:theme", (_event, value: unknown) => {
  if (value !== "light" && value !== "dark") return
  for (const listener of themeListeners) listener(value)
})
const eventSubscriptions = new Map<string, (message: SubappEventMessage) => void>()
ipcRenderer.on("pi-subapp:event", (_event, value: unknown) => {
  if (typeof value !== "object" || value === null || typeof (value as { id?: unknown }).id !== "string") return
  const { id, message } = value as { id: string; message?: SubappEventMessage }
  if (message === undefined) {
    eventSubscriptions.delete(id)
    return
  }
  const listener = eventSubscriptions.get(id)
  if (listener === undefined) return
  try { listener(message) } catch { /* 应用回调不能中断 IPC。 */ }
})

const features = new Set(["storage.kv", "storage.kv.delete", "storage.transaction", "storage.transactionAndEmit", "storage.transaction.callback", "storage.transaction.callback.query", "storage.transaction.callback.emit", "storage.records", "storage.records.get", "storage.records.query", "storage.records.query.numeric-range", "storage.records.batch", "storage.records.conditionalBatch", "storage.records.transaction", "storage.records.transactionAndEmit", "storage.records.models", "storage.records.models.indexes", "storage.blobs", "workspace", "workspace.files", "workspace.project", "workspace.project.intelligence", "network.fetch", "browser.open", "knowledge.query", "knowledge.write", "knowledge.organize", "system.lifecycle", "system.theme", "tools", "jobs", "jobs.manage", "jobs.schedule", "jobs.scheduleRecurring", "jobs.emitEvent", "jobs.idempotency", "jobs.list", "jobs.delete", "ai.models", "ai.session", "ai.session.open", "ai.session.configure", "ai.session.get", "ai.session.send", "ai.session.abort", "ai.session.history", "ai.session.close", "ai.session.events", "ai.session.permissionMode", "connectors", "connectors.list", "connectors.invoke", "service.call", "service.call.aiProgress", "service.call.aiLong", "events", "events.publish", "events.transactionRecords", "events.list", "events.subscribe"])
let nextServiceCall = 0
let nextAppCall = 0
features.add("app.rpc")
features.add("app.data")
const invokeAppRpc = async <T>(command: Record<string, unknown>): Promise<T> =>
  await ipcRenderer.invoke("pi-subapp:app-rpc", command) as T
const invokeData = async <Value>(operation: SubappDataOperationName, request: SubappDataCall): Promise<SubappDataResult<Value>> =>
  await invokeAppRpc({ action: "data.call", callId: String(++nextAppCall), operation, request })

const data: SubappDataClient = {
  list: async installationId => await invokeAppRpc({ action: "data.list", installationId }),
  query: async request => await invokeData("query", request),
  get: async request => await invokeData("get", request),
  write: async request => await invokeData("write", request),
}

const knowledge: SubappKnowledgeClient = {
  list: async offset => await invoke<Awaited<ReturnType<SubappKnowledgeClient["list"]>>>("knowledge.list", offset === undefined ? {} : { offset }),
  cards: async offset => await invoke<Awaited<ReturnType<SubappKnowledgeClient["cards"]>>>("knowledge.cards", offset === undefined ? {} : { offset }),
  search: async query => await invoke<Awaited<ReturnType<SubappKnowledgeClient["search"]>>>("knowledge.search", { query }),
  read: async request => await invoke<Awaited<ReturnType<SubappKnowledgeClient["read"]>>>("knowledge.read", { ...request }),
  saveDocument: async input => await invoke<Awaited<ReturnType<SubappKnowledgeClient["saveDocument"]>>>("knowledge.saveDocument", { ...input }),
  deleteDocument: async (id, revision) => await invoke<Awaited<ReturnType<SubappKnowledgeClient["deleteDocument"]>>>("knowledge.deleteDocument", { id, revision }),
  folders: async () => await invoke<Awaited<ReturnType<SubappKnowledgeClient["folders"]>>>("knowledge.folders", {}),
  createFolder: async name => await invoke<Awaited<ReturnType<SubappKnowledgeClient["createFolder"]>>>("knowledge.createFolder", { name }),
  saveImage: async image => await invoke<Awaited<ReturnType<SubappKnowledgeClient["saveImage"]>>>("knowledge.saveImage", { image }),
  readImage: async imagePath => await invoke<Awaited<ReturnType<SubappKnowledgeClient["readImage"]>>>("knowledge.readImage", { path: imagePath }),
  organizer: {
    list: async () => await invoke<Awaited<ReturnType<SubappKnowledgeClient["organizer"]["list"]>>>("knowledge.organizer.list", {}),
    enable: async enabled => await invoke<Awaited<ReturnType<SubappKnowledgeClient["organizer"]["enable"]>>>("knowledge.organizer.enable", { enabled }),
    onDemand: async enabled => await invoke<Awaited<ReturnType<SubappKnowledgeClient["organizer"]["onDemand"]>>>("knowledge.organizer.onDemand", { enabled }),
    configure: async (modelId, dailyTokenLimit) => await invoke<Awaited<ReturnType<SubappKnowledgeClient["organizer"]["configure"]>>>("knowledge.organizer.configure", { ...(modelId === undefined ? {} : { modelId }), dailyTokenLimit }),
    enqueue: async id => await invoke<Awaited<ReturnType<SubappKnowledgeClient["organizer"]["enqueue"]>>>("knowledge.organizer.enqueue", { id }),
    apply: async id => await invoke<Awaited<ReturnType<SubappKnowledgeClient["organizer"]["apply"]>>>("knowledge.organizer.apply", { id }),
    dismiss: async id => await invoke<Awaited<ReturnType<SubappKnowledgeClient["organizer"]["dismiss"]>>>("knowledge.organizer.dismiss", { id }),
  },
}
Object.freeze(knowledge.organizer)
Object.freeze(knowledge)

const events = Object.freeze({
  publish: async (name: string, payload: unknown, options?: { apiVersion?: number }): Promise<{ eventId?: string }> =>
    await invoke("events.publish", { topic: { name, apiVersion: options?.apiVersion ?? 1 }, payload }),
  transactionRecords: async (actions: readonly SubappRecordTransactionAction[], topic: string | SubappEventTopic, payload: unknown, conditions: readonly SubappRecordCondition[] = [], options?: { whenAuthorized?: boolean }): Promise<SubappEventTransactionResult> =>
    await invoke("events.transactionRecords", {
      topic: typeof topic === "string" ? { name: topic, apiVersion: 1 } : topic,
      payload,
      conditions,
      actions,
      ...(options?.whenAuthorized === undefined ? {} : { whenAuthorized: options.whenAuthorized }),
    }),
  list: async (): Promise<readonly SubappEventSource[]> => await invoke("events.list", {}),
  subscribe: (filter: SubappEventSource, handler: (message: SubappEventMessage) => void): (() => void) => {
    const id = createPreloadUuid()
    eventSubscriptions.set(id, handler)
    const pending = invoke("events.subscribe", { id, filter }).catch(error => {
      eventSubscriptions.delete(id)
      console.error("[subapp] 在线事件订阅失败", error)
      throw error
    })
    let cancelled = false
    return () => {
      if (cancelled) return
      cancelled = true
      eventSubscriptions.delete(id)
      void pending.then(() => invoke("events.unsubscribe", { id }), () => {}).catch(() => {})
    }
  },
})

const api = Object.freeze({
  apiVersion: 1,
  supports: (feature: string): boolean => features.has(feature),
  knowledge,
  data: Object.freeze(data),
  events,
  rpc: Object.freeze({
    list: async (): Promise<readonly SubappAppMethod[]> => await invokeAppRpc({ action: "list" }),
    getJob: async (jobId: string): Promise<SubappAppJobStatus | null> => await invokeAppRpc({ action: "job", jobId }),
    cancelJob: async (jobId: string): Promise<boolean> => await invokeAppRpc({ action: "cancelJob", jobId }),
    start: (request: SubappAppCall) => {
      const callId = String(++nextAppCall)
      return {
        result: invokeAppRpc<SubappAppCallResult>({ action: "call", callId, request }),
        cancel: (): void => { void invokeAppRpc({ action: "cancel", callId }).catch(() => {}) },
      }
    },
  }),
  storage: Object.freeze({
    get: async (key: string): Promise<unknown> => await invoke("storage.kv.get", { key }),
    set: async (key: string, value: unknown): Promise<void> => await invoke("storage.kv.set", { key, value }),
    delete: async (key: string): Promise<boolean> => await invoke("storage.kv.delete", { key }),
    transaction: async (actions: readonly SubappStorageTransactionAction[], conditions: readonly SubappStorageTransactionCondition[] = []): Promise<SubappStorageTransactionResult> => await invoke("storage.transaction", { actions, conditions }),
    transactionAndEmit: async (actions: readonly SubappStorageTransactionAction[], event: SubappTransactionalEvent, conditions: readonly SubappStorageTransactionCondition[] = []): Promise<SubappStorageEventTransactionResult> => await invoke("storage.transactionAndEmit", { actions, conditions, event }),
    runTransaction: async <T>(callback: Parameters<typeof runCallbackTransaction<T>>[1]): Promise<Awaited<ReturnType<typeof runCallbackTransaction<T>>>> => await runCallbackTransaction(invoke, callback),
    runTransactionAndEmit: async (callback: Parameters<typeof runCallbackTransactionAndEmit>[1]): Promise<Awaited<ReturnType<typeof runCallbackTransactionAndEmit>>> => await runCallbackTransactionAndEmit(invoke, callback),
    records: Object.freeze({
      get: async (collection: string, key: string): Promise<{ key: string; value: unknown } | undefined> => await invoke("storage.records.get", { collection, key }),
      put: async (collection: string, key: string, value: unknown): Promise<void> => await invoke("storage.records.put", { collection, key, value }),
      list: async (collection: string): Promise<readonly { key: string; value: unknown }[]> => await invoke("storage.records.list", { collection }),
      query: async (collection: string, options: SubappRecordQuery = {}): Promise<SubappRecordPage> => await invoke("storage.records.query", { collection, options }),
      batch: async (operations: readonly SubappRecordMutation[]): Promise<void> => await invoke("storage.records.batch", { operations }),
      conditionalBatch: async (conditions: readonly SubappRecordCondition[], operations: readonly SubappRecordMutation[]): Promise<SubappConditionalBatchResult> => await invoke("storage.records.conditionalBatch", { conditions, operations }),
      transaction: async (actions: readonly SubappRecordTransactionAction[], conditions: readonly SubappRecordCondition[] = []): Promise<SubappRecordTransactionResult> => await invoke("storage.records.transaction", { actions, conditions }),
      transactionAndEmit: async (actions: readonly SubappRecordTransactionAction[], event: SubappTransactionalEvent, conditions: readonly SubappRecordCondition[] = []): Promise<SubappRecordEventTransactionResult> => await invoke("storage.records.transactionAndEmit", { actions, conditions, event }),
    }),
    blobs: Object.freeze({
      put: async (bytes: Uint8Array): Promise<{ id: string; bytes: number }> => await invoke("storage.blobs.put", { bytes }),
      get: async (id: string): Promise<Uint8Array | undefined> => await invoke("storage.blobs.get", { id }),
      delete: async (id: string): Promise<boolean> => await invoke("storage.blobs.delete", { id }),
    }),
  }),
  workspace: Object.freeze({
    readText: async (path: string): Promise<string> => await invoke("workspace.read", { path }),
    list: async (path = "."): Promise<readonly string[]> => await invoke("workspace.list", { path }),
    writeText: async (path: string, content: string): Promise<void> => await invoke("workspace.writeText", { path, content }),
    delete: async (path: string): Promise<void> => await invoke("workspace.delete", { path }),
    project: Object.freeze({
      list: async (): Promise<readonly { bindingId: string; name: string; rootPath: string; createdAt: number }[]> => await invoke("workspace.project.list", {}),
      bind: async (): Promise<{ bindingId: string; name: string; rootPath: string; createdAt: number } | undefined> => await invoke("workspace.project.bind", {}),
      bindPath: async (rootPath: string): Promise<{ bindingId: string; name: string; rootPath: string; createdAt: number } | undefined> => await invoke("workspace.project.bindPath", { rootPath }),
      remove: async (bindingId: string): Promise<boolean> => await invoke("workspace.project.remove", { bindingId }),
      gitStatus: async (bindingId: string): Promise<{ branch: string; changedFiles: readonly string[]; status: string }> => await invoke("workspace.project.gitStatus", { bindingId }),
      gitDiff: async (bindingId: string, path?: string): Promise<{ diff: string }> => await invoke("workspace.project.gitDiff", { bindingId, ...(path === undefined ? {} : { path }) }),
      gitLog: async (bindingId: string, limit?: number): Promise<readonly { hash: string; subject: string; author: string; date: string }[]> => await invoke("workspace.project.gitLog", { bindingId, ...(limit === undefined ? {} : { limit }) }),
      revert: async (bindingId: string, path: string): Promise<{ path: string; removed: boolean }> => await invoke("workspace.project.revert", { bindingId, path }),
      gitCommit: async (bindingId: string, message: string, paths?: readonly string[]): Promise<{ commit: string; summary: string; files: readonly string[] }> => await invoke("workspace.project.gitCommit", { bindingId, message, ...(paths === undefined ? {} : { paths }) }),
      gitBranches: async (bindingId: string): Promise<{ current: string; branches: readonly string[] }> => await invoke("workspace.project.gitBranches", { bindingId }),
      gitCreateBranch: async (bindingId: string, name: string): Promise<{ current: string; branches: readonly string[] }> => await invoke("workspace.project.gitCreateBranch", { bindingId, name }),
      gitSwitchBranch: async (bindingId: string, name: string): Promise<{ current: string; branches: readonly string[] }> => await invoke("workspace.project.gitSwitchBranch", { bindingId, name }),
      commandsGet: async (bindingId: string): Promise<{ commands: Partial<Record<"test" | "typecheck" | "build" | "lint", string>> }> => await invoke("workspace.project.commandsGet", { bindingId }),
      commandsSave: async (bindingId: string, commands: Partial<Record<"test" | "typecheck" | "build" | "lint", string>>): Promise<{ commands: Partial<Record<"test" | "typecheck" | "build" | "lint", string>> }> => await invoke("workspace.project.commandsSave", { bindingId, commands }),
      runPreset: async (bindingId: string, name: "test" | "typecheck" | "build" | "lint"): Promise<{ exitCode: number; stdout: string; stderr: string; command: string; durationMs: number }> => await invoke("workspace.project.runPreset", { bindingId, name }),
      checkpointsList: async (bindingId: string): Promise<{ checkpoints: readonly { checkpointId: string; createdAt: number; files: readonly string[]; rolledBack: boolean }[] }> => await invoke("workspace.project.checkpointsList", { bindingId }),
      rollbackCheckpoint: async (bindingId: string, checkpointId: string): Promise<{ restored: string[] }> => await invoke("workspace.project.rollbackCheckpoint", { bindingId, checkpointId }),
      intelligence: Object.freeze({
        snapshot: async (bindingId: string): Promise<unknown> => await invoke("workspace.project.intelligence", { bindingId }),
        save: async (bindingId: string, path: string, content: string): Promise<unknown> => await invoke("workspace.project.intelligence.save", { bindingId, path, content }),
        proposal: async (bindingId: string, request: Record<string, unknown>): Promise<unknown> => await invoke("workspace.project.intelligence.proposal", { bindingId, ...request }),
      }),
    }),
  }),
  system: Object.freeze({
    notify: async (title: string, body: string): Promise<void> => await invoke("system.notify", { title, body }),
    onLifecycle: (listener: (event: { type: "shown" | "hidden" }) => void): (() => void) => { lifecycleListeners.add(listener); return () => lifecycleListeners.delete(listener) },
    onTheme: (listener: (theme: "light" | "dark") => void): (() => void) => { themeListeners.add(listener); return () => themeListeners.delete(listener) },
  }),
  network: Object.freeze({ fetch: async (url: string, method = "GET"): Promise<unknown> => await invoke("network.fetch", { url, method }) }),
  browser: Object.freeze({ open: async (url: string): Promise<void> => await invoke("browser.open", { url }) }),
  connectors: Object.freeze({
    list: async (): Promise<readonly { id: string; name: string; description: string; tools: readonly { name: string; description: string; effect: "read" | "write" }[] }[]> => await invoke("connectors.list", {}),
    invoke: async (connectorId: string, toolName: string, input: unknown, options?: { signal?: AbortSignal }): Promise<{ exitCode: number; stdout: string; stderr: string; json?: unknown }> => {
      if (options?.signal?.aborted) throw new Error("操作已取消。")
      const result = await invoke<{ exitCode: number; stdout: string; stderr: string; json?: unknown }>("connectors.invoke", { connectorId, toolName, input })
      if (options?.signal?.aborted) throw new Error("操作已取消。")
      return result
    },
  }),
  ai: Object.freeze({
    models: async (): Promise<{ models: readonly { id: string; name: string; thinkingLevels?: readonly string[] }[]; modelId?: string }> => await invoke("ai.models", {}),
    session: Object.freeze({
      open: async (input: SubappAiSessionOpenInput): Promise<SubappAiSessionInfo> => await invoke("ai.session.open", { ...input }),
      get: async (sessionId: string): Promise<SubappAiSessionInfo> => await invoke("ai.session.get", { sessionId }),
      configure: async (input: SubappAiSessionConfigureInput): Promise<SubappAiSessionInfo> => await invoke("ai.session.configure", { ...input }),
      send: async (input: SubappAiSessionSendInput): Promise<SubappAiSessionSendResult> => {
        emitAiSessionEvent(input.sessionId, { sessionId: input.sessionId, type: "run.started" })
        try {
          const result = await invoke<SubappAiSessionSendResult>("ai.session.send", { ...input })
          emitAiSessionEvent(input.sessionId, { sessionId: input.sessionId, type: "run.completed", result })
          return result
        } catch (error) {
          emitAiSessionEvent(input.sessionId, { sessionId: input.sessionId, type: "run.failed", message: error instanceof Error ? error.message : String(error ?? "") })
          throw error
        }
      },
      abort: async (sessionId: string): Promise<void> => {
        await invoke("ai.session.abort", { sessionId })
        emitAiSessionEvent(sessionId, { sessionId, type: "run.aborted" })
      },
      history: async (sessionId: string, limit?: number): Promise<SubappAiSessionHistory> => await invoke("ai.session.history", { sessionId, ...(limit === undefined ? {} : { limit }) }),
      close: async (sessionId: string): Promise<void> => { await invoke("ai.session.close", { sessionId }) },
      subscribe: (sessionId: string, listener: (event: SubappAiSessionEvent) => void): (() => void) => {
        const listeners = aiSessionEventListeners.get(sessionId) ?? new Set()
        listeners.add(listener)
        aiSessionEventListeners.set(sessionId, listeners)
        return () => {
          listeners.delete(listener)
          if (listeners.size === 0) aiSessionEventListeners.delete(sessionId)
        }
      },
    }),
  }),
  tools: Object.freeze({ handle: (name: string, handler: ToolHandler): void => { if (!/^[a-z][a-z0-9_]{0,63}$/.test(name)) throw new Error("Subapp Tool 名称无效。"); if (toolHandlers.has(name)) throw new Error("Subapp Tool 已注册。"); toolHandlers.set(name, handler) } }),
  jobs: Object.freeze({
    handle: (handler: JobHandler): void => { if (jobHandlers.has("default")) throw new Error("Subapp Job Handler 已注册。"); jobHandlers.set("default", handler) },
    enqueue: async (input: Record<string, unknown> = {}, options: { idempotencyKey?: string } = {}): Promise<{ jobId: string }> => await invoke("jobs.enqueue", { input, idempotencyKey: options.idempotencyKey }),
    schedule: async (input: Record<string, unknown>, scheduledAt: number, options: { idempotencyKey?: string } = {}): Promise<{ jobId: string }> => await invoke("jobs.schedule", { input, scheduledAt, idempotencyKey: options.idempotencyKey }),
    scheduleRecurring: async (input: Record<string, unknown>, scheduledAt: number, repeatEveryMs: number, options: { idempotencyKey?: string } = {}): Promise<{ jobId: string }> => await invoke("jobs.scheduleRecurring", { input, scheduledAt, repeatEveryMs, idempotencyKey: options.idempotencyKey }),
    emitEvent: async (name: string, data: Record<string, unknown>, eventId: string): Promise<{ jobId: string }> => await invoke("jobs.emitEvent", { name, data, eventId }),
    get: async (jobId: string): Promise<SubappJobStatus> => await invoke("jobs.get", { jobId }),
    list: async (): Promise<readonly SubappJobStatus[]> => await invoke("jobs.list", {}),
    cancel: async (jobId: string): Promise<void> => await invoke("jobs.cancel", { jobId }),
    delete: async (jobId: string): Promise<void> => await invoke("jobs.delete", { jobId }),
  }),
  service: Object.freeze({
    handle: (name: string, handler: ServiceHandler): void => {
      if (!/^[a-z][a-z0-9_]{0,63}$/.test(name) || typeof handler !== "function") throw new Error("Subapp Service 方法无效。")
      if (serviceHandlers.has(name)) throw new Error("Subapp Service 方法已注册。")
      serviceHandlers.set(name, handler)
    },
    start: (method: string, input: unknown, timeoutMs?: number, onProgress?: (snapshot: ViewSnapshot) => void): { result: Promise<unknown>; cancel: () => void } => {
      const callId = String(++nextServiceCall)
      if (onProgress !== undefined) aiProgressListeners.set(callId, onProgress)
      const cancel = (): void => { void ipcRenderer.invoke("pi-subapp:service-cancel", { callId }).catch(() => {}) }
      const result = (async () => {
        try {
          const response = await invoke<{ ok: true; value: unknown } | { ok: false; code: string; message: string }>("service.call", { callId, method, input, timeoutMs, ...(onProgress === undefined ? {} : { aiProgress: true }) })
          if (!response.ok) throw new Error(`${response.code}: ${response.message}`)
          return response.value
        } finally { aiProgressListeners.delete(callId) }
      })()
      return { result, cancel }
    },
  }),
})

// AbortSignal 不能直接跨 contextBridge；监听器留在页面世界，桥接只接收取消函数。
contextBridge.exposeInMainWorld("__piSubappBridge", api)
contextBridge.executeInMainWorld({ func: () => {
  const bridge = (globalThis as unknown as { __piSubappBridge: typeof api }).__piSubappBridge
  const serviceError = (message: string): Error & { code: string } => {
    const error = new Error(message) as Error & { code: string }
    error.name = "SubappServiceError"
    error.code = /^([a-z_]+):/.exec(message)?.[1] ?? "runtime_unavailable"
    return error
  }
  const service = Object.freeze({
    handle: bridge.service.handle,
    call: async (method: string, input: unknown, options: { timeoutMs?: number; signal?: AbortSignal; onProgress?: (snapshot: ViewSnapshot) => void } = {}): Promise<unknown> => {
      const signal = options.signal
      if (signal?.aborted) throw serviceError("cancelled: Service 调用已取消。")
      const pending = bridge.service.start(method, input, options.timeoutMs, options.onProgress)
      signal?.addEventListener("abort", pending.cancel, { once: true })
      if (signal?.aborted) pending.cancel()
      try { return await pending.result }
      catch (error) { throw serviceError(error instanceof Error ? error.message : String(error)) }
      finally { signal?.removeEventListener("abort", pending.cancel) }
    },
  })
  const rpc = Object.freeze({
    list: bridge.rpc.list, getJob: bridge.rpc.getJob, cancelJob: bridge.rpc.cancelJob,
    call: async (request: SubappAppCall, options: { signal?: AbortSignal } = {}): Promise<SubappAppCallResult> => {
      const { signal } = options
      signal?.throwIfAborted()
      const pending = bridge.rpc.start(request)
      signal?.addEventListener("abort", pending.cancel, { once: true })
      if (signal?.aborted) pending.cancel()
      try { return await pending.result }
      finally { signal?.removeEventListener("abort", pending.cancel) }
    },
  })
  Object.defineProperty(globalThis, "piSubapp", { value: Object.freeze({ ...bridge, service, rpc }), writable: false, configurable: false })
} })
