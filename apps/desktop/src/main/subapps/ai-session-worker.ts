/** SubApp AI 会话 utilityProcess：独立 HarnessHost / SQLite / 模型调用，不接触主对话。 */
import type { ParentPort } from "electron"
import type { ModelRef } from "@earendil-works/pi-durable"
import { createRuntimeModels, type GatewayRuntimeConfig } from "@pi/core"

import { SubappAiSessionManager, type SubappContextSnapshot } from "./ai-session-manager.ts"
import type { AiProxyMethod, AiRunPromptWireInput, AiSessionRpcMessage } from "./ai-session-protocol.ts"
import type { SubappToolRpcRequest, SubappToolRpcResponse } from "./extension-proxy.ts"
import type { ScopedAiToolProxies } from "./scoped-tool-proxies.ts"

const parentPort = (process as unknown as { parentPort?: ParentPort }).parentPort
if (parentPort === undefined) throw new Error("SubApp AI worker 必须在 Electron utilityProcess 中运行。")
const dataRoot = process.argv[2]
if (dataRoot === undefined || dataRoot === "") throw new Error("SubApp AI worker 缺少 dataRoot。")

let currentModels = createRuntimeModels(undefined)
const sessions = new SubappAiSessionManager({ dataRoot, models: () => currentModels })
const pending = new Map<string, { resolve: (value: unknown) => void; reject: (error: Error) => void }>()
const runs = new Map<string, AbortController>()
let nextId = 0

const post = (message: AiSessionRpcMessage): void => { parentPort!.postMessage(message) }
const callMain = async <T>(method: string, args: unknown[], signal?: AbortSignal): Promise<T> => {
  const id = `w${++nextId}`
  const callbackId = id
  return await new Promise<T>((resolve, reject) => {
    const cleanup = (): void => { signal?.removeEventListener("abort", onAbort) }
    const onAbort = (): void => {
      pending.delete(id)
      cleanup()
      post({ kind: "notify", method: "cancelCallback", args: [callbackId] })
      reject(new Error("操作已取消。"))
    }
    if (signal?.aborted) { reject(new Error("操作已取消。")); return }
    signal?.addEventListener("abort", onAbort, { once: true })
    pending.set(id, {
      resolve: value => { cleanup(); resolve(value as T) },
      reject: error => { cleanup(); reject(error) },
    })
    post({ kind: "call", id, method, args: [callbackId, ...args] })
  })
}
const notifyMain = (method: string, args: unknown[]): void => { post({ kind: "notify", method, args }) }

const proxyFor = (runId: string, method: AiProxyMethod, signal: AbortSignal) => async (...args: unknown[]): Promise<unknown> => {
  const result = await callMain<unknown>("proxy", [runId, method, args], signal)
  return result
}

