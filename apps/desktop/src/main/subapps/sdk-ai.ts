import type { SubappAiToolActivity, SubappInstallation, SubappSdkRequest, ViewSnapshot } from "@pi/shared-types"
import { RESOURCE_LIMITS } from "@pi/shared-types"

import type { SubappAiProfile } from "./ai-session-manager.ts"
import type { SubappJobResource } from "./job-resource-governor.ts"
import type { SubappProjectWorkspaces } from "./project-workspace.ts"
import { SubappPackageError } from "./package-store.ts"
import { isServiceJson, matchesServiceSchema, validateJsonSchema } from "./service-schema.ts"

export interface AiDispatchDeps {
  aiRun?: (input: { installation: SubappInstallation; sessionName: string; profile: SubappAiProfile; prompt: string; modelId?: string; signal?: AbortSignal; jobId?: string; occurrenceId?: string; onProgress?: (snapshot: ViewSnapshot) => void; projectBindingId?: string; conversationId?: string; toolContext?: unknown }) => Promise<{ output: string; textOutput?: string; chargedTokens: number; activity?: SubappAiToolActivity }>
  aiModels?: (installation: SubappInstallation) => Promise<{ models: readonly { id: string; name: string }[]; modelId?: string }>
  charge?: (input: { installationId: string; jobId?: string; occurrenceId?: string; resource: SubappJobResource; amount: number; consumed?: boolean }) => void | Promise<void>
  projectWorkspaces?: SubappProjectWorkspaces
}

const aiProfiles = ["analysis", "coding-readonly", "coding-workspace", "coding-git", "coding-networked", "automation"] as const
const isAiProfile = (value: string): value is SubappAiProfile => (aiProfiles as readonly string[]).includes(value)

export async function dispatchAiOperation(
  input: { installation: SubappInstallation; source: "ui" | "service"; request: SubappSdkRequest; jobId?: string; occurrenceId?: string; signal?: AbortSignal; onAiProgress?: (snapshot: ViewSnapshot) => void },
  deps: AiDispatchDeps,
): Promise<unknown> {
  const { installation, request } = input
    if (request.operation === "ai.models") {
      if (!installation.grant.capabilities.includes("ai.run")) throw new SubappPackageError("用户未授予 ai.run capability。")
      if (deps.aiModels === undefined) throw new SubappPackageError("Host 未配置 Subapp 模型目录。")
      return await deps.aiModels(installation)
    }
    if (request.operation === "ai.run") {
      if (input.source !== "service") throw new SubappPackageError("AI run 仅允许 Subapp Service Runtime 请求。")
      if (!installation.grant.capabilities.includes("ai.run")) throw new SubappPackageError("用户未授予 ai.run capability。")
      const sessionName = request.payload["sessionName"]
      const profile = request.payload["profile"]
      const prompt = request.payload["prompt"]
      if (typeof sessionName !== "string" || typeof profile !== "string" || typeof prompt !== "string" || !isAiProfile(profile)) throw new SubappPackageError("AI run 参数无效。")
      const modelId = request.payload["modelId"]
      if (modelId !== undefined && (typeof modelId !== "string" || modelId.length === 0 || modelId.length > 256 || modelId.trim() !== modelId)) throw new SubappPackageError("AI 模型 ID 无效。")
      const outputSchema = request.payload["outputSchema"]
      const validateOutput = Object.hasOwn(request.payload, "outputSchema")
      if (validateOutput) {
        if (!isServiceJson(outputSchema)) throw new SubappPackageError("AI 输出 schema 必须是有限大小和深度的 JSON。")
        try { validateJsonSchema(outputSchema) } catch { throw new SubappPackageError("AI 输出 schema 无效或包含不支持的约束。") }
      }
      if (deps.aiRun === undefined) throw new SubappPackageError("Host 未配置 Subapp AI runner。")
      const projectBindingId = request.payload["projectBindingId"]
      if (projectBindingId !== undefined) {
        if (typeof projectBindingId !== "string" || projectBindingId.length === 0 || projectBindingId.length > 128) throw new SubappPackageError("项目工作区绑定 ID 无效。")
        if (!installation.grant.capabilities.includes("workspace.project")) throw new SubappPackageError("用户未授予 workspace.project capability。")
        if (deps.projectWorkspaces === undefined || await deps.projectWorkspaces.get(installation.installationId, projectBindingId) === undefined) throw new SubappPackageError("项目工作区绑定不存在或已移除。")
      }
      const conversationId = request.payload["conversationId"]
      if (conversationId !== undefined && (typeof conversationId !== "string" || !/^[a-z0-9][a-z0-9-]{0,55}$/.test(conversationId))) throw new SubappPackageError("AI conversationId 无效。")
      const toolContext = request.payload["toolContext"]
      if (toolContext !== undefined) {
        if (!isServiceJson(toolContext)) throw new SubappPackageError("AI toolContext 必须是有限大小和深度的 JSON。")
        let contextBytes: number
        try { contextBytes = Buffer.byteLength(JSON.stringify(toolContext), "utf8") } catch { contextBytes = Number.POSITIVE_INFINITY }
        const maxContextBytes = RESOURCE_LIMITS.subapp.aiToolContextBytes
        if (contextBytes > maxContextBytes) throw new SubappPackageError(`AI toolContext 超过 ${Math.floor(maxContextBytes / 1024)} KiB 限制。`)
      }
      await deps.charge?.({ installationId: installation.installationId, jobId: input.jobId, occurrenceId: input.occurrenceId, resource: "aiTokens", amount: 0 })
      const result = await deps.aiRun({
        installation,
        sessionName,
        profile: profile as SubappAiProfile,
        prompt,
        ...(typeof modelId === "string" ? { modelId } : {}),
        signal: input.signal,
        jobId: input.jobId,
        occurrenceId: input.occurrenceId,
        onProgress: input.onAiProgress,
        ...(typeof projectBindingId === "string" ? { projectBindingId } : {}),
        ...(typeof conversationId === "string" ? { conversationId } : {}),
        ...(toolContext === undefined ? {} : { toolContext }),
      })
      await deps.charge?.({ installationId: installation.installationId, jobId: input.jobId, occurrenceId: input.occurrenceId, resource: "aiTokens", amount: result.chargedTokens, consumed: true })
      input.signal?.throwIfAborted()
      if (Buffer.byteLength(result.output, "utf8") > RESOURCE_LIMITS.subapp.aiOutputBytes) throw new SubappPackageError("AI 输出超过 64 KiB 限制。")
      if (validateOutput) {
        const output = result.textOutput ?? result.output
        let value: unknown
        try { value = JSON.parse(output) } catch { throw new SubappPackageError("AI 输出不是有效 JSON。") }
        if (!isServiceJson(value) || !matchesServiceSchema(value, outputSchema as Record<string, unknown>)) throw new SubappPackageError("AI 输出不符合声明的 schema。")
        return { output, ...(result.activity === undefined ? {} : { activity: result.activity }) }
      }
      return { output: result.output, ...(result.activity === undefined ? {} : { activity: result.activity }) }
    }
  throw new SubappPackageError("未知的 AI 操作。")
}
