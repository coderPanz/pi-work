import type { ModelThinkingLevel, PermissionMode, SubappAiSessionHistory, SubappAiSessionInfo, SubappAiSessionSendResult, SubappInstallation, SubappSdkRequest, ViewSnapshot } from "@pi/shared-types"
import { RESOURCE_LIMITS } from "@pi/shared-types"

import type { SubappAiProfile } from "./ai-session-manager.ts"
import type { SubappJobResource } from "./job-resource-governor.ts"
import type { SubappProjectWorkspaces } from "./project-workspace.ts"
import { SubappPackageError } from "./package-store.ts"
import { isServiceJson } from "./service-schema.ts"

export interface AiSessionDispatchDeps {
  open?: (input: { installation: SubappInstallation; sessionKey: string; profile: SubappAiProfile; modelId?: string; permissionMode?: PermissionMode }) => Promise<SubappAiSessionInfo>
  get?: (input: { installation: SubappInstallation; sessionId: string }) => Promise<SubappAiSessionInfo>
  configure?: (input: { installation: SubappInstallation; sessionId: string; instructions?: string | null; context?: unknown; modelId?: string | null; thinkingLevel?: ModelThinkingLevel | null; permissionMode?: PermissionMode | null }) => Promise<SubappAiSessionInfo>
  send?: (input: { installation: SubappInstallation; sessionId: string; input: string; modelId?: string; projectBindingId?: string; toolContext?: unknown; signal?: AbortSignal; jobId?: string; occurrenceId?: string; onProgress?: (snapshot: ViewSnapshot) => void }) => Promise<SubappAiSessionSendResult>
  abort?: (input: { installation: SubappInstallation; sessionId: string }) => Promise<void>
  history?: (input: { installation: SubappInstallation; sessionId: string; limit?: number }) => Promise<SubappAiSessionHistory>
  close?: (input: { installation: SubappInstallation; sessionId: string }) => Promise<void>
}

export interface AiDispatchDeps {
  aiModels?: (installation: SubappInstallation) => Promise<{ models: readonly { id: string; name: string }[]; modelId?: string }>
  aiSession?: AiSessionDispatchDeps
  charge?: (input: { installationId: string; jobId?: string; occurrenceId?: string; resource: SubappJobResource; amount: number; consumed?: boolean }) => void | Promise<void>
  projectWorkspaces?: SubappProjectWorkspaces
}


export async function dispatchAiOperation(
  input: { installation: SubappInstallation; source: "ui" | "service"; request: SubappSdkRequest; jobId?: string; occurrenceId?: string; signal?: AbortSignal; onAiProgress?: (snapshot: ViewSnapshot) => void },
  deps: AiDispatchDeps,
): Promise<unknown> {
  const { installation, request } = input
    if (request.operation.startsWith("ai.session.")) return await dispatchAiSessionOperation(input, deps)
    if (request.operation === "ai.models") {
      if (!installation.grant.capabilities.includes("ai.run")) throw new SubappPackageError("用户未授予 ai.run capability。")
      if (deps.aiModels === undefined) throw new SubappPackageError("Host 未配置 Subapp 模型目录。")
      return await deps.aiModels(installation)
    }
  throw new SubappPackageError("未知的 AI 操作。")
}

