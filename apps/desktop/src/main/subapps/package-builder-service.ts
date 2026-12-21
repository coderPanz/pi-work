import { randomUUID } from "node:crypto"
import { existsSync } from "node:fs"
import type { UtilityProcess } from "electron"
import type { SubappInstallCandidate, SubappPackageManifest, SubappPackageSignature } from "@pi/shared-types"

import { SubappBuildError, SubappPackageBuilder, type SubappPackageBuilderApi } from "./package-builder.ts"
import type { PackageBuilderCallInput, PackageBuilderCallResult, PackageBuilderMethod, PackageBuilderRpcMessage } from "./package-builder-protocol.ts"
import { SubappPackageTrustStore } from "./package-trust.ts"

const DEFAULT_PACKAGE_WORKER_IDLE_MS = 10_000

type BuilderOptions = { sourceBoundary?: string; validateManifest?: (manifest: SubappPackageManifest) => void | Promise<void> }

type CallbackContext = {
  readonly options: BuilderOptions
  readonly inspect?: (manifest: SubappPackageManifest, output: string) => Promise<unknown>
  readonly sign?: (packageHash: string) => SubappPackageSignature | Promise<SubappPackageSignature>
}

class RemotePackageBuilder implements SubappPackageBuilderApi {
  readonly #dataRoot: string
  readonly #buildWorker: string
  readonly #executable: string
  readonly #workerPath: string
  readonly #trust: SubappPackageTrustStore
  readonly #sign?: (packageHash: string) => SubappPackageSignature | Promise<SubappPackageSignature>
  readonly #pending = new Map<string, { resolve: (value: unknown) => void; reject: (error: Error) => void; timer: ReturnType<typeof setTimeout> }>()
  readonly #callbacks = new Map<string, CallbackContext>()
  readonly #idleMs: number
  readonly #intentionalExits = new WeakSet<UtilityProcess>()
  #child: UtilityProcess | undefined
  #spawned: Promise<void> | undefined
  #idleTimer: ReturnType<typeof setTimeout> | undefined
  #idleShutdown: Promise<void> | undefined
  #closing = false

  constructor(input: { dataRoot: string; buildWorker: string; executable: string; workerPath: string; trust?: SubappPackageTrustStore; sign?: (packageHash: string) => SubappPackageSignature | Promise<SubappPackageSignature>; idleMs?: number }) {
    this.#dataRoot = input.dataRoot
    this.#buildWorker = input.buildWorker
    this.#executable = input.executable
    this.#workerPath = input.workerPath
    this.#trust = input.trust ?? new SubappPackageTrustStore()
    this.#sign = input.sign
    this.#idleMs = input.idleMs ?? DEFAULT_PACKAGE_WORKER_IDLE_MS
  }

  #clearIdleTimer(): void {
    if (this.#idleTimer !== undefined) { clearTimeout(this.#idleTimer); this.#idleTimer = undefined }
  }

  #scheduleIdleShutdown(): void {
    this.#clearIdleTimer()
    if (this.#closing || this.#idleMs <= 0 || this.#child === undefined || this.#pending.size > 0 || this.#idleShutdown !== undefined) return
    this.#idleTimer = setTimeout(() => { this.#idleTimer = undefined; this.#stopIdleWorker() }, this.#idleMs)
    this.#idleTimer.unref?.()
  }

