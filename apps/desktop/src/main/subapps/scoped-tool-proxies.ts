import type { CapabilityBroker, BrokerContext, CommandRule } from "./capability-broker.ts"
import type { ScopedCodingTool } from "./scoped-coding-tools.ts"
import type { ProjectCommandResult, ProjectPatchOperation } from "./project-workspace.ts"

export type ScopedCodingToolProxies = {
  readWorkspace?: (path: string) => Promise<string>
  writeWorkspace?: (path: string, content: string) => Promise<void>
  runCommand?: (command: CommandRule) => Promise<{ exitCode: number; stdout: string; stderr: string }>
  fetch?: (url: string, method?: string) => Promise<{ status: number; body: string }>
}

/** 实际 AI Session 只接入生产 Host 提供的受限代理。 */
export type ScopedAiToolProxies = {
  readWorkspace?: (path: string, signal: AbortSignal) => Promise<string>
  writeWorkspace?: (path: string, content: string, signal: AbortSignal) => Promise<void>
  replaceWorkspace?: (path: string, expected: string, content: string, signal: AbortSignal) => Promise<void>
  applyPatch?: (operations: readonly ProjectPatchOperation[], signal: AbortSignal) => Promise<{ changedFiles: readonly string[] }>
  deleteFile?: (path: string, signal: AbortSignal) => Promise<void>
  renameFile?: (from: string, to: string, signal: AbortSignal) => Promise<void>
  listDir?: (path: string | undefined, signal: AbortSignal) => Promise<readonly string[]>
  searchProject?: (query: string, path: string | undefined, signal: AbortSignal) => Promise<readonly string[]>
  gitStatus?: (signal: AbortSignal) => Promise<string>
  gitDiff?: (path: string | undefined, signal: AbortSignal) => Promise<string>
  runReadOnlyCommand?: (program: string, args: readonly string[], signal: AbortSignal) => Promise<ProjectCommandResult>
  runProjectCommand?: (program: string, args: readonly string[], signal: AbortSignal) => Promise<ProjectCommandResult>
  fetchNetwork?: (url: string, signal: AbortSignal) => Promise<{ status: number; body: string }>
  hostListDir?: (path: string | undefined, signal: AbortSignal) => Promise<readonly string[]>
  hostReadText?: (path: string, signal: AbortSignal) => Promise<string>
  hostWriteText?: (path: string, content: string, signal: AbortSignal) => Promise<void>
  hostEditText?: (path: string, oldText: string, newText: string, signal: AbortSignal) => Promise<void>
  hostRunShell?: (command: string, signal: AbortSignal) => Promise<{ exitCode: number; stdout: string; stderr: string }>
}

export const createScopedAiToolProxies = (allowedTools: readonly ScopedCodingTool[], available: ScopedAiToolProxies): ScopedAiToolProxies => {
  const allowed = new Set(allowedTools)
  return {
    ...(allowed.has("workspace.read") && available.readWorkspace !== undefined ? { readWorkspace: available.readWorkspace } : {}),
    ...(allowed.has("workspace.read") && available.listDir !== undefined ? { listDir: available.listDir } : {}),
    ...(allowed.has("workspace.read") && available.searchProject !== undefined ? { searchProject: available.searchProject } : {}),
    ...(allowed.has("workspace.write") && available.writeWorkspace !== undefined ? { writeWorkspace: available.writeWorkspace } : {}),
    ...(allowed.has("workspace.read") && allowed.has("workspace.write") && available.replaceWorkspace !== undefined ? { replaceWorkspace: available.replaceWorkspace } : {}),
    ...(allowed.has("workspace.patch") && available.applyPatch !== undefined ? { applyPatch: available.applyPatch } : {}),
    ...(allowed.has("workspace.manage") && available.deleteFile !== undefined ? { deleteFile: available.deleteFile } : {}),
    ...(allowed.has("workspace.manage") && available.renameFile !== undefined ? { renameFile: available.renameFile } : {}),
    ...((allowed.has("command.run") || allowed.has("project.git")) && available.gitStatus !== undefined ? { gitStatus: available.gitStatus } : {}),
    ...(allowed.has("project.git") && available.gitDiff !== undefined ? { gitDiff: available.gitDiff } : {}),
    ...(allowed.has("command.run") && allowed.has("workspace.read") && available.runReadOnlyCommand !== undefined ? { runReadOnlyCommand: available.runReadOnlyCommand } : {}),
    ...(allowed.has("project.command") && available.runProjectCommand !== undefined ? { runProjectCommand: available.runProjectCommand } : {}),
    ...(allowed.has("network.fetch") && available.fetchNetwork !== undefined ? { fetchNetwork: available.fetchNetwork } : {}),
    ...(allowed.has("host.read") && available.hostListDir !== undefined ? { hostListDir: available.hostListDir } : {}),
    ...(allowed.has("host.read") && available.hostReadText !== undefined ? { hostReadText: available.hostReadText } : {}),
    ...(allowed.has("host.write") && available.hostWriteText !== undefined ? { hostWriteText: available.hostWriteText } : {}),
    ...(allowed.has("host.write") && available.hostEditText !== undefined ? { hostEditText: available.hostEditText } : {}),
    ...(allowed.has("host.shell") && available.hostRunShell !== undefined ? { hostRunShell: available.hostRunShell } : {}),
  }
}

/** Host proxy 的唯一实现：所有实际 I/O 仍回到 CapabilityBroker，不能调用 Node 工具。 */
export const createScopedCodingToolProxies = (input: {
  allowedTools: readonly ScopedCodingTool[]
  broker: CapabilityBroker
  context: BrokerContext
}): ScopedCodingToolProxies => {
  const allowed = new Set(input.allowedTools)
  return {
    ...(allowed.has("workspace.read") ? { readWorkspace: async (path: string) => await input.broker.readWorkspace(input.context, path) } : {}),
    ...(allowed.has("workspace.write") ? { writeWorkspace: async (path: string, content: string) => await input.broker.writeWorkspace(input.context, path, content) } : {}),
    ...(allowed.has("command.run") ? { runCommand: async (command: CommandRule) => await input.broker.runCommand(input.context, command) } : {}),
    ...(allowed.has("network.fetch") ? { fetch: async (url: string, method = "GET") => {
      const response = await input.broker.fetch(input.context, { url, method })
      return { status: response.status, body: await response.text() }
    } } : {}),
  }
}
