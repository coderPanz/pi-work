import type { SubappAiToolActivity, SubappCapabilityName, ViewSnapshot } from "@pi/shared-types"
import { RESOURCE_LIMITS } from "@pi/shared-types"
import type { ModelRef } from "@earendil-works/pi-durable"

import { resolveAiSessionName, type SubappAiProfile, type SubappAiSessionManagerApi, type SubappAiSubappTools } from "./ai-session-manager.ts"
import type { SubappAiRunGovernor } from "./ai-run-governor.ts"
import { scopedCodingTools, type ScopedCodingTool } from "./scoped-coding-tools.ts"
import { createScopedAiToolProxies, type ScopedAiToolProxies } from "./scoped-tool-proxies.ts"

export interface SubappAiRunner {
  run(input: { sessionId: string; prompt: string; profile: SubappAiProfile; model?: ModelRef; allowedTools: readonly ScopedCodingTool[]; signal: AbortSignal; onProgress?: (snapshot: ViewSnapshot) => void; conversationId?: string; toolContext?: unknown; subappTools?: SubappAiSubappTools } & ScopedAiToolProxies): Promise<{ output: string; textOutput?: string; chargedTokens: number }>
}

/** 独立 Harness Runner：模型配置可复用，但 Conversation / Registry / Storage 绝不复用主 Agent。 */
export const createIsolatedHarnessRunner = (sessions: SubappAiSessionManagerApi, model: ModelRef | (() => ModelRef | undefined)): SubappAiRunner => ({
  async run(input) {
    const [installationId, sessionName] = input.sessionId.replace(/^subapp:/, "").split(":")
    if (installationId === undefined || sessionName === undefined) throw new Error("Subapp AI sessionId 无效。")
    const selected = input.model ?? (typeof model === "function" ? model() : model)
    if (selected === undefined) throw new Error("宿主未配置可用的 AI 模型。")
    return await sessions.runPrompt({
      installationId,
      name: sessionName,
      profile: input.profile,
      model: selected,
      prompt: input.prompt,
      signal: input.signal,
      ...(input.onProgress === undefined ? {} : { onProgress: input.onProgress }),
      ...(input.conversationId === undefined ? {} : { conversationId: input.conversationId }),
      ...(input.toolContext === undefined ? {} : { toolContext: input.toolContext }),
      ...(input.subappTools === undefined ? {} : { subappTools: input.subappTools }),
      ...createScopedAiToolProxies(input.allowedTools, input),
    })
  },
})

/** Service Runtime 的 Host AI 入口；runner 不可用时调用方必须拒绝，不能借用主 Agent。 */
export class SubappAiService {
  constructor(private readonly input: { sessions: SubappAiSessionManagerApi; governor: SubappAiRunGovernor; runner: SubappAiRunner }) {}

  async run(request: { installationId: string; sessionName: string; profile: SubappAiProfile; model?: ModelRef; prompt: string; grantedCapabilities: readonly SubappCapabilityName[]; signal?: AbortSignal; onProgress?: (snapshot: ViewSnapshot) => void; conversationId?: string; toolContext?: unknown; subappTools?: SubappAiSubappTools } & ScopedAiToolProxies): Promise<{ output: string; textOutput?: string; chargedTokens: number; activity: SubappAiToolActivity }> {
    request.signal?.throwIfAborted()
    if (request.prompt.length === 0 || request.prompt.length > RESOURCE_LIMITS.subapp.aiPromptBytes) throw new Error("Subapp AI prompt 无效或超过 32 KiB。")
    const sessionName = resolveAiSessionName(request.sessionName, request.conversationId)
    const lease = this.input.governor.acquire(request.installationId, sessionName)
    try {
      const signal = request.signal === undefined ? lease.signal : AbortSignal.any([lease.signal, request.signal])
      signal.throwIfAborted()
      const session = await this.input.sessions.openSession({ installationId: request.installationId, name: sessionName, profile: request.profile, grantedCapabilities: request.grantedCapabilities })
      signal.throwIfAborted()
      const allowedTools = scopedCodingTools(request.profile, request.grantedCapabilities)
      const activity = trackToolActivity(request)
      const result = await this.input.runner.run({
        sessionId: session.sessionId,
        prompt: request.prompt,
        profile: request.profile,
        ...(request.model === undefined ? {} : { model: request.model }),
        allowedTools,
        signal,
        ...(request.onProgress === undefined ? {} : { onProgress: request.onProgress }),
        ...(request.conversationId === undefined ? {} : { conversationId: request.conversationId }),
        ...(request.toolContext === undefined ? {} : { toolContext: request.toolContext }),
        ...(request.subappTools === undefined ? {} : { subappTools: request.subappTools }),
        ...createScopedAiToolProxies(allowedTools, activity.request),
      })
      signal.throwIfAborted()
      lease.close(result.chargedTokens)
      return { output: result.output, ...(result.textOutput === undefined ? {} : { textOutput: result.textOutput }), chargedTokens: result.chargedTokens, activity: activity.snapshot() }
    } catch (error) {
      lease.close(0)
      throw error
    }
  }
}