const handleCall = async (method: string, args: unknown[]): Promise<unknown> => {
  switch (method) {
    case "saveContextSnapshot": return await sessions.saveContextSnapshot(args[0] as string, args[1] as SubappContextSnapshot)
    case "readContextSnapshot": return await sessions.readContextSnapshot(args[0] as string, args[1] as string)
    case "openDefault": return await sessions.openDefault(args[0] as string, args[1] as SubappContextSnapshot | undefined)
    case "openSession": return await sessions.openSession(args[0] as Parameters<SubappAiSessionManager["openSession"]>[0])
    case "configureSession": return await sessions.configureSession(args[0] as Parameters<SubappAiSessionManager["configureSession"]>[0])
    case "sessionInfo": return await sessions.sessionInfo(args[0] as string, args[1] as string)
    case "sessionHistory": return await sessions.sessionHistory(args[0] as string, args[1] as string, args[2] as number | undefined)
    case "abortSession": await sessions.abortSession(args[0] as string, args[1] as string); return undefined
    case "closeSession": return await sessions.closeSession(args[0] as string, args[1] as string)
    case "closeInstallation": return await sessions.closeInstallation(args[0] as string)
    case "close": await sessions.close(); return undefined
    case "shutdown": await sessions.close(); return undefined
    case "abortRun": runs.get(args[0] as string)?.abort(); return undefined
    case "runPrompt": {
      const [input, modelConfig] = args as [AiRunPromptWireInput, GatewayRuntimeConfig | undefined]
      currentModels = createRuntimeModels(modelConfig)
      const controller = new AbortController()
      runs.set(input.runId, controller)
      try {
        const proxies: ScopedAiToolProxies = {}
        for (const method of input.proxyMethods) {
          const signal = controller.signal
          if (method === "readWorkspace") proxies.readWorkspace = async (path, _signal) => await proxyFor(input.runId, method, signal)(path) as string
          else if (method === "writeWorkspace") proxies.writeWorkspace = async (path, content, _signal) => { await proxyFor(input.runId, method, signal)(path, content) }
          else if (method === "replaceWorkspace") proxies.replaceWorkspace = async (path, expected, content, _signal) => { await proxyFor(input.runId, method, signal)(path, expected, content) }
          else if (method === "applyPatch") proxies.applyPatch = async (operations, _signal) => await proxyFor(input.runId, method, signal)(operations) as { changedFiles: readonly string[] }
          else if (method === "deleteFile") proxies.deleteFile = async (path, _signal) => { await proxyFor(input.runId, method, signal)(path) }
          else if (method === "renameFile") proxies.renameFile = async (from, to, _signal) => { await proxyFor(input.runId, method, signal)(from, to) }
          else if (method === "listDir") proxies.listDir = async (path, _signal) => await proxyFor(input.runId, method, signal)(path) as readonly string[]
          else if (method === "searchProject") proxies.searchProject = async (query, path, _signal) => await proxyFor(input.runId, method, signal)(query, path) as readonly string[]
          else if (method === "gitStatus") proxies.gitStatus = async (_signal) => await proxyFor(input.runId, method, signal)() as string
          else if (method === "gitDiff") proxies.gitDiff = async (path, _signal) => await proxyFor(input.runId, method, signal)(path) as string
          else if (method === "runReadOnlyCommand") proxies.runReadOnlyCommand = async (program, cmdArgs, _signal) => await proxyFor(input.runId, method, signal)(program, cmdArgs) as { exitCode: number; stdout: string; stderr: string }
          else if (method === "runProjectCommand") proxies.runProjectCommand = async (program, cmdArgs, _signal) => await proxyFor(input.runId, method, signal)(program, cmdArgs) as { exitCode: number; stdout: string; stderr: string }
          else if (method === "fetchNetwork") proxies.fetchNetwork = async (url, _signal) => await proxyFor(input.runId, method, signal)(url) as { status: number; body: string }
          else if (method === "hostListDir") proxies.hostListDir = async (path, _signal) => await proxyFor(input.runId, method, signal)(path) as readonly string[]
          else if (method === "hostReadText") proxies.hostReadText = async (path, _signal) => await proxyFor(input.runId, method, signal)(path) as string
          else if (method === "hostWriteText") proxies.hostWriteText = async (path, content, _signal) => { await proxyFor(input.runId, method, signal)(path, content) }
          else if (method === "hostEditText") proxies.hostEditText = async (path, oldText, newText, _signal) => { await proxyFor(input.runId, method, signal)(path, oldText, newText) }
          else if (method === "hostRunShell") proxies.hostRunShell = async (command, _signal) => await proxyFor(input.runId, method, signal)(command) as { exitCode: number; stdout: string; stderr: string }
          else { const exhaustive: never = method; throw new Error(`未知的 AI 代理方法：${String(exhaustive)}`) }
        }
        const subappTools = input.subappTools === undefined ? undefined : {
          packageId: input.subappTools.packageId,
          tools: input.subappTools.tools,
          rpc: {
            invoke: async (request: SubappToolRpcRequest, signal?: AbortSignal): Promise<SubappToolRpcResponse> =>
              await callMain<SubappToolRpcResponse>("subappTool", [input.runId, request], signal ?? controller.signal),
          },
        }
        return await sessions.runPrompt({
          installationId: input.installationId,
          name: input.name,
          ...(input.profile === undefined ? {} : { profile: input.profile as Parameters<typeof sessions.runPrompt>[0]["profile"] }),
          model: input.model as ModelRef,
          prompt: input.prompt,
          signal: controller.signal,
          onProgress: snapshot => notifyMain("progress", [input.runId, snapshot]),
          ...(input.conversationId === undefined ? {} : { conversationId: input.conversationId }),
          ...(input.toolContext === undefined ? {} : { toolContext: input.toolContext }),
          ...(subappTools === undefined ? {} : { subappTools }),
          ...proxies,
        })
      } finally { runs.delete(input.runId) }
    }
    default: throw new Error("未知的 SubApp AI 会话方法。")
  }
}

parentPort.on("message", (event: { data: unknown }) => {
  const message = event.data as AiSessionRpcMessage
  if (message.kind === "response") {
    const waiting = pending.get(message.id)
    if (waiting === undefined) return
    pending.delete(message.id)
    if (message.ok) waiting.resolve(message.value)
    else {
      const error = new Error(message.error.message)
      error.name = message.error.name
      waiting.reject(error)
    }
    return
  }
  if (message.kind === "call") {
    void (async () => {
      try {
        const value = await handleCall(message.method, message.args)
        post({ kind: "response", id: message.id, ok: true, value })
      } catch (error) {
        post({ kind: "response", id: message.id, ok: false, error: { name: error instanceof Error ? error.name : "Error", message: error instanceof Error ? error.message : String(error) } })
      }
    })()
  }
})