const requireAiCapability = (installation: SubappInstallation): void => {
  if (!installation.grant.capabilities.includes("ai.run")) throw new SubappPackageError("用户未授予 ai.run capability。")
}
const sessionString = (value: unknown, label: string, max = 128): string => {
  if (typeof value !== "string" || value.length === 0 || value.length > max || value.trim() !== value) throw new SubappPackageError(`${label} 无效。`)
  return value
}
const optionalModelId = (value: unknown): string | undefined => {
  if (value === undefined) return undefined
  if (typeof value !== "string" || value.length === 0 || value.length > 256 || value.trim() !== value) throw new SubappPackageError("AI 模型 ID 无效。")
  return value
}
const validateToolContext = (value: unknown): unknown => {
  if (value === undefined) return undefined
  if (!isServiceJson(value)) throw new SubappPackageError("AI toolContext 必须是有限大小和深度的 JSON。")
  let bytes: number
  try { bytes = Buffer.byteLength(JSON.stringify(value), "utf8") } catch { bytes = Number.POSITIVE_INFINITY }
  if (bytes > RESOURCE_LIMITS.subapp.aiToolContextBytes) throw new SubappPackageError(`AI toolContext 超过 ${Math.floor(RESOURCE_LIMITS.subapp.aiToolContextBytes / 1024)} KiB 限制。`)
  return value
}
const validateThinkingLevel = (value: unknown): ModelThinkingLevel | null | undefined => {
  if (value === undefined || value === null) return value as null | undefined
  const levels: readonly ModelThinkingLevel[] = ["off", "minimal", "low", "medium", "high", "xhigh", "max"]
  if (typeof value !== "string" || !(levels as readonly string[]).includes(value)) throw new SubappPackageError("AI 会话 thinkingLevel 无效。")
  return value as ModelThinkingLevel
}
const optionalPermissionMode = (value: unknown): PermissionMode | undefined => {
  if (value === undefined) return undefined
  if (value !== "ask" && value !== "auto" && value !== "full") throw new SubappPackageError("AI 会话 permissionMode 无效。")
  return value
}
const validateSessionInstructions = (value: unknown): string | null | undefined => {
  if (value === undefined || value === null) return value as null | undefined
  if (typeof value !== "string") throw new SubappPackageError("AI 会话 instructions 必须是字符串。")
  if (Buffer.byteLength(value, "utf8") > RESOURCE_LIMITS.subapp.aiPromptBytes) throw new SubappPackageError("AI 会话 instructions 超过大小限制。")
  return value
}

