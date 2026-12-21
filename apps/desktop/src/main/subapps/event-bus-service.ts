import { randomUUID } from "node:crypto"
import { existsSync } from "node:fs"
import type { UtilityProcess } from "electron"
import type { SubappAppCallerTarget, SubappEventAccess, SubappEventAccessEntry, SubappEventMessage, SubappEventSource, SubappEventSubscriber, SubappEventTransactionResult, SubappJob } from "@pi/shared-types"

import { SubappEventBus, type LiveSubscription, type SubappEventBusApi } from "./event-bus.ts"
import type { EventBusRpcMessage } from "./event-bus-protocol.ts"
import type { AsyncStorageBroker } from "./storage-service.ts"

type EventBusDeps = ConstructorParameters<typeof SubappEventBus>[0]
type InstallationsDeps = EventBusDeps["installations"]
type RuntimesDeps = EventBusDeps["runtimes"]
type JobsDeps = EventBusDeps["jobs"]
type EventInstallation = Parameters<SubappEventBusApi["resume"]>[0]
type LiveEntry = { readonly id: unknown; readonly source: unknown; readonly subscriber: SubappEventSubscriber; readonly send: LiveSubscription["send"] }

class LocalEventBusApi implements SubappEventBusApi {
  readonly #bus: SubappEventBus
  constructor(bus: SubappEventBus) { this.#bus = bus }
  async resume(installation: Parameters<SubappEventBusApi["resume"]>[0]): Promise<void> { await this.#bus.resume(installation) }
  async suspend(installationId: string): Promise<void> { await this.#bus.suspend(installationId) }
  async close(): Promise<void> { await this.#bus.close() }
  async listAccess(installationId: string): Promise<readonly SubappEventAccessEntry[]> { return this.#bus.listAccess(installationId) }
  async setAccess(access: SubappEventAccess, approve: false | ((entry: SubappEventAccessEntry) => Promise<boolean>)): Promise<boolean> { return await this.#bus.setAccess(access, approve) }
  async listSources(caller: SubappEventSubscriber): Promise<readonly SubappEventSource[]> { return this.#bus.listSources(caller) }
  async subscribe(owner: number, id: unknown, source: unknown, subscriber: SubappEventSubscriber, send: LiveSubscription["send"]): Promise<void> { this.#bus.subscribe(owner, id, source, subscriber, send) }
  async unsubscribe(owner: number, id: unknown): Promise<void> { this.#bus.unsubscribe(owner, id) }
  async closeDocument(owner: number): Promise<void> { this.#bus.closeDocument(owner) }
  async publish(caller: SubappAppCallerTarget, topic: unknown, payload: unknown, signal?: AbortSignal, transaction?: { conditions: unknown; actions: unknown; whenAuthorized: unknown }): Promise<SubappEventTransactionResult> { return await this.#bus.publish(caller, topic, payload, signal, transaction) }
  kick(): void { this.#bus.kick() }
  async canDelete(job: SubappJob): Promise<boolean> { return await this.#bus.canDelete(job) }
  async canExecute(job: SubappJob): Promise<boolean> { return this.#bus.canExecute(job) }
  async runJob(job: SubappJob, signal: AbortSignal): Promise<void> { await this.#bus.runJob(job, signal) }
}

class RemoteEventBus implements SubappEventBusApi {
  readonly #deps: EventBusDeps
  readonly #workerPath: string
  readonly #pending = new Map<string, { resolve: (value: unknown) => void; reject: (error: Error) => void; timer: ReturnType<typeof setTimeout> }>()
  readonly #callbacks = new Map<string, AbortController>()
  readonly #approvals = new Map<string, (entry: SubappEventAccessEntry) => Promise<boolean>>()
  readonly #live = new Map<number, Map<string, LiveEntry>>()
  readonly #resumed = new Map<string, EventInstallation>()
  #child: UtilityProcess | undefined
  #spawned: Promise<void> | undefined
  #closing = false
  #needsReplay = false

  constructor(deps: EventBusDeps, workerPath: string) {
    this.#deps = deps
    this.#workerPath = workerPath
  }

  #ensure(): Promise<void> {
    if (this.#spawned !== undefined) return this.#spawned
    if (this.#closing) return Promise.reject(new Error("SubApp 事件总线进程正在关闭。"))
    this.#spawned = new Promise<void>((resolve, reject) => {
      void import("electron").then(({ utilityProcess }) => {
        let child: UtilityProcess
        try { child = utilityProcess.fork(this.#workerPath, [], { serviceName: "WorkPi SubApp Events", stdio: "pipe" }) }
        catch (error) { reject(error); return }
        this.#child = child
        child.stderr?.on("data", data => console.error("[subapp-event-worker]", String(data).trim()))
        child.on("message", message => void this.#onMessage(message as EventBusRpcMessage))
        child.on("exit", code => {
          this.#child = undefined
          this.#spawned = undefined
          if (!this.#closing) {
            console.error(`[subapp] SubApp 事件总线进程意外退出（code ${code}），将在下次请求时重建。`)
            this.#needsReplay = this.#resumed.size > 0 || this.#live.size > 0
          }
          const error = new Error(`SubApp 事件总线进程已退出（code ${code}）。`)
          for (const pending of this.#pending.values()) { clearTimeout(pending.timer); pending.reject(error) }
          this.#pending.clear()
          for (const controller of this.#callbacks.values()) controller.abort()
          this.#callbacks.clear()
        })
        child.once("spawn", () => {
          if (process.env.PI_LOG_LEVEL === "debug") console.log("[subapp] event bus worker spawned", { pid: child.pid })
          if (!this.#needsReplay) { resolve(); return }
          this.#needsReplay = false
          const resumed = [...this.#resumed.values()]
          const live = [...this.#live.entries()].flatMap(([owner, subscriptions]) => [...subscriptions.values()].map(entry => ({ owner, entry })))
          void (async () => {
            for (const installation of resumed) {
              try { await this.#request("resume", [installation], 30_000) }
              catch (error) { console.error("[subapp] 事件总线进程重建后恢复安装失败。", error) }
            }
            for (const { owner, entry } of live) {
              try { await this.#request("subscribe", [owner, entry.id, entry.source, entry.subscriber], 30_000) }
              catch (error) { console.error("[subapp] 事件总线进程重建后恢复在线订阅失败。", error) }
            }
            resolve()
          })()
        })
      }).catch(reject)
    })
    return this.#spawned
  }

  #post(message: EventBusRpcMessage): void {
    if (this.#child === undefined) throw new Error("SubApp 事件总线进程不可用。")
    this.#child.postMessage(message)
  }

  async #request<T>(method: string, args: unknown[], timeoutMs: number): Promise<T> {
    const id = randomUUID()
    return await new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => { this.#pending.delete(id); reject(new Error(`SubApp 事件总线操作超时：${method}`)) }, timeoutMs)
      this.#pending.set(id, {
        timer,
        resolve: value => { clearTimeout(timer); resolve(value as T) },
        reject: error => { clearTimeout(timer); reject(error) },
      })
      try { this.#post({ kind: "call", id, method, args }) }
      catch (error) { this.#pending.delete(id); clearTimeout(timer); reject(error) }
    })
  }

  async #call<T>(method: string, args: unknown[], timeoutMs = 60_000): Promise<T> {
    await this.#ensure()
    return await this.#request<T>(method, args, timeoutMs)
  }

  async #onMessage(message: EventBusRpcMessage): Promise<void> {
    if (message.kind === "response") {
      const pending = this.#pending.get(message.id)
      if (pending === undefined) return
      this.#pending.delete(message.id)
      if (message.ok) pending.resolve(message.value)
      else { const error = new Error(message.error.message); error.name = message.error.name; pending.reject(error) }
      return
    }
    if (message.kind === "notify") {
      if (message.method === "cancelCallback") this.#callbacks.get(message.args[0] as string)?.abort()
      else if (message.method === "sendLive") {
        const [owner, id, payload] = message.args as [number, string, SubappEventMessage | undefined]
        const subscriptions = this.#live.get(owner)
        const entry = subscriptions?.get(id)
        if (subscriptions === undefined || entry === undefined) return
        if (payload === undefined) { subscriptions.delete(id); if (subscriptions.size === 0) this.#live.delete(owner) }
        try { entry.send(payload) } catch { /* UI 回调不能中断事件总线。 */ }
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

  #storageBroker(installationId: string): Promise<AsyncStorageBroker> { return this.#deps.storage(installationId) }

  async #handleCall(method: string, rawArgs: unknown[]): Promise<unknown> {
    const [callbackId, ...args] = rawArgs as [string, ...unknown[]]
    if (method === "installations.get") return await this.#deps.installations.get(args[0] as string)
    if (method === "installations.setAppMethodAccess") {
      const [id, packageHash, key, granted, caller] = args as [string, string, string, boolean, Parameters<InstallationsDeps["setAppMethodAccess"]>[4]]
      await this.#deps.installations.setAppMethodAccess(id, packageHash, key, granted, caller)
      return undefined
    }
    if (method === "installations.rotateEventEpoch") { await this.#deps.installations.rotateEventEpoch(args[0] as string); return undefined }
    if (method === "runtimes.interop") return await this.#deps.runtimes.interop(args[0] as string)
    if (method === "runtimes.callEvent") {
      const [target, message, executionId] = args as [Parameters<RuntimesDeps["callEvent"]>[0], SubappEventMessage, string]
      const controller = new AbortController()
      this.#callbacks.set(callbackId, controller)
      try { return await this.#deps.runtimes.callEvent(target, message, executionId, controller.signal) }
      finally { this.#callbacks.delete(callbackId) }
    }
    if (method === "jobs.enqueue") return await this.#deps.jobs.enqueue(args[0] as Parameters<JobsDeps["enqueue"]>[0])
    if (method === "jobs.cancelEventJobsBy") { await this.#deps.jobs.cancelEventJobsBy(args[0] as Parameters<JobsDeps["cancelEventJobsBy"]>[0]); return undefined }
    if (method === "approve") {
      const [approvalId, entry] = args as [string, SubappEventAccessEntry]
      const approve = this.#approvals.get(approvalId)
      return approve === undefined ? false : await approve(entry)
    }
    if (method.startsWith("storage.")) {
      const storageMethod = method.slice("storage.".length) as keyof AsyncStorageBroker
      const [installationId, ...rest] = args as [string, ...unknown[]]
      const broker = await this.#storageBroker(installationId)
      const fn = broker[storageMethod] as unknown as (...parameters: unknown[]) => Promise<unknown>
      if (typeof fn !== "function") throw new Error(`不支持的事件存储操作：${storageMethod}`)
      return await fn.apply(broker, rest)
    }
    throw new Error(`未知的事件总线回调：${method}`)
  }

  async resume(installation: EventInstallation): Promise<void> {
    // 没有互联事件声明的应用无需为 resume 拉起事件总线 worker。
    const events = (await this.#deps.runtimes.interop(installation.installationId))?.events
    if (events === undefined || installation.state !== "ready" || installation.upgrade !== undefined) return
    await this.#call("resume", [installation])
    this.#resumed.set(installation.installationId, installation)
  }
  async suspend(installationId: string): Promise<void> {
    this.#resumed.delete(installationId)
    await this.#call("suspend", [installationId])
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
    this.#resumed.clear()
    this.#live.clear()
    this.#needsReplay = false
  }
  async listAccess(installationId: string): Promise<readonly SubappEventAccessEntry[]> { return await this.#call("listAccess", [installationId]) }
  async setAccess(access: SubappEventAccess, approve: false | ((entry: SubappEventAccessEntry) => Promise<boolean>)): Promise<boolean> {
    const approvalId = approve === false ? null : randomUUID()
    if (approvalId !== null) this.#approvals.set(approvalId, approve as (entry: SubappEventAccessEntry) => Promise<boolean>)
    try { return await this.#call("setAccess", [access, approvalId], 90_000) }
    finally { if (approvalId !== null) this.#approvals.delete(approvalId) }
  }
  async listSources(caller: SubappEventSubscriber): Promise<readonly SubappEventSource[]> { return await this.#call("listSources", [caller]) }
  async subscribe(owner: number, id: unknown, source: unknown, subscriber: SubappEventSubscriber, send: LiveSubscription["send"]): Promise<void> {
    const subscriptions = this.#live.get(owner) ?? new Map<string, LiveEntry>()
    const key = String(id)
    this.#live.set(owner, subscriptions)
    const previous = subscriptions.get(key)
    const entry: LiveEntry = { id, source, subscriber, send }
    subscriptions.set(key, entry)
    try { await this.#call("subscribe", [owner, id, source, subscriber]) }
    catch (error) {
      if (previous === undefined) subscriptions.delete(key)
      else subscriptions.set(key, previous)
      if (subscriptions.size === 0) this.#live.delete(owner)
      throw error
    }
  }
  async unsubscribe(owner: number, id: unknown): Promise<void> {
    this.#live.get(owner)?.delete(String(id))
    if (this.#closing || this.#child === undefined) return
    await this.#call("unsubscribe", [owner, id])
  }
  async closeDocument(owner: number): Promise<void> {
    this.#live.delete(owner)
    if (this.#closing || this.#child === undefined) return
    await this.#call("closeDocument", [owner])
  }
  async publish(caller: SubappAppCallerTarget, topic: unknown, payload: unknown, signal?: AbortSignal, transaction?: { conditions: unknown; actions: unknown; whenAuthorized: unknown }): Promise<SubappEventTransactionResult> {
    signal?.throwIfAborted()
    const result = await this.#call<SubappEventTransactionResult>("publish", [caller, topic, payload, undefined, transaction], 90_000)
    signal?.throwIfAborted()
    return result
  }
  kick(): void { if (this.#child === undefined) return; void this.#call("kick", []).catch(() => {}) }
  async canDelete(job: SubappJob): Promise<boolean> { return await this.#call("canDelete", [job]) }
  async canExecute(job: SubappJob): Promise<boolean> { return await this.#call("canExecute", [job]) }
  async runJob(job: SubappJob, signal: AbortSignal): Promise<void> {
    const runId = randomUUID()
    const onAbort = (): void => { void this.#call("abortRun", [runId], 10_000).catch(() => {}) }
    if (signal.aborted) throw new Error("操作已取消。")
    signal.addEventListener("abort", onAbort, { once: true })
    try { await this.#call("runJob", [runId, job], 10 * 60_000) }
    finally { signal.removeEventListener("abort", onAbort) }
  }
}

/** Electron 主进程优先把事件总线 / outbox pump 放到 utilityProcess；其他运行环境回退本地实现。 */
export const createSubappEventBus = (deps: EventBusDeps, workerPath?: string): SubappEventBusApi => {
  const available = process.versions.electron !== undefined && workerPath !== undefined && existsSync(workerPath)
  if (!available) return new LocalEventBusApi(new SubappEventBus(deps))
  try { return new RemoteEventBus(deps, workerPath!) }
  catch (error) {
    console.error("[subapp] 无法启动 SubApp 事件总线 utilityProcess，回退主进程内实现。", error)
    return new LocalEventBusApi(new SubappEventBus(deps))
  }
}
