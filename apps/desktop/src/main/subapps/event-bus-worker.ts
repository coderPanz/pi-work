/** SubApp 互联事件 utilityProcess：事件总线、授权路由与持久 outbox pump 运行在主进程之外。 */
import type { ParentPort } from "electron"
import type { SubappAppCallerTarget, SubappEventAccess, SubappEventAccessEntry, SubappEventMessage, SubappEventSubscriber, SubappJob } from "@pi/shared-types"

import { SubappEventBus } from "./event-bus.ts"
import type { AsyncStorageBroker } from "./storage-service.ts"
import type { StoredInstallation } from "./installation-store.ts"
import type { EventBusRpcMessage } from "./event-bus-protocol.ts"

const parentPort = (process as unknown as { parentPort?: ParentPort }).parentPort
if (parentPort === undefined) throw new Error("SubApp 事件总线 worker 必须在 Electron utilityProcess 中运行。")

const pending = new Map<string, { resolve: (value: unknown) => void; reject: (error: Error) => void }>()
const activeRuns = new Map<string, AbortController>()
let nextId = 0

const post = (message: EventBusRpcMessage): void => { parentPort!.postMessage(message) }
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
    // callbackId 与调用 id 相同，主进程用它关联可取消回调。
    post({ kind: "call", id, method, args: [callbackId, ...args] })
  })
}
const notifyMain = (method: string, args: unknown[]): void => { post({ kind: "notify", method, args }) }

const storageProxyFor = (installationId: string): AsyncStorageBroker => new Proxy({} as AsyncStorageBroker, {
  get: (_target, property: string) => property === "then" ? undefined : async (...args: unknown[]) => await callMain(`storage.${property}`, [installationId, ...args]),
})

const localSerial = new Map<string, Promise<void>>()
const serialize = async <T>(installationId: string, operation: () => Promise<T>): Promise<T> => {
  const previous = localSerial.get(installationId) ?? Promise.resolve()
  let release!: () => void
  const current = new Promise<void>(resolve => { release = resolve })
  localSerial.set(installationId, previous.then(() => current))
  await previous
  try { return await operation() } finally {
    release()
    if (localSerial.get(installationId) === current) localSerial.delete(installationId)
  }
}

const bus = new SubappEventBus({
  installations: {
    get: async id => await callMain<StoredInstallation | undefined>("installations.get", [id]),
    setAppMethodAccess: async (id, packageHash, method, granted, caller) => { await callMain("installations.setAppMethodAccess", [id, packageHash, method, granted, caller]) },
    rotateEventEpoch: async id => { await callMain("installations.rotateEventEpoch", [id]) },
  },
  runtimes: {
    interop: async id => await callMain("runtimes.interop", [id]),
    callEvent: async (target, message, executionId, signal) => await callMain("runtimes.callEvent", [target, message, executionId], signal),
  },
  jobs: {
    enqueue: async input => {
      const { onAccepted, ...rest } = input
      const job = await callMain<SubappJob>("jobs.enqueue", [rest])
      onAccepted?.(job)
      return job
    },
    cancelEventJobsBy: async match => { await callMain("jobs.cancelEventJobsBy", [match]) },
  },
  storage: async installationId => storageProxyFor(installationId),
  available: () => true,
  serialize,
})

const handleCall = async (method: string, args: unknown[]): Promise<unknown> => {
  switch (method) {
    case "resume": return await bus.resume(args[0] as StoredInstallation)
    case "suspend": return await bus.suspend(args[0] as string)
    case "close": return await bus.close()
    case "listAccess": return bus.listAccess(args[0] as string)
    case "setAccess": {
      const access = args[0] as SubappEventAccess
      const approvalId = args[1] as string | null
      const approve = approvalId === null ? false : async (entry: SubappEventAccessEntry) => await callMain<boolean>("approve", [approvalId, entry])
      return await bus.setAccess(access, approve)
    }
    case "listSources": return bus.listSources(args[0] as SubappEventSubscriber)
    case "subscribe": {
      const [owner, id, source, subscriber] = args as [number, unknown, unknown, SubappEventSubscriber]
      const send = (message?: SubappEventMessage): void => { notifyMain("sendLive", [owner, id, message]) }
      bus.subscribe(owner, id, source, subscriber, send)
      return undefined
    }
    case "unsubscribe": bus.unsubscribe(args[0] as number, args[1]); return undefined
    case "closeDocument": bus.closeDocument(args[0] as number); return undefined
    case "publish": return await bus.publish(args[0] as SubappAppCallerTarget, args[1], args[2], args[3] as AbortSignal | undefined, args[4] as never)
    case "kick": bus.kick(); return undefined
    case "canDelete": return await bus.canDelete(args[0] as SubappJob)
    case "canExecute": return bus.canExecute(args[0] as SubappJob)
    case "runJob": {
      const [runId, job] = args as [string, SubappJob]
      const controller = new AbortController()
      activeRuns.set(runId, controller)
      try { return await bus.runJob(job, controller.signal) } finally { activeRuns.delete(runId) }
    }
    case "abortRun": activeRuns.get(args[0] as string)?.abort(); return undefined
    case "shutdown": await bus.close(); return undefined
    default: throw new Error("未知的 SubApp 事件总线方法。")
  }
}

parentPort.on("message", (event: { data: unknown }) => {
  const message = event.data as EventBusRpcMessage
  if (message.kind === "response") {
    const waiting = pending.get(message.id)
    if (waiting === undefined) return
    pending.delete(message.id)
    if (message.ok) waiting.resolve(message.value)
    else { const error = new Error(message.error.message); error.name = message.error.name; waiting.reject(error) }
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