/** 只记录宿主代理实际成功的读写与 Git 状态结果，不信任模型输出中的自报字段。 */
const trackToolActivity = (request: Parameters<SubappAiService["run"]>[0]): { request: Parameters<SubappAiService["run"]>[0]; snapshot: () => SubappAiToolActivity } => {
  const readFiles = new Set<string>()
  const writtenFiles = new Set<string>()
  const gitChangedFiles = new Set<string>()
  const readWorkspace = request.readWorkspace === undefined ? undefined : async (filePath: string, signal: AbortSignal): Promise<string> => {
    const content = await request.readWorkspace!(filePath, signal)
    readFiles.add(filePath)
    return content
  }
  const writeWorkspace = request.writeWorkspace === undefined ? undefined : async (filePath: string, content: string, signal: AbortSignal): Promise<void> => {
    await request.writeWorkspace!(filePath, content, signal)
    writtenFiles.add(filePath)
  }
  const replaceWorkspace = request.replaceWorkspace === undefined ? undefined : async (filePath: string, expected: string, content: string, signal: AbortSignal): Promise<void> => {
    await request.replaceWorkspace!(filePath, expected, content, signal)
    writtenFiles.add(filePath)
  }
  const applyPatch = request.applyPatch === undefined ? undefined : async (operations: Parameters<NonNullable<ScopedAiToolProxies["applyPatch"]>>[0], signal: AbortSignal) => {
    const result = await request.applyPatch!(operations, signal)
    for (const filePath of result.changedFiles) writtenFiles.add(filePath)
    return result
  }
  const deleteFile = request.deleteFile === undefined ? undefined : async (filePath: string, signal: AbortSignal): Promise<void> => {
    await request.deleteFile!(filePath, signal)
    writtenFiles.add(filePath)
  }
  const renameFile = request.renameFile === undefined ? undefined : async (from: string, to: string, signal: AbortSignal): Promise<void> => {
    await request.renameFile!(from, to, signal)
    writtenFiles.add(from)
    writtenFiles.add(to)
  }
  const listDir = request.listDir === undefined ? undefined : async (dirPath: string | undefined, signal: AbortSignal): Promise<readonly string[]> => {
    return await request.listDir!(dirPath, signal)
  }
  const searchProject = request.searchProject === undefined ? undefined : async (query: string, dirPath: string | undefined, signal: AbortSignal): Promise<readonly string[]> => {
    const results = await request.searchProject!(query, dirPath, signal)
    for (const item of results) {
      const pathPart = item.includes(":") ? item.slice(0, item.indexOf(":")) : item
      if (pathPart.length > 0 && !pathPart.endsWith("/")) readFiles.add(pathPart)
    }
    return results
  }
  const gitStatus = request.gitStatus === undefined ? undefined : async (signal: AbortSignal): Promise<string> => {
    const status = await request.gitStatus!(signal)
    for (const filePath of parseGitStatusFiles(status)) gitChangedFiles.add(filePath)
    return status
  }
  const gitDiff = request.gitDiff === undefined ? undefined : async (relative: string | undefined, signal: AbortSignal): Promise<string> => {
    const diff = await request.gitDiff!(relative, signal)
    for (const filePath of parseGitDiffFiles(diff)) gitChangedFiles.add(filePath)
    return diff
  }
  const runReadOnlyCommand = request.runReadOnlyCommand === undefined ? undefined : async (program: string, args: readonly string[], signal: AbortSignal) => {
    const result = await request.runReadOnlyCommand!(program, args, signal)
    for (const filePath of readOnlyCommandFiles(program, args)) readFiles.add(filePath)
    return result
  }
  const runProjectCommand = request.runProjectCommand === undefined ? undefined : async (program: string, args: readonly string[], signal: AbortSignal) => {
    return await request.runProjectCommand!(program, args, signal)
  }
  const hostListDir = request.hostListDir === undefined ? undefined : async (dirPath: string | undefined, signal: AbortSignal) => await request.hostListDir!(dirPath, signal)
  const hostReadText = request.hostReadText === undefined ? undefined : async (filePath: string, signal: AbortSignal): Promise<string> => {
    const text = await request.hostReadText!(filePath, signal)
    readFiles.add(filePath)
    return text
  }
  const hostWriteText = request.hostWriteText === undefined ? undefined : async (filePath: string, content: string, signal: AbortSignal): Promise<void> => {
    await request.hostWriteText!(filePath, content, signal)
    writtenFiles.add(filePath)
  }
  const hostEditText = request.hostEditText === undefined ? undefined : async (filePath: string, oldText: string, newText: string, signal: AbortSignal): Promise<void> => {
    await request.hostEditText!(filePath, oldText, newText, signal)
    writtenFiles.add(filePath)
  }
  const hostRunShell = request.hostRunShell === undefined ? undefined : async (command: string, signal: AbortSignal) => await request.hostRunShell!(command, signal)
  const wrapped: Parameters<SubappAiService["run"]>[0] = {
    ...request,
    ...(readWorkspace === undefined ? {} : { readWorkspace }),
    ...(writeWorkspace === undefined ? {} : { writeWorkspace }),
    ...(replaceWorkspace === undefined ? {} : { replaceWorkspace }),
    ...(applyPatch === undefined ? {} : { applyPatch }),
    ...(deleteFile === undefined ? {} : { deleteFile }),
    ...(renameFile === undefined ? {} : { renameFile }),
    ...(listDir === undefined ? {} : { listDir }),
    ...(searchProject === undefined ? {} : { searchProject }),
    ...(gitStatus === undefined ? {} : { gitStatus }),
    ...(gitDiff === undefined ? {} : { gitDiff }),
    ...(runReadOnlyCommand === undefined ? {} : { runReadOnlyCommand }),
    ...(runProjectCommand === undefined ? {} : { runProjectCommand }),
    ...(hostListDir === undefined ? {} : { hostListDir }),
    ...(hostReadText === undefined ? {} : { hostReadText }),
    ...(hostWriteText === undefined ? {} : { hostWriteText }),
    ...(hostEditText === undefined ? {} : { hostEditText }),
    ...(hostRunShell === undefined ? {} : { hostRunShell }),
  }
  return {
    request: wrapped,
    snapshot: () => ({
      readFiles: [...readFiles],
      writtenFiles: [...writtenFiles],
      gitChangedFiles: [...gitChangedFiles],
    }),
  }
}

