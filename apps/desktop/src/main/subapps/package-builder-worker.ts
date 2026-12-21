/** SubApp 包构建编排 utilityProcess；真实快照与编译仍由受限 build worker 子进程执行。 */
import type { ParentPort } from "electron"
import type { SubappPackageManifest, SubappPackageSignature } from "@pi/shared-types"

import { SubappPackageBuilder, SubappBuildError } from "./package-builder.ts"
import { SubappPackageError } from "./package-store.ts"
import { SubappPackageTrustStore } from "./package-trust.ts"
import type { PackageBuilderCallInput, PackageBuilderCallResult, PackageBuilderRpcMessage } from "./package-builder-protocol.ts"

const parentPort = (process as unknown as { parentPort?: ParentPort }).parentPort
if (parentPort === undefined) throw new Error("SubApp 包构建 worker 必须在 Electron utilityProcess 中运行。")
const dataRoot = process.argv[2]
const buildWorker = process.argv[3]
const executable = process.argv[4]
if (dataRoot === undefined || dataRoot === "" || buildWorker === undefined || buildWorker === "") throw new Error("SubApp 包构建 worker 缺少参数。")

const pending = new Map<string, { resolve: (value: unknown) => void; reject: (error: Error) => void }>()
let nextId = 0
const post = (message: PackageBuilderRpcMessage): void => { parentPort!.postMessage(message) }
const callMain = async <T>(method: string, args: unknown[]): Promise<T> => {
  const id = `w${++nextId}`
  return await new Promise<T>((resolve, reject) => {
    pending.set(id, { resolve: value => resolve(value as T), reject })
    post({ kind: "call", id, method, args })
  })
}

parentPort.on("message", (event: { data: unknown }) => {
  const message = event.data as PackageBuilderRpcMessage
  if (message.kind === "response") {
    const waiting = pending.get(message.id)
    if (waiting === undefined) return
    pending.delete(message.id)
    if (message.ok) waiting.resolve(message.value)
    else {
      const error = message.error.stage !== undefined
        ? new SubappBuildError(message.error.stage as never, message.error.message)
        : message.error.name === "SubappPackageError" || message.error.name === "SubappBuildError"
          ? new SubappPackageError(message.error.message)
          : new Error(message.error.message)
      error.name = message.error.name
      waiting.reject(error)
    }
    return
  }
  if (message.kind === "call") {
    void (async () => {
      try {
        if (message.method === "shutdown") {
          post({ kind: "response", id: message.id, ok: true, value: undefined })
          return
        }
        const value = await handleBuild(message.method, message.args)
        post({ kind: "response", id: message.id, ok: true, value })
      } catch (error) {
        post({ kind: "response", id: message.id, ok: false, error: {
          name: error instanceof Error ? error.name : "Error",
          message: error instanceof Error ? error.message : String(error),
          ...(error instanceof SubappBuildError ? { stage: error.stage } : {}),
        } })
      }
    })()
  }
})

const handleBuild = async (method: string, args: unknown[]): Promise<unknown> => {
  if (method !== "build") throw new Error("未知的 SubApp 包构建方法。")
  const [input, callbackId] = args as [PackageBuilderCallInput, string]
  const trust = new SubappPackageTrustStore(input.trust)
  const sign = input.sign
    ? async (packageHash: string): Promise<SubappPackageSignature> => await callMain<SubappPackageSignature>("sign", [callbackId, packageHash])
    : undefined
  const builder = new SubappPackageBuilder({ dataRoot, worker: buildWorker, trust, ...(sign === undefined ? {} : { sign }), ...(executable === undefined ? {} : { executable }) })
  const options = {
    ...(input.options.sourceBoundary === undefined ? {} : { sourceBoundary: input.options.sourceBoundary }),
    validateManifest: async (manifest: SubappPackageManifest) => {
      await callMain("validateManifest", [callbackId, manifest])
    },
  }
  if (input.method === "buildAndPublish") {
    return { kind: "buildAndPublish", ...await builder.buildAndPublish(input.manifest, input.source, options) } satisfies PackageBuilderCallResult
  }
  if (input.method === "inspect") {
    return { kind: "inspect", manifest: await builder.inspect(input.manifest, input.source, options) } satisfies PackageBuilderCallResult
  }
  if (input.method === "inspectRuntime") {
    const value = await builder.inspectRuntime(input.source, options, async (manifest, directory) => await callMain("inspectRuntime", [callbackId, manifest, directory]))
    return { kind: "inspectRuntime", value } satisfies PackageBuilderCallResult
  }
  throw new Error("未知的 SubApp 包构建操作。")
}
