import { randomUUID } from "node:crypto"
import { RESOURCE_LIMITS } from "@pi/shared-types"

import type { JsonValue } from "@earendil-works/chord"
import type { SubappExtensionManifest as StaticExtensionManifest, SubappExtensionToolManifest as StaticExtensionToolManifest, SubappGrant } from "@pi/shared-types"
import { defineExtension, defineTool } from "@earendil-works/pi-durable"
import type { Extension, ToolRegistration } from "@earendil-works/pi-durable"
import type { TSchema } from "typebox"
import { Type } from "typebox"

import { toToolSchema } from "./agent-tools.ts"

export interface SubappExtensionToolManifest {
  /** package 内的静态名称；Host 会添加 user.<packageId>. 前缀。 */
  name: string
  description: string
  parameters: TSchema
  timeoutMs?: number
  maxResultBytes?: number
}

export interface SubappExtensionManifest {
  packageId: string
  installationId: string
  tools: readonly SubappExtensionToolManifest[]
}

export interface SubappToolRpcRequest {
  installationId: string
  packageId: string
  toolName: string
  requestId: string
  args: unknown
  timeoutMs?: number
  maxResultBytes?: number
  runId?: string
  sessionName?: string
  profile?: string
  conversationId?: string
  toolContext?: unknown
}

export type SubappToolRpcResponse =
  | { ok: true; output: string; structuredOutput: JsonValue }
  | { ok: false; code: "runtime_unavailable" | "timeout" | "denied" | "cancelled" | "failed"; message: string }

/** Host 与 sandboxed Service Runtime 之间唯一的 tool 调用出口。 */
export interface SubappToolRpc {
  invoke(request: SubappToolRpcRequest, signal?: AbortSignal): Promise<SubappToolRpcResponse>
}

const packageIdPattern = /^[a-z][a-z0-9-]{0,63}$/
const installationIdPattern = /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,127}$/
const toolNamePattern = /^[a-z][a-z0-9_]{0,63}$/
const maxTools = 16
const maxResultBytes = RESOURCE_LIMITS.subapp.toolResultBytes
const maxToolTimeoutMs = 60_000

const errorResult = (code: string, message: string) => ({
  isError: true,
  output: [{ type: "text" as const, text: `[${code}] ${message}` }],
  structuredOutput: { ok: false, code, message },
})

const resultSize = (value: unknown): number => {
  try {
    return Buffer.byteLength(JSON.stringify(value), "utf8")
  } catch {
    return Number.POSITIVE_INFINITY
  }
}

/** 将已安装实例的静态 descriptor 与最终 grant 求交集，未授权 Tool 不会出现在任何 Agent registry。 */
export const grantedSubappExtensionTools = (
  extension: StaticExtensionManifest,
  grant: SubappGrant,
): readonly StaticExtensionToolManifest[] => {
  const granted = new Set(grant.capabilities)
  return extension.tools.filter(tool => tool.requiredCapabilities.every(capability => capability === "network.fetch" || capability === "network.directFetch" || granted.has(capability)))
}

/** 将已安装实例的静态 descriptor 与最终 grant 求交集后注册代理。 */
export const createInstalledSubappExtensionProxy = (input: {
  packageId: string
  installationId: string
  extension: StaticExtensionManifest
  grant: SubappGrant
  rpc: SubappToolRpc
}): Extension<ToolRegistration> | undefined => {
  const tools = grantedSubappExtensionTools(input.extension, input.grant)
  if (tools.length === 0) return undefined
  return createSubappJsonExtensionProxy({
    packageId: input.packageId,
    installationId: input.installationId,
    tools,
  }, input.rpc)
}