const parseGitStatusFiles = (status: string): string[] => {
  const files: string[] = []
  for (const line of status.split(/\r?\n/)) {
    if (line.length < 4) continue
    let name = line.slice(3).trim()
    const rename = name.match(/^(.*?) -> (.*)$/)
    if (rename !== null) name = rename[2]!.trim()
    if (name.startsWith('"') && name.endsWith('"')) name = name.slice(1, -1)
    if (name.length > 0) files.push(name)
  }
  return files
}

const parseGitDiffFiles = (diff: string): string[] => {
  const files: string[] = []
  for (const line of diff.split(/\r?\n/)) {
    const match = /^\+\+\+ (?:b\/)?(.+)$/.exec(line)
    if (match === null) continue
    const name = match[1]!.trim()
    if (name !== "/dev/null" && name.length > 0) files.push(name)
  }
  return files
}

const readOnlyCommandFiles = (program: string, args: readonly string[]): string[] => {
  const files: string[] = []
  let skipPattern = program === "grep"
  let afterSeparator = false
  for (const arg of args) {
    if (!afterSeparator && arg === "--") { afterSeparator = true; continue }
    if (!afterSeparator && arg.startsWith("-")) continue
    if (skipPattern) { skipPattern = false; continue }
    if (arg.length > 0 && !arg.includes("\n")) files.push(arg)
  }
  return files
}