async function dispatchAiSessionOperation(
  input: { installation: SubappInstallation; source: "ui" | "service"; request: SubappSdkRequest; jobId?: string; occurrenceId?: string; signal?: AbortSignal; onAiProgress?: (snapshot: ViewSnapshot) => void },
  deps: AiDispatchDeps,
): Promise<unknown> {
  const { installation, request } = input
  requireAiCapability(installation)
  const session = deps.aiSession
  if (session === undefined) throw new SubappPackageError("Host 未配置统一 AI Session 能力。")
  if (request.operation === "ai.session.open") {
    if (session.open === undefined) throw new SubappPackageError("Host 未配置 AI Session 打开能力。")
    const sessionKey = sessionString(request.payload["sessionKey"], "AI 会话标识", 64)
    const profileRaw = request.payload["profile"]
    const profiles = ["analysis", "coding-readonly", "coding-workspace", "coding-git", "coding-networked", "automation"] as const
    const profile = profileRaw === undefined ? "analysis" : typeof profileRaw === "string" && (profiles as readonly string[]).includes(profileRaw) ? profileRaw as SubappAiProfile : (() => { throw new SubappPackageError("AI 会话 profile 无效。") })()
    const modelId = optionalModelId(request.payload["modelId"])
    const permissionMode = optionalPermissionMode(request.payload["permissionMode"])
    return await session.open({ installation, sessionKey, profile, ...(modelId === undefined ? {} : { modelId }), ...(permissionMode === undefined ? {} : { permissionMode }) })
  }
  if (request.operation === "ai.session.get") {
    if (session.get === undefined) throw new SubappPackageError("Host 未配置 AI Session 查询能力。")
    return await session.get({ installation, sessionId: sessionString(request.payload["sessionId"], "AI 会话 ID", 256) })
  }
  if (request.operation === "ai.session.configure") {
    if (session.configure === undefined) throw new SubappPackageError("Host 未配置 AI Session 配置能力。")
    const sessionId = sessionString(request.payload["sessionId"], "AI 会话 ID", 256)
    const instructions = validateSessionInstructions(request.payload["instructions"])
    const context = request.payload["context"] === null ? null : validateToolContext(request.payload["context"])
    const modelId = request.payload["modelId"] === null ? null : optionalModelId(request.payload["modelId"])
    const thinkingLevel = validateThinkingLevel(request.payload["thinkingLevel"])
    const permissionRaw = request.payload["permissionMode"]
    const permissionMode = permissionRaw === null ? null : optionalPermissionMode(permissionRaw)
    return await session.configure({
      installation, sessionId,
      ...(instructions === undefined ? {} : { instructions }),
      ...(context === undefined ? {} : { context }),
      ...(modelId === undefined ? {} : { modelId }),
      ...(thinkingLevel === undefined ? {} : { thinkingLevel }),
      ...(permissionMode === undefined ? {} : { permissionMode }),
    })
  }
  if (request.operation === "ai.session.send") {
    if (session.send === undefined) throw new SubappPackageError("Host 未配置 AI Session 发送能力。")
    const sessionId = sessionString(request.payload["sessionId"], "AI 会话 ID", 256)
    const inputText = request.payload["input"]
    if (typeof inputText !== "string" || inputText.length === 0 || Buffer.byteLength(inputText, "utf8") > RESOURCE_LIMITS.subapp.aiPromptBytes) throw new SubappPackageError("AI 会话输入无效或超过大小限制。")
    const modelId = optionalModelId(request.payload["modelId"])
    const projectBindingId = request.payload["projectBindingId"]
    if (projectBindingId !== undefined) {
      if (typeof projectBindingId !== "string" || projectBindingId.length === 0 || projectBindingId.length > 128) throw new SubappPackageError("项目工作区绑定 ID 无效。")
      if (!installation.grant.capabilities.includes("workspace.project")) throw new SubappPackageError("用户未授予 workspace.project capability。")
      if (deps.projectWorkspaces === undefined || await deps.projectWorkspaces.get(installation.installationId, projectBindingId) === undefined) throw new SubappPackageError("项目工作区绑定不存在或已移除。")
    }
    const toolContext = validateToolContext(request.payload["toolContext"])
    const result = await session.send({
      installation, sessionId, input: inputText,
      ...(modelId === undefined ? {} : { modelId }),
      ...(typeof projectBindingId === "string" ? { projectBindingId } : {}),
      ...(toolContext === undefined ? {} : { toolContext }),
      ...(input.signal === undefined ? {} : { signal: input.signal }),
      ...(input.jobId === undefined ? {} : { jobId: input.jobId }),
      ...(input.occurrenceId === undefined ? {} : { occurrenceId: input.occurrenceId }),
      ...(input.onAiProgress === undefined ? {} : { onProgress: input.onAiProgress }),
    })
    await deps.charge?.({ installationId: installation.installationId, jobId: input.jobId, occurrenceId: input.occurrenceId, resource: "aiTokens", amount: result.chargedTokens, consumed: true })
    if (Buffer.byteLength(result.output, "utf8") > RESOURCE_LIMITS.subapp.aiOutputBytes) throw new SubappPackageError("AI 输出超过 64 KiB 限制。")
    return result
  }
  if (request.operation === "ai.session.abort") {
    if (session.abort === undefined) throw new SubappPackageError("Host 未配置 AI Session 中断能力。")
    await session.abort({ installation, sessionId: sessionString(request.payload["sessionId"], "AI 会话 ID", 256) })
    return {}
  }
  if (request.operation === "ai.session.history") {
    if (session.history === undefined) throw new SubappPackageError("Host 未配置 AI Session 历史能力。")
    const limitRaw = request.payload["limit"]
    if (limitRaw !== undefined && (typeof limitRaw !== "number" || !Number.isInteger(limitRaw) || limitRaw < 1 || limitRaw > 200)) throw new SubappPackageError("AI 会话历史条数无效。")
    return await session.history({ installation, sessionId: sessionString(request.payload["sessionId"], "AI 会话 ID", 256), ...(typeof limitRaw === "number" ? { limit: limitRaw } : {}) })
  }
  if (request.operation === "ai.session.close") {
    if (session.close === undefined) throw new SubappPackageError("Host 未配置 AI Session 关闭能力。")
    await session.close({ installation, sessionId: sessionString(request.payload["sessionId"], "AI 会话 ID", 256) })
    return {}
  }
  throw new SubappPackageError("未知的 AI 会话操作。")
}
