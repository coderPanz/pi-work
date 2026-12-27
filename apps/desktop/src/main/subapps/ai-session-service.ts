import { randomUUID } from "node:crypto"
import { existsSync } from "node:fs"
import type { UtilityProcess } from "electron"
import type { GatewayRuntimeConfig } from "@pi/core"

import { SubappAiSessionManager, type SubappAiRunPromptInput, type SubappAiSessionManagerApi, type SubappContextSnapshot } from "./ai-session-manager.ts"
import type { AiProxyMethod, AiRunPromptWireInput, AiSessionRpcMessage } from "./ai-session-protocol.ts"
import type { SubappToolRpcRequest } from "./extension-proxy.ts"
import type { ScopedAiToolProxies } from "./scoped-tool-proxies.ts"
import type { ViewSnapshot } from "@pi/shared-types"

type RunPromptInput = SubappAiRunPromptInput & ScopedAiToolProxies

type RunContext = {
  readonly input: RunPromptInput
  readonly callbackControllers: Set<AbortController>
}

class RemoteAiSessionManager implements SubappAiSessionManagerApi {
  readonly #dataRoot: string
  readonly #workerPath: string
  readonly #loadModelConfig?: () => Promise<GatewayRuntimeConfig | undefined>
  readonly #pending = new Map<string, { resolve: (value: unknown) => void; reject: (error: Error) => void; timer: ReturnType<typeof setTimeout> }>()
  readonly #runs = new Map<string, RunContext>()
  readonly #callbackControllers = new Map<string, AbortController>()
  #child: UtilityProcess | undefined
  #spawned: Promise<void> | undefined
  #closing = false

  constructor(input: { dataRoot: string; workerPath: string; models?: unknown; loadModelConfig?: () => Promise<GatewayRuntimeConfig | undefined> }) {
    this.#dataRoot = input.dataRoot
    this.#workerPath = input.workerPath
    this.#loadModelConfig = input.loadModelConfig
  }

