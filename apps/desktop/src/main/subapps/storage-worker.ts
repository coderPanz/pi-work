/**
 * SubApp Storage utilityProcess：非 UI 的 SQLite / Blob 存储编排运行在主进程之外。
 * 只接受主进程 RPC，不执行 Subapp package 代码，也不暴露网络或文件路径给子应用。
 */
import type { ParentPort } from "electron"

import { StorageBroker } from "./storage-broker.ts"
import type { StorageBrokerQuotas } from "./storage-policy.ts"
import { storageBrokerMethods, type StorageWorkerRequest } from "./storage-protocol.ts"

const parentPort = (process as unknown as { parentPort?: ParentPort }).parentPort
if (parentPort === undefined) throw new Error("SubApp 存储 worker 必须在 Electron utilityProcess 中运行。")

const brokers = new Map<string, Promise<StorageBroker>>()
const methodSet = new Set<string>(storageBrokerMethods)

const reply = (message: unknown): void => { parentPort.postMessage(message) }
const serializeError = (error: unknown): { name: string; message: string } => ({
  name: error instanceof Error ? error.name : "Error",
  message: error instanceof Error ? error.message : String(error),
})

const getBroker = async (input: { dataRoot?: string; installationId: string; quotas?: Partial<StorageBrokerQuotas> }): Promise<StorageBroker> => {
  const existing = brokers.get(input.installationId)
  if (existing !== undefined) return await existing
  if (input.dataRoot === undefined) throw new Error("SubApp 存储尚未打开。")
  const opening = StorageBroker.open({
    dataRoot: input.dataRoot,
    installationId: input.installationId,
    ...(input.quotas === undefined ? {} : { quotas: input.quotas }),
  })
  brokers.set(input.installationId, opening)
  try { return await opening }
  catch (error) { if (brokers.get(input.installationId) === opening) brokers.delete(input.installationId); throw error }
}

parentPort.on("message", (event: { data: unknown }) => {
  void (async () => {
    const request = event.data as StorageWorkerRequest
    try {
      if (request.type === "open") {
        await getBroker(request)
        reply({ id: request.id, ok: true, value: undefined })
        return
      }
      if (request.type === "call") {
        const broker = await getBroker({ installationId: request.installationId })
        if (!methodSet.has(request.method)) throw new Error("Storage worker 方法不允许。")
        const method = (broker as unknown as Record<string, (...args: unknown[]) => unknown>)[request.method]!
        const value = await method.apply(broker, request.args)
        // 部分 SQLite 返回值可能是 BigInt；结构化传输前变成 number/string 不安全，直接保留可序列化值。
        reply({ id: request.id, ok: true, value })
        return
      }
      if (request.type === "close-installation") {
        const opening = brokers.get(request.installationId)
        brokers.delete(request.installationId)
        if (opening !== undefined) await (await opening).close().catch(() => {})
        reply({ id: request.id, ok: true, value: undefined })
        return
      }
      if (request.type === "delete-installation-data") {
        const opening = brokers.get(request.installationId)
        brokers.delete(request.installationId)
        if (opening !== undefined) await (await opening).close().catch(() => {})
        await StorageBroker.deleteInstallationData(request.dataRoot, request.installationId)
        reply({ id: request.id, ok: true, value: undefined })
        return
      }
      if (request.type === "shutdown") {
        await Promise.all([...brokers.values()].map(async opening => await (await opening).close().catch(() => {})))
        brokers.clear()
        reply({ id: request.id, ok: true, value: undefined })
        return
      }
      throw new Error("未知的 SubApp 存储请求。")
    } catch (error) {
      reply({ id: request.id, ok: false, error: serializeError(error) })
    }
  })()
})

