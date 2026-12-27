import type { ModelRef } from "@earendil-works/pi-durable"
import type { SubappExtensionToolManifest, ViewSnapshot } from "@pi/shared-types"

export type AiSessionRpcMessage =
  | { kind: "call"; id: string; method: string; args: unknown[] }
  | { kind: "response"; id: string; ok: true; value?: unknown }
  | { kind: "response"; id: string; ok: false; error: { name: string; message: string } }
  | { kind: "notify"; method: string; args: unknown[] }

export const AI_PROXY_METHODS = [
  "readWorkspace",
  "writeWorkspace",
  "replaceWorkspace",
  "applyPatch",
  "deleteFile",
  "renameFile",
  "listDir",
  "searchProject",
  "gitStatus",
  "gitDiff",
  "runReadOnlyCommand",
  "runProjectCommand",
  "fetchNetwork",
  "hostListDir",
  "hostReadText",
  "hostWriteText",
  "hostEditText",
  "hostRunShell",
] as const

export type AiProxyMethod = (typeof AI_PROXY_METHODS)[number]

export type AiRunPromptWireInput = {
  runId: string
  installationId: string
  name: string
  profile?: string
  model: ModelRef
  prompt: string
  proxyMethods: readonly AiProxyMethod[]
  conversationId?: string
  toolContext?: unknown
  subappTools?: { packageId: string; tools: readonly SubappExtensionToolManifest[] }
}

export type AiRunProgressMessage = { readonly runId: string; readonly snapshot: ViewSnapshot }