  #ensure(): Promise<void> {
    if (this.#spawned !== undefined) return this.#spawned
    if (this.#closing) return Promise.reject(new Error("SubApp AI 进程正在关闭。"))
    this.#spawned = new Promise<void>((resolve, reject) => {
      void import("electron").then(({ utilityProcess }) => {
        const child = utilityProcess.fork(this.#workerPath, [this.#dataRoot], { serviceName: "WorkPi SubApp AI", stdio: "pipe" })
        this.#child = child
        child.stderr?.on("data", data => console.error("[subapp-ai-worker]", String(data).trim()))
        child.on("message", message => void this.#onMessage(message as AiSessionRpcMessage))
        child.on("exit", code => {
          this.#child = undefined
          this.#spawned = undefined
          if (!this.#closing) console.error(`[subapp] SubApp AI 进程意外退出（code ${code}），将在下次请求时重建。`)
          const error = new Error(`SubApp AI 进程已退出（code ${code}）。`)
          for (const pending of this.#pending.values()) { clearTimeout(pending.timer); pending.reject(error) }
          this.#pending.clear()
          for (const controller of this.#callbackControllers.values()) controller.abort()
          this.#callbackControllers.clear()
        })
        child.once("spawn", () => {
          if (process.env.PI_LOG_LEVEL === "debug") console.log("[subapp] ai session worker spawned", { pid: child.pid })
          resolve()
        })
      }).catch(reject)
    })
    return this.#spawned
  }

  #post(message: AiSessionRpcMessage): void {
    if (this.#child === undefined) throw new Error("SubApp AI 进程不可用。")
    this.#child.postMessage(message)
  }

  async #call<T>(method: string, args: unknown[], timeoutMs = 120_000): Promise<T> {
    await this.#ensure()
    const id = randomUUID()
    return await new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => { this.#pending.delete(id); reject(new Error(`SubApp AI 操作超时：${method}`)) }, timeoutMs)
      this.#pending.set(id, {
        timer,
        resolve: value => { clearTimeout(timer); resolve(value as T) },
        reject: error => { clearTimeout(timer); reject(error) },
      })
      try { this.#post({ kind: "call", id, method, args }) }
      catch (error) { this.#pending.delete(id); clearTimeout(timer); reject(error) }
    })
  }

  async #onMessage(message: AiSessionRpcMessage): Promise<void> {
    if (message.kind === "response") {
      const pending = this.#pending.get(message.id)
      if (pending === undefined) return
      this.#pending.delete(message.id)
      if (message.ok) pending.resolve(message.value)
      else { const error = new Error(message.error.message); error.name = message.error.name; pending.reject(error) }
      return
    }
    if (message.kind === "notify") {
      if (message.method === "cancelCallback") this.#callbackControllers.get(message.args[0] as string)?.abort()
      else if (message.method === "progress") {
        const [runId, snapshot] = message.args as [string, ViewSnapshot]
        this.#runs.get(runId)?.input.onProgress?.(snapshot)
      }
      return
    }
    if (message.kind === "call") {
      try {
        const value = await this.#handleCall(message.method, message.args)
        try { this.#post({ kind: "response", id: message.id, ok: true, value }) } catch { /* worker 已退出。 */ }
      } catch (error) {
        try { this.#post({ kind: "response", id: message.id, ok: false, error: { name: error instanceof Error ? error.name : "Error", message: error instanceof Error ? error.message : String(error) } }) } catch { /* worker 已退出。 */ }
      }
    }
  }

  async #handleCall(method: string, args: unknown[]): Promise<unknown> {
    if (method === "subappTool") {
      const [callbackId, runId, request] = args as [string, string, SubappToolRpcRequest]
      const run = this.#runs.get(runId)
      if (run === undefined) throw new Error("AI 运行上下文已结束。")
      if (typeof request !== "object" || request === null || typeof request.toolName !== "string" || typeof request.requestId !== "string")
        throw new Error("Subapp Tool 请求无效。")
      const subappTools = run.input.subappTools
      if (subappTools === undefined || !subappTools.tools.some(tool => tool.name === request.toolName))
        throw new Error("当前 AI 运行未授权该 Subapp Tool。")
      const controller = new AbortController()
      this.#callbackControllers.set(callbackId, controller)
      run.callbackControllers.add(controller)
      const signal = AbortSignal.any([run.input.signal, controller.signal])
      try {
        return await subappTools.rpc.invoke({
          ...request,
          installationId: run.input.installationId,
          packageId: subappTools.packageId,
          runId,
          sessionName: run.input.name,
          profile: run.input.profile,
          ...(run.input.conversationId === undefined ? {} : { conversationId: run.input.conversationId }),
          ...(run.input.toolContext === undefined ? {} : { toolContext: run.input.toolContext }),
        }, signal)
      } finally {
        run.callbackControllers.delete(controller)
        this.#callbackControllers.delete(callbackId)
      }
    }
    if (method !== "proxy") throw new Error(`未知的 AI worker 回调：${method}`)
    const [callbackId, runId, proxyMethod, proxyArgs] = args as [string, string, AiProxyMethod, unknown[]]
    const run = this.#runs.get(runId)
    if (run === undefined) throw new Error("AI 运行上下文已结束。")
    const controller = new AbortController()
    this.#callbackControllers.set(callbackId, controller)
    run.callbackControllers.add(controller)
    const signal = AbortSignal.any([run.input.signal, controller.signal])
    try {
      const proxy = run.input[proxyMethod]
      if (proxy === undefined) throw new Error(`当前 AI 运行未授权 ${proxyMethod}。`)
      return await (proxy as (...parameters: unknown[]) => Promise<unknown>)(...proxyArgs, signal)
    } finally {
      run.callbackControllers.delete(controller)
      this.#callbackControllers.delete(callbackId)
    }
  }

  async saveContextSnapshot(installationId: string, snapshot: SubappContextSnapshot): Promise<void> { await this.#call("saveContextSnapshot", [installationId, snapshot]) }
  async readContextSnapshot(installationId: string, id: string): Promise<SubappContextSnapshot | undefined> { return await this.#call("readContextSnapshot", [installationId, id]) }
  async openDefault(installationId: string, contextSnapshot?: SubappContextSnapshot) { return await this.#call<Awaited<ReturnType<SubappAiSessionManagerApi["openDefault"]>>>("openDefault", [installationId, contextSnapshot]) }
  async openSession(input: Parameters<SubappAiSessionManagerApi["openSession"]>[0]) { return await this.#call<Awaited<ReturnType<SubappAiSessionManagerApi["openSession"]>>>("openSession", [input]) }
  async configureSession(input: Parameters<SubappAiSessionManagerApi["configureSession"]>[0]) { return await this.#call<Awaited<ReturnType<SubappAiSessionManagerApi["configureSession"]>>>("configureSession", [input]) }
  async sessionInfo(installationId: string, sessionId: string) { return await this.#call<Awaited<ReturnType<SubappAiSessionManagerApi["sessionInfo"]>>>("sessionInfo", [installationId, sessionId]) }
  async sessionHistory(installationId: string, sessionId: string, limit?: number) { return await this.#call<Awaited<ReturnType<SubappAiSessionManagerApi["sessionHistory"]>>>("sessionHistory", [installationId, sessionId, limit]) }
  async abortSession(installationId: string, sessionId: string): Promise<void> { await this.#call("abortSession", [installationId, sessionId]) }
  async closeSession(installationId: string, name: string): Promise<void> { await this.#call("closeSession", [installationId, name]) }
  async closeInstallation(installationId: string): Promise<void> { await this.#call("closeInstallation", [installationId]) }

  async runPrompt(input: RunPromptInput): Promise<{ output: string; textOutput?: string; chargedTokens: number }> {
    const runId = randomUUID()
    const context: RunContext = { input, callbackControllers: new Set() }
    this.#runs.set(runId, context)
    const proxyMethods: AiProxyMethod[] = []
    for (const method of ["readWorkspace", "writeWorkspace", "replaceWorkspace", "gitStatus", "runReadOnlyCommand", "fetchNetwork", "hostListDir", "hostReadText", "hostWriteText", "hostEditText", "hostRunShell"] as const) {
      if (input[method] !== undefined) proxyMethods.push(method)
    }
    const wire: AiRunPromptWireInput = {
      runId,
      installationId: input.installationId,
      name: input.name,
      ...(input.profile === undefined ? {} : { profile: input.profile }),
      model: input.model,
      prompt: input.prompt,
      proxyMethods,
      ...(input.conversationId === undefined ? {} : { conversationId: input.conversationId }),
      ...(input.toolContext === undefined ? {} : { toolContext: input.toolContext }),
      ...(input.subappTools === undefined ? {} : { subappTools: { packageId: input.subappTools.packageId, tools: input.subappTools.tools } }),
    }
    const modelConfig = this.#loadModelConfig === undefined ? undefined : await this.#loadModelConfig()
    const onAbort = (): void => { void this.#call("abortRun", [runId], 10_000).catch(() => {}) }
    if (input.signal.aborted) throw new Error("操作已取消。")
    input.signal.addEventListener("abort", onAbort, { once: true })
    try {
      return await this.#call("runPrompt", [wire, modelConfig], 10 * 60_000)
    } finally {
      input.signal.removeEventListener("abort", onAbort)
      this.#runs.delete(runId)
      for (const controller of context.callbackControllers) controller.abort()
    }
  }

  async close(): Promise<void> {
    this.#closing = true
    if (this.#child !== undefined) {
      try { await this.#call("close", [], 25_000) } catch { /* 忽略关闭阶段错误。 */ }
      try { await this.#call("shutdown", [], 10_000) } catch { /* 忽略退出阶段错误。 */ }
      try { this.#child.kill() } catch { /* 已退出。 */ }
    }
    this.#child = undefined
    this.#spawned = undefined
  }
}

/** Electron 主进程优先把独立 AI Session 放到 utilityProcess；其他运行环境回退本地实现。 */
export const createSubappAiSessionManager = (input: {
  dataRoot: string
  models?: unknown
  workerPath?: string
  loadModelConfig?: () => Promise<GatewayRuntimeConfig | undefined>
}): SubappAiSessionManagerApi => {
  const available = process.versions.electron !== undefined && input.workerPath !== undefined && existsSync(input.workerPath)
  if (!available) return new SubappAiSessionManager(input as ConstructorParameters<typeof SubappAiSessionManager>[0])
  try {
    return new RemoteAiSessionManager({
      dataRoot: input.dataRoot,
      workerPath: input.workerPath!,
      ...(input.models === undefined ? {} : { models: input.models }),
      ...(input.loadModelConfig === undefined ? {} : { loadModelConfig: input.loadModelConfig }),
    })
  } catch (error) {
    console.error("[subapp] 无法启动 SubApp AI utilityProcess，回退主进程内会话。", error)
    return new SubappAiSessionManager(input as ConstructorParameters<typeof SubappAiSessionManager>[0])
  }
}
