import { randomUUID } from "node:crypto"
import { existsSync } from "node:fs"
import type { UtilityProcess } from "electron"

import { StorageBroker, StorageDeniedError, StorageQuotaError } from "./storage-broker.ts"
import { storageBrokerMethods, type StorageBrokerMethod, type StorageWorkerRequest, type StorageWorkerRequestInput, type StorageWorkerResponse } from "./storage-protocol.ts"

/** 跨 utilityProcess 的 StorageBroker 异步接口；方法语义与本地 StorageBroker 一致。 */
export type AsyncStorageBroker = {
  [K in StorageBrokerMethod]: StorageBroker[K] extends (...args: infer A) => infer R
    ? (...args: A) => Promise<Awaited<R>>
    : never
} & { close(): Promise<void> }

export interface SubappStorageProvider {
  open(installationId: string): Promise<AsyncStorageBroker>
  close(): Promise<void>
}

const reviveError = (error: { name: string; message: string }): Error => {
  if (error.name === "StorageDeniedError") return new StorageDeniedError(error.message)
  if (error.name === "StorageQuotaError") return new StorageQuotaError(error.message)
  return new Error(error.message)
}

/** 本地回退：当宿主不在 Electron 中或 worker 不可用时保持原语义。 */
const createLocalProvider = (dataRoot: string): SubappStorageProvider => {
  const brokers = new Map<string, Promise<StorageBroker>>()
  const open = async (installationId: string): Promise<AsyncStorageBroker> => {
    const existing = brokers.get(installationId)
    const opening = existing ?? StorageBroker.open({ dataRoot, installationId })
    if (existing === undefined) brokers.set(installationId, opening)
    const broker = await opening
    return new Proxy({} as AsyncStorageBroker, {
      get: (_target, property: string) => {
        if (property === "close") return async () => { await broker.close() }
        if (!(storageBrokerMethods as readonly string[]).includes(property)) return undefined
        return async (...args: unknown[]) => await (broker as unknown as Record<string, (...input: unknown[]) => unknown>)[property]!(...args)
      },
    })
  }
  return {
    open,
    close: async () => {
      await Promise.all([...brokers.values()].map(async opening => await (await opening).close().catch(() => {})))
      brokers.clear()
    },
  }
}

class UtilityStorageConnection {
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
    if (this.#closing) return Promise.reject(new Error("SubApp 存储进程正在关闭。"))
    this.#spawned = new Promise<void>((resolve, reject) => {
      void import("electron").then(({ utilityProcess }) => {
      let child: UtilityProcess
      try {
        child = utilityProcess.fork(this.#workerPath, [], { serviceName: "WorkPi SubApp Storage", stdio: "pipe" })
      } catch (error) { reject(error); return }
      this.#child = child
      child.stderr?.on("data", data => console.error("[subapp-storage-worker]", String(data).trim()))
      child.on("message", message => this.#onMessage(message as StorageWorkerResponse))
      child.on("exit", code => {
        this.#child = undefined
        this.#spawned = undefined
        if (!this.#closing) console.error(`[subapp] SubApp 存储进程意外退出（code ${code}），将在下次请求时重建。`)
        const error = new Error(`SubApp 存储进程已退出（code ${code}）。`)
        for (const pending of this.#pending.values()) { clearTimeout(pending.timer); pending.reject(error) }
        this.#pending.clear()
      })
      child.once("spawn", () => {
        if (process.env.PI_LOG_LEVEL === "debug") console.log("[subapp] storage worker spawned", { pid: child.pid })
        resolve()
      })
      }).catch(reject)
    })
    return this.#spawned
  }

  #onMessage(message: StorageWorkerResponse): void {
    const pending = this.#pending.get(message.id)
    if (pending === undefined) return
    this.#pending.delete(message.id)
    clearTimeout(pending.timer)
    if (message.ok) pending.resolve(message.value)
    else pending.reject(reviveError(message.error))
  }

  async request(request: StorageWorkerRequestInput): Promise<unknown> {
    await this.#ensure()
    const child = this.#child
    if (child === undefined) throw new Error("SubApp 存储进程不可用。")
    const id = randomUUID()
    return await new Promise<unknown>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.#pending.delete(id)
        reject(new Error("SubApp 存储操作超时。"))
      }, 60_000)
      this.#pending.set(id, { resolve, reject, timer })
      child.postMessage({ ...request, id } satisfies StorageWorkerRequest)
    })
  }

  async call(installationId: string, method: StorageBrokerMethod, args: unknown[]): Promise<unknown> {
    await this.#ensure()
    await this.request({ type: "open", dataRoot: this.#dataRoot, installationId })
    return await this.request({ type: "call", installationId, method, args })
  }

  async closeInstallation(installationId: string): Promise<void> {
    if (this.#child === undefined) return
    try { await this.request({ type: "close-installation", installationId }) } catch { /* 进程已退出时无需再关闭。 */ }
  }

  async close(): Promise<void> {
    this.#closing = true
    if (this.#child !== undefined) {
      try { await this.request({ type: "shutdown" }) } catch { /* 忽略退出阶段错误。 */ }
      try { this.#child?.kill() } catch { /* 已退出。 */ }
    }
    this.#child = undefined
    this.#spawned = undefined
  }
}

const createUtilityProvider = (input: { dataRoot: string; workerPath: string }): SubappStorageProvider => {
  const connection = new UtilityStorageConnection(input)
  const open = async (installationId: string): Promise<AsyncStorageBroker> => {
    const broker = new Proxy({} as AsyncStorageBroker, {
      get: (_target, property: string) => {
        if (property === "close") return async () => { await connection.closeInstallation(installationId) }
        if (!(storageBrokerMethods as readonly string[]).includes(property)) return undefined
        return async (...args: unknown[]) => await connection.call(installationId, property as StorageBrokerMethod, args)
      },
    })
    return broker
  }
  return { open, close: async () => await connection.close() }
}

/** Electron 主进程优先把 StorageBroker 放到 utilityProcess；其他运行环境回退本地实现。 */
export const createSubappStorageProvider = (input: { dataRoot: string; workerPath?: string }): SubappStorageProvider => {
  const available = process.versions.electron !== undefined && input.workerPath !== undefined && existsSync(input.workerPath)
  if (!available) return createLocalProvider(input.dataRoot)
  try {
    return createUtilityProvider({ dataRoot: input.dataRoot, workerPath: input.workerPath! })
  } catch (error) {
    console.error("[subapp] 无法启动 SubApp 存储 utilityProcess，回退主进程内存储。", error)
    return createLocalProvider(input.dataRoot)
  }
}