  #stopIdleWorker(): void {
    const child = this.#child
    if (child === undefined || this.#closing || this.#pending.size > 0 || this.#idleShutdown !== undefined) return
    this.#intentionalExits.add(child)
    let finish!: () => void
    const stopping = new Promise<void>(resolve => { finish = resolve })
    this.#idleShutdown = stopping
    const done = (): void => {
      if (this.#idleShutdown === stopping) this.#idleShutdown = undefined
      finish()
    }
    child.once("exit", done)
    if (process.env.PI_LOG_LEVEL === "debug") console.log("[subapp] package builder worker idle exit", { pid: child.pid })
    try { child.kill() } catch {
      if (this.#child === child) { this.#child = undefined; this.#spawned = undefined }
      done()
    }
  }

  #ensure(): Promise<void> {
    if (this.#idleShutdown !== undefined) return this.#idleShutdown.then(async () => await this.#ensure())
    if (this.#spawned !== undefined) return this.#spawned
    if (this.#closing) return Promise.reject(new Error("SubApp 包构建进程正在关闭。"))
    this.#clearIdleTimer()
    this.#spawned = new Promise<void>((resolve, reject) => {
      void import("electron").then(({ utilityProcess }) => {
        const child = utilityProcess.fork(this.#workerPath, [this.#dataRoot, this.#buildWorker, this.#executable], { serviceName: "WorkPi SubApp Builder", stdio: "pipe" })
        this.#child = child
        child.stderr?.on("data", data => console.error("[subapp-package-worker]", String(data).trim()))
        child.on("message", message => void this.#onMessage(message as PackageBuilderRpcMessage))
        child.on("exit", code => {
          const intentional = this.#intentionalExits.has(child)
          if (this.#child === child) {
            this.#child = undefined
            this.#spawned = undefined
            this.#clearIdleTimer()
          }
          if (!this.#closing && !intentional) console.error(`[subapp] SubApp 包构建进程意外退出（code ${code}）。`)
          const error = new Error(`SubApp 包构建进程已退出（code ${code}）。`)
          for (const pending of this.#pending.values()) { clearTimeout(pending.timer); pending.reject(error) }
          this.#pending.clear()
          this.#callbacks.clear()
        })
        child.once("spawn", () => {
          if (process.env.PI_LOG_LEVEL === "debug") console.log("[subapp] package builder worker spawned", { pid: child.pid })
          resolve()
        })
      }).catch(reject)
    })
    return this.#spawned
  }

  #post(message: PackageBuilderRpcMessage): void {
    if (this.#child === undefined) throw new Error("SubApp 包构建进程不可用。")
    this.#child.postMessage(message)
  }

  async #call<T>(method: string, args: unknown[], timeoutMs = 180_000): Promise<T> {
    await this.#ensure()
    const id = randomUUID()
    return await new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => { this.#pending.delete(id); reject(new Error(`SubApp 包构建操作超时：${method}`)) }, timeoutMs)
      this.#pending.set(id, {
        timer,
        resolve: value => { clearTimeout(timer); resolve(value as T) },
        reject: error => { clearTimeout(timer); reject(error) },
      })
      try { this.#post({ kind: "call", id, method, args }) }
      catch (error) { this.#pending.delete(id); clearTimeout(timer); reject(error) }
    })
  }

  async #onMessage(message: PackageBuilderRpcMessage): Promise<void> {
    if (message.kind === "response") {
      const pending = this.#pending.get(message.id)
      if (pending === undefined) return
      this.#pending.delete(message.id)
      if (message.ok) pending.resolve(message.value)
      else {
        const error = message.error.stage !== undefined
          ? new SubappBuildError(message.error.stage as never, message.error.message)
          : message.error.name === "SubappPackageError" || message.error.name === "SubappBuildError"
            ? new (await import("./package-store.ts")).SubappPackageError(message.error.message)
            : new Error(message.error.message)
        error.name = message.error.name
        pending.reject(error)
      }
      return
    }
    if (message.kind === "call") {
      try {
        const value = await this.#handleCallback(message.method, message.args)
        try { this.#post({ kind: "response", id: message.id, ok: true, value }) } catch { /* worker 已退出。 */ }
      } catch (error) {
        try { this.#post({ kind: "response", id: message.id, ok: false, error: { name: error instanceof Error ? error.name : "Error", message: error instanceof Error ? error.message : String(error) } }) } catch { /* worker 已退出。 */ }
      }
    }
  }

  async #handleCallback(method: string, args: unknown[]): Promise<unknown> {
    if (method === "sign") {
      const [, packageHash] = args as [string, string]
      if (this.#sign === undefined) throw new Error("当前构建未配置签名。")
      return await this.#sign(packageHash)
    }
    const [callbackId] = args as [string]
    const context = this.#callbacks.get(callbackId)
    if (context === undefined) throw new Error("SubApp 包构建回调上下文已失效。")
    if (method === "validateManifest") {
      const [, manifest] = args as [string, SubappPackageManifest]
      await context.options.validateManifest?.(manifest)
      return undefined
    }
    if (method === "inspectRuntime") {
      const [, manifest, directory] = args as [string, SubappPackageManifest, string]
      if (context.inspect === undefined) throw new Error("当前构建未配置运行诊断回调。")
      return await context.inspect(manifest, directory)
    }
    throw new Error(`未知的包构建回调：${method}`)
  }

  async #invoke(method: PackageBuilderMethod, manifest: SubappPackageManifest | undefined, source: string, options: BuilderOptions, inspect?: (manifest: SubappPackageManifest, output: string) => Promise<unknown>): Promise<unknown> {
    const callbackId = randomUUID()
    this.#clearIdleTimer()
    this.#callbacks.set(callbackId, { options, ...(inspect === undefined ? {} : { inspect }), ...(this.#sign === undefined ? {} : { sign: this.#sign }) })
    try {
      const input: PackageBuilderCallInput = {
        method, source,
        ...(manifest === undefined ? {} : { manifest }),
        options: options.sourceBoundary === undefined ? {} : { sourceBoundary: options.sourceBoundary },
        trust: this.#trust.config(),
        sign: this.#sign !== undefined,
      }
      const result = await this.#call<PackageBuilderCallResult>("build", [input, callbackId])
      return result
    } finally {
      this.#callbacks.delete(callbackId)
      this.#scheduleIdleShutdown()
    }
  }

  async buildAndPublish(manifest: SubappPackageManifest | undefined, source: string, options: BuilderOptions = {}): Promise<{ packageHash: string; directory: string; trust: SubappInstallCandidate["trust"]; manifest: SubappPackageManifest }> {
    const result = await this.#invoke("buildAndPublish", manifest, source, options) as Extract<PackageBuilderCallResult, { kind: "buildAndPublish" }>
    return { packageHash: result.packageHash, directory: result.directory, trust: result.trust, manifest: result.manifest }
  }

  async inspect(manifest: SubappPackageManifest | undefined, source: string, options: BuilderOptions = {}): Promise<SubappPackageManifest> {
    const result = await this.#invoke("inspect", manifest, source, options) as Extract<PackageBuilderCallResult, { kind: "inspect" }>
    return result.manifest
  }

  async inspectRuntime<T>(source: string, options: BuilderOptions, inspect: (manifest: SubappPackageManifest, output: string) => Promise<T>): Promise<T> {
    const result = await this.#invoke("inspectRuntime", undefined, source, options, inspect) as Extract<PackageBuilderCallResult, { kind: "inspectRuntime" }>
    return result.value as T
  }

  async close(): Promise<void> {
    this.#closing = true
    this.#clearIdleTimer()
    if (this.#idleShutdown !== undefined) await this.#idleShutdown.catch(() => {})
    if (this.#child !== undefined) {
      try { await this.#call("shutdown", [], 10_000) } catch { /* 忽略退出阶段错误。 */ }
      try { this.#child.kill() } catch { /* 已退出。 */ }
    }
    this.#child = undefined
    this.#spawned = undefined
  }
}

/** Electron 主进程优先把包构建编排放到 utilityProcess；其他运行环境回退本地实现。 */
export const createSubappPackageBuilder = (input: {
  dataRoot: string
  worker?: string
  sign?: (packageHash: string) => SubappPackageSignature | Promise<SubappPackageSignature>
  trust?: SubappPackageTrustStore
  executable?: string
  workerPath?: string
  idleMs?: number
}): SubappPackageBuilderApi => {
  const available = process.versions.electron !== undefined && input.workerPath !== undefined && existsSync(input.workerPath)
  if (!available) return new SubappPackageBuilder(input)
  try {
    return new RemotePackageBuilder({
      dataRoot: input.dataRoot,
      buildWorker: input.worker ?? "",
      executable: input.executable ?? process.execPath,
      workerPath: input.workerPath!,
      ...(input.trust === undefined ? {} : { trust: input.trust }),
      ...(input.sign === undefined ? {} : { sign: input.sign }),
      ...(input.idleMs === undefined ? {} : { idleMs: input.idleMs }),
    })
  } catch (error) {
    console.error("[subapp] 无法启动 SubApp 包构建 utilityProcess，回退主进程内编排。", error)
    return new SubappPackageBuilder(input)
  }
}