/** 静态 JSON Schema descriptor 转为 pi-durable extension；Schema 不合法时退回无约束参数以兼容旧包。 */
export const createSubappJsonExtensionProxy = (input: {
  packageId: string
  installationId: string
  tools: readonly StaticExtensionToolManifest[]
}, rpc: SubappToolRpc): Extension<ToolRegistration> | undefined => {
  if (input.tools.length === 0) return undefined
  const tools = input.tools.map(tool => ({
    name: tool.name,
    description: tool.description,
    parameters: toToolSchema(tool.parameters) ?? Type.Any(),
    ...(tool.timeoutMs === undefined ? {} : { timeoutMs: tool.timeoutMs }),
    ...(tool.maxResultBytes === undefined ? {} : { maxResultBytes: tool.maxResultBytes }),
  }))
  return createSubappExtensionProxy({
    packageId: input.packageId,
    installationId: input.installationId,
    tools,
  }, rpc)
}

/**
 * 仅由静态 manifest 创建 pi-durable extension。它从不 import 或执行 package 中的 JS callback；
 * 工具调用统一转发给 sandboxed Service Runtime，并把结构化结果返回 Harness。
 */
export const createSubappExtensionProxy = (
  manifest: SubappExtensionManifest,
  rpc: SubappToolRpc,
): Extension<ToolRegistration> => {
  validateManifest(manifest)
  const tools = manifest.tools.map(descriptor => {
    const publicName = `user.${manifest.packageId}.${descriptor.name}`
    const limitBytes = descriptor.maxResultBytes ?? maxResultBytes
    return defineTool({
      name: publicName,
      description: descriptor.description,
      parameters: descriptor.parameters,
      structuredOutputSchema: Type.Any(),
      replay: "unsafe",
      executionMode: "sequential",
      async execute(args, _api, context) {
        const response = await rpc.invoke({
          installationId: manifest.installationId,
          packageId: manifest.packageId,
          toolName: descriptor.name,
          requestId: randomUUID(),
          args,
          ...(descriptor.timeoutMs === undefined ? {} : { timeoutMs: descriptor.timeoutMs }),
          maxResultBytes: limitBytes,
        }, context.abortSignal)
        if (!response.ok) return errorResult(response.code, response.message)
        if (typeof response.output !== "string") return errorResult("failed", "Subapp Tool 未返回文本结果。")
        if (Buffer.byteLength(response.output, "utf8") > limitBytes)
          return errorResult("result_too_large", "Subapp tool 返回的文本结果超过 Host 上限。")
        const structuredOutput = { ok: true, result: response.structuredOutput }
        if (resultSize(structuredOutput) > limitBytes)
          return errorResult("result_too_large", "Subapp tool 返回的结构化结果超过 Host 上限。")
        return {
          output: [{ type: "text" as const, text: response.output }],
          structuredOutput,
        }
      },
    })
  })
  return defineExtension({ name: `subapp-proxy-${manifest.installationId}`, tools })
}

const validateManifest = (manifest: SubappExtensionManifest): void => {
  if (!packageIdPattern.test(manifest.packageId)) throw new Error("Subapp Extension Manifest packageId 无效。")
  if (!installationIdPattern.test(manifest.installationId)) throw new Error("Subapp Extension Manifest installationId 无效。")
  if (manifest.tools.length === 0 || manifest.tools.length > maxTools)
    throw new Error("Subapp Extension Manifest 的 tool 数量不在允许范围。")
  const seen = new Set<string>()
  for (const tool of manifest.tools) {
    if (!toolNamePattern.test(tool.name) || seen.has(tool.name))
      throw new Error("Subapp Extension Manifest 包含无效或重复的 tool 名称。")
    if (tool.description.trim() === "") throw new Error("Subapp Extension Manifest tool 必须有描述。")
    if (tool.timeoutMs !== undefined && (!Number.isInteger(tool.timeoutMs) || tool.timeoutMs < 1 || tool.timeoutMs > maxToolTimeoutMs))
      throw new Error("Subapp Extension Manifest tool timeout 超出范围。")
    if (tool.maxResultBytes !== undefined && (!Number.isInteger(tool.maxResultBytes) || tool.maxResultBytes < 1 || tool.maxResultBytes > maxResultBytes))
      throw new Error("Subapp Extension Manifest tool 结果大小限制无效。")
    seen.add(tool.name)
  }
}
