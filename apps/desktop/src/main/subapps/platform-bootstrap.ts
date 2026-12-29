import { createHash } from "node:crypto"
import path from "node:path"

import { dialog } from "electron"
import type { BrowserWindow } from "electron"
import type { ModelRef, Registry, ToolRegistration } from "@earendil-works/pi-durable"
import type { Models } from "@earendil-works/pi-ai"
import { createPiRegistry, type GatewayRuntimeConfig } from "@pi/core"
import type { SubappInstallation, SubappPackageSignature, ViewSnapshot } from "@pi/shared-types"

import type { SubappAgentWriteRequest } from "./agent-tools.ts"
import type { SubappEventBusApi } from "./event-bus.ts"
import { createSubappEventBus } from "./event-bus-service.ts"
import { configureSubappSharedCapabilities, configureSubappSharedChat, createElectronSubappJobExecutor, createElectronSubappToolRpc, ElectronSubappRuntimeFactory, installSubappProtocol } from "./electron-runtime-adapter.ts"
import { SubappInstallationStore } from "./installation-store.ts"
import { SubappInstaller } from "./installer.ts"
import { createSubappPackageBuilder } from "./package-builder-service.ts"
import { SubappInstallCandidateStore, SubappPackageError } from "./package-store.ts"
import { SubappRuntimeManager } from "./runtime-manager.ts"
import { SubappSdkBrokerDispatcher } from "./sdk-dispatcher.ts"
import { createSubappStorageProvider } from "./storage-service.ts"
import type { SubappAiSessionManagerApi } from "./ai-session-manager.ts"
import { createSubappAiSessionManager } from "./ai-session-service.ts"
import { SubappAiRunGovernor } from "./ai-run-governor.ts"
import { SubappAiModels } from "./ai-models.ts"
import { SubappAiWorkspaceWriter } from "./ai-workspace-writer.ts"
import { SubappAiCommandRunner } from "./ai-command-runner.ts"
import { createIsolatedHarnessRunner, SubappAiService } from "./ai-service.ts"
import { parseSubappAiSessionId } from "./ai-session-manager.ts"
import type { AiSessionDispatchDeps } from "./sdk-ai.ts"
import { SubappExtensionRegistry } from "./extension-registry.ts"
import { grantedSubappExtensionTools, type SubappToolRpc } from "./extension-proxy.ts"
import type { SubappHostOperations } from "./host-operations.ts"
import type { SubappJobSchedulerApi } from "./job-scheduler.ts"
import { createSubappJobScheduler } from "./job-scheduler-service.ts"
import { SubappJobResourceGovernor } from "./job-resource-governor.ts"
import { createSubappResourceLedger } from "./resource-ledger-service.ts"
import { SubappDiagnostics } from "./diagnostics.ts"
import { SubappStorageMigrations } from "./storage-migrations.ts"
import { SubappPackageTrustStore } from "./package-trust.ts"
import type { SubappKnowledgeGateway } from "./knowledge-gateway.ts"
import type { SubappAiProfile } from "./ai-session-manager.ts"
import type { PermissionMode } from "@pi/shared-types"
import type { ScopedAiToolProxies } from "./scoped-tool-proxies.ts"
import { ProjectWorkspace, SubappProjectCheckpoints, SubappProjectWorkspaces, type ProjectPatchOperation, type ProjectWorkspaceBinding } from "./project-workspace.ts"
import { createInheritedHostToolProxies, type InheritedHostConfirmation } from "./inherited-host-tools.ts"
import { SubappPlatform } from "./platform.ts"
import { resolvePackage } from "./platform-helpers.ts"

export type OpenSubappPlatformInput = {
  dataRoot: string
  host: BrowserWindow
  closeSubappBrowser?: (installationId: string) => void
  preload: string
  buildWorker: string
  storageWorker?: string
  resourceWorker?: string
  jobWorker?: string
  packageWorker?: string
  eventWorker?: string
  aiWorker?: string
  modelConfig?: () => Promise<GatewayRuntimeConfig | undefined>
  workspaceRoot: string
  model?: ModelRef
  defaultModel?: () => ModelRef | undefined
  models?: Models | (() => Models)
  registry?: Registry<ToolRegistration>
  hostVersion?: string
  packageTrust?: SubappPackageTrustStore
  loadPackageTrust?: () => Promise<SubappPackageTrustStore>
  prepareLocalBuild?: () => Promise<{ sign: (hash: string) => SubappPackageSignature; trust: SubappPackageTrustStore }>
  rotateLocalSigning?: () => Promise<void>
  hostOperations?: (context: {
    installations: SubappInstallationStore
    guards: {
      isHostUsable: () => boolean
      isPlatformClosing: () => boolean
      isInstallationBusy: (installationId: string) => boolean
      isUiVisible: (installationId: string) => boolean
    }
  }) => SubappHostOperations
  knowledge?: SubappKnowledgeGateway
}

const previewText = (value: string, max = 1200): string => value.length > max ? `${value.slice(0, max)}\n…（内容过长，已截断）` : value

/** 用共同前后缀生成供确认框查看的简明变更预览，不做完整 LCS。 */
const previewTextChange = (before: string, after: string, max = 1100): string => {
  const beforeLines = before.split(/\r?\n/)
  const afterLines = after.split(/\r?\n/)
  let prefix = 0
  while (prefix < beforeLines.length && prefix < afterLines.length && beforeLines[prefix] === afterLines[prefix]) prefix += 1
  let suffix = 0
  while (suffix < beforeLines.length - prefix && suffix < afterLines.length - prefix && beforeLines[beforeLines.length - 1 - suffix] === afterLines[afterLines.length - 1 - suffix]) suffix += 1
  const lines: string[] = []
  const contextStart = Math.max(0, prefix - 2)
  for (let index = contextStart; index < prefix; index += 1) lines.push(` ${beforeLines[index]}`)
  for (let index = prefix; index < beforeLines.length - suffix; index += 1) lines.push(`-${beforeLines[index]}`)
  for (let index = prefix; index < afterLines.length - suffix; index += 1) lines.push(`+${afterLines[index]}`)
  const tailEnd = Math.min(beforeLines.length, beforeLines.length - suffix + 2)
  for (let index = beforeLines.length - suffix; index < tailEnd; index += 1) lines.push(` ${beforeLines[index]}`)
  return previewText(lines.join("\n"), max)
}

const previewProjectPatch = (operations: readonly ProjectPatchOperation[]): string => operations.map((operation, index) => {
  if (operation.type === "create") return `[${index + 1}] 创建 ${operation.path}\n${previewText(operation.content, 700)}`
  if (operation.type === "replace") return `[${index + 1}] 替换 ${operation.path}\n${previewTextChange(operation.expected ?? "", operation.content)}`
  if (operation.type === "edit") return `[${index + 1}] 编辑 ${operation.path}\n- ${previewText(operation.oldText, 500)}\n+ ${previewText(operation.newText, 500)}`
  if (operation.type === "delete") return `[${index + 1}] 删除 ${operation.path}`
  if (operation.type === "rename") return `[${index + 1}] 重命名 ${operation.from} -> ${operation.to}`
  return `[${index + 1}] 创建目录 ${operation.path}`
}).join("\n\n")

/** 组装 SubApp 平台的依赖图；生命周期仍留在 SubappPlatform 内。 */
export const openSubappPlatform = async (input: OpenSubappPlatformInput): Promise<SubappPlatform> => {
  const hostRef = { current: input.host }
  configureSubappSharedChat(path.join(path.dirname(input.buildWorker), "shared-chat"))
  configureSubappSharedCapabilities(path.join(path.dirname(input.buildWorker), "capabilities"))
  installSubappProtocol()
  const installations = new SubappInstallationStore(input.dataRoot)
  const workspaceRoot = path.resolve(input.workspaceRoot)
  const workspaceId = createHash("sha256").update(workspaceRoot).digest("hex").slice(0, 24)
  const aiSessions: SubappAiSessionManagerApi = createSubappAiSessionManager({
    dataRoot: path.join(input.dataRoot, "subapps"),
    ...(input.models === undefined ? {} : { models: input.models }),
    ...(input.aiWorker === undefined ? {} : { workerPath: input.aiWorker }),
    ...(input.modelConfig === undefined ? {} : { loadModelConfig: input.modelConfig }),
  })
  const defaultModel = input.defaultModel ?? (() => input.model)
  const aiModels = new SubappAiModels(installations, input.models, defaultModel)
  const ai = input.model === undefined && input.models === undefined ? undefined : new SubappAiService({ sessions: aiSessions, governor: new SubappAiRunGovernor(), runner: createIsolatedHarnessRunner(aiSessions, defaultModel) })
  const jobResources = new SubappJobResourceGovernor({}, {
    dataRoot: input.dataRoot,
    ledger: createSubappResourceLedger({ dataRoot: input.dataRoot, ...(input.resourceWorker === undefined ? {} : { workerPath: input.resourceWorker }) }),
  })
  const diagnostics = new SubappDiagnostics(input.dataRoot)
  const migrations = new SubappStorageMigrations(input.dataRoot)
  const loadPackageTrust = input.loadPackageTrust ?? (async () => input.packageTrust ?? new SubappPackageTrustStore())
  const toolRpc = createElectronSubappToolRpc()
  const extensions = new SubappExtensionRegistry(input.registry ?? createPiRegistry(), toolRpc)
  const electronJobs = createElectronSubappJobExecutor()
  const eventBusRef: { current?: SubappEventBusApi } = {}
  const platformRef: { current?: SubappPlatform } = {}
  const jobs: SubappJobSchedulerApi = createSubappJobScheduler({
    dataRoot: input.dataRoot,
    ...(input.jobWorker === undefined ? {} : { workerPath: input.jobWorker }),
    executor: {
      ...electronJobs,
      execute: (job, signal, reportProgress) => job.eventDelivery !== undefined
        ? eventBusRef.current!.runJob(job, signal)
        : job.rpc === undefined
          ? electronJobs.execute(job, signal, reportProgress)
          : platformRef.current!.appRpc.runJob({ ...job, rpc: job.rpc }, signal),
    },
    canExecute: async (installationId, job): Promise<boolean> => {
      if (job.eventDelivery !== undefined) return !platformRef.current!.isRestoring() && await eventBusRef.current!.canExecute(job)
      const installation = await installations.get(installationId)
      return !platformRef.current!.isRestoring() && runtimes.status(installationId)?.service === "ready" && installation?.state === "ready" && installation.upgrade === undefined && installation.recovery === undefined && (job.origin !== "subapp" || installation.grant.capabilities.includes("jobs.manage")) && (job.idempotencyNamespace !== "outbox" || (installation.grant.capabilities.includes("storage.records") && sdk.canRunTransactionalEvent(installationId, job)))
    },
    canDelete: async job => job.eventDelivery !== undefined ? await eventBusRef.current!.canDelete(job) : await sdk.canDeleteJob(job),
    onEvent: event => { if (["succeeded", "failed", "cancelled"].includes(event.state)) void jobResources.releaseJob(event.jobId, event.occurrenceId).catch(error => console.error("[subapp] 释放资源账本失败", error)) },
    onOccurrenceFinished: event => { void jobResources.releaseJob(event.jobId, event.occurrenceId).catch(error => console.error("[subapp] 释放资源账本失败", error)) },
  })
  const workspaceWriter = new SubappAiWorkspaceWriter({ workspaceRoot, workspaceId, dataRoot: input.dataRoot, buildWorker: input.buildWorker, confirm: async request => {
    const stillValid = (): boolean => !request.signal.aborted && !hostRef.current.isDestroyed() && !platformRef.current!.isClosing() && !platformRef.current!.isInstallationBusy(request.installation.installationId)
    const authorized = async (): Promise<boolean> => {
      if (!stillValid()) return false
      const current = await installations.get(request.installation.installationId)
      const names = request.expected === undefined ? ["workspace.write" as const] : ["workspace.read" as const, "workspace.write" as const]
      return stillValid() && current?.state === "ready" && current.packageHash === request.installation.packageHash && current.grant.capabilities.includes("ai.run") && names.every(name => {
        const original = request.installation.grant.scopedCapabilities.find(capability => capability.name === name)
        const scope = current.grant.scopedCapabilities.find(capability => capability.name === name)
        return current.grant.capabilities.includes(name) && original !== undefined && scope !== undefined && original.scopes.every(value => scope.scopes.includes(value)) && scope.scopes.every(value => original.scopes.includes(value))
      })
    }
    if (!await authorized()) return undefined
    if ((request.permissionMode ?? "auto") !== "ask") return { revalidate: authorized, stillValid }
    const replacing = request.expected !== undefined
    const result = await dialog.showMessageBox(hostRef.current, {
      type: "warning", title: replacing ? "确认替换工作区文件" : "确认创建工作区文件", message: `${request.installation.packageId} 的 AI 请求${replacing ? "替换现有文件" : "创建新文件"}`,
      detail: replacing ? `路径：${request.relativePath}\n旧内容 SHA-256：${request.expectedHash}\n新内容 SHA-256：${request.contentHash}\n\n旧内容：\n${request.expected}\n\n新内容：\n${request.content}\n\n取消或中断时请检查文件；可能残留临时文件。` : `路径：${request.relativePath}\nSHA-256：${request.contentHash}\n\n文件内容：\n${request.content}\n\n只允许创建新文件，取消或中断时可能留下不完整文件。`,
      buttons: ["取消", replacing ? "替换文件" : "创建文件"], defaultId: 0, cancelId: 0, noLink: true, signal: request.signal,
    })
    return result.response === 1 && await authorized() ? { revalidate: authorized, stillValid } : undefined
  } })
  const commandRunner = new SubappAiCommandRunner({ workspaceRoot, workspaceId, dataRoot: input.dataRoot, confirm: async request => {
    const stillValid = (): boolean => !request.signal.aborted && !hostRef.current.isDestroyed() && !platformRef.current!.isClosing() && !platformRef.current!.isInstallationBusy(request.installation.installationId)
    const authorized = async (): Promise<boolean> => {
      if (!stillValid()) return false
      const current = await installations.get(request.installation.installationId)
      const names = request.kind === "read-only" ? ["command.run" as const, "workspace.read" as const] : ["command.run" as const]
      return stillValid() && current?.state === "ready" && current.packageHash === request.installation.packageHash && current.grant.capabilities.includes("ai.run") && names.every(name => {
        const original = request.installation.grant.scopedCapabilities.find(capability => capability.name === name)
        const scope = current.grant.scopedCapabilities.find(capability => capability.name === name)
        return current.grant.capabilities.includes(name) && original !== undefined && scope !== undefined && original.scopes.every(value => scope.scopes.includes(value)) && scope.scopes.every(value => original.scopes.includes(value))
      })
    }
    if (!await authorized()) return undefined
    if ((request.permissionMode ?? "auto") !== "ask") return { revalidate: authorized, stillValid }
    const result = await dialog.showMessageBox(hostRef.current, {
      type: "warning", title: request.kind === "git-status" ? "确认读取 Git 状态" : "确认执行只读命令", message: `${request.installation.packageId} 的 AI 请求${request.kind === "git-status" ? "读取工作区 Git 状态" : "运行只读系统命令"}`,
      detail: request.kind === "git-status" ? "执行只读 Git 状态命令，结果会提供给该应用的 AI 会话。只检查已跟踪文件，命令不能联网。" : `程序：${request.program}\n参数（JSON）：${JSON.stringify(request.args)}\n\n输出会提供给该应用的 AI 会话。命令可读取获授权工作区范围和运行所需系统目录，不能联网或写入文件。`,
      buttons: ["取消", "允许本次读取"], defaultId: 0, cancelId: 0, noLink: true, signal: request.signal,
    })
    return result.response === 1 && await authorized() ? { revalidate: authorized, stillValid } : undefined
  } })
  const storageProvider = createSubappStorageProvider({
    dataRoot: path.join(input.dataRoot, "subapps"),
    ...(input.storageWorker === undefined ? {} : { workerPath: input.storageWorker }),
  })
  const projectWorkspaces = new SubappProjectWorkspaces(input.dataRoot)
  const projectCheckpoints = new SubappProjectCheckpoints(input.dataRoot)
  const chooseProjectDirectory = async (): Promise<string | undefined> => {
    const result = await dialog.showOpenDialog(hostRef.current, {
      title: "选择项目工作区目录",
      properties: ["openDirectory", "createDirectory"],
    })
    return result.canceled ? undefined : result.filePaths[0]
  }
  const confirmProjectBindPath = async (request: { installation: SubappInstallation; rootPath: string; detail: string; signal?: AbortSignal }): Promise<boolean> => {
    if (hostRef.current.isDestroyed() || platformRef.current?.isClosing() === true || platformRef.current?.isInstallationBusy(request.installation.installationId) === true) return false
    const authorized = async (): Promise<boolean> => {
      const current = await installations.get(request.installation.installationId)
      return current?.state === "ready" && current.packageHash === request.installation.packageHash && current.grant.capabilities.includes("workspace.project")
    }
    if (!await authorized()) return false
    const result = await dialog.showMessageBox(hostRef.current, {
      type: "warning",
      title: "确认授权项目目录",
      message: `${request.installation.packageId} 请求访问本地项目目录`,
      detail: request.detail.slice(0, 2000),
      buttons: ["取消", "授权目录"],
      defaultId: 0,
      cancelId: 0,
      noLink: true,
      ...(request.signal === undefined ? {} : { signal: request.signal }),
    })
    return result.response === 1 && await authorized()
  }
  const confirmProjectOperation = async (request: { installation: SubappInstallation; binding: ProjectWorkspaceBinding; action: "revert" | "commit" | "branch" | "command" | "rollback"; detail: string; signal?: AbortSignal }): Promise<boolean> => {
    if (hostRef.current.isDestroyed() || platformRef.current?.isClosing() === true || platformRef.current?.isInstallationBusy(request.installation.installationId) === true) return false
    const authorized = async (): Promise<boolean> => {
      const current = await installations.get(request.installation.installationId)
      return current?.state === "ready" && current.packageHash === request.installation.packageHash && current.grant.capabilities.includes("workspace.project")
    }
    if (!await authorized()) return false
    const result = await dialog.showMessageBox(hostRef.current, {
      type: "warning",
      title: request.action === "commit" ? "确认 Git 提交" : request.action === "branch" ? "确认 Git 分支操作" : request.action === "command" ? "确认运行项目命令" : request.action === "rollback" ? "确认回滚 AI 运行" : "确认回滚项目文件",
      message: `${request.installation.packageId} 的${request.action === "commit" ? " Git 提交" : request.action === "branch" ? " Git 分支" : request.action === "command" ? "项目命令" : request.action === "rollback" ? " AI 运行回滚" : "文件回滚"}操作`,
      detail: request.detail.slice(0, 3500),
      buttons: ["取消", request.action === "commit" ? "提交" : request.action === "branch" ? "切换分支" : request.action === "command" ? "运行命令" : request.action === "rollback" ? "回滚此次运行" : "回滚文件"],
      defaultId: 0,
      cancelId: 0,
      noLink: true,
      ...(request.signal === undefined ? {} : { signal: request.signal }),
    })
    return result.response === 1 && await authorized()
  }
  const runSubappAi = ai === undefined ? undefined : async (request: {
    installation: SubappInstallation
    sessionName: string
    profile: SubappAiProfile
    prompt: string
    modelId?: string
    signal?: AbortSignal
    jobId?: string
    occurrenceId?: string
    onProgress?: (snapshot: ViewSnapshot) => void
    projectBindingId?: string
    conversationId?: string
    toolContext?: unknown
    permissionMode?: PermissionMode
  }) => {
    const permissionMode = request.permissionMode ?? "auto"
    const binding = request.projectBindingId === undefined ? undefined : await projectWorkspaces.get(request.installation.installationId, request.projectBindingId)
    if (request.projectBindingId !== undefined && binding === undefined) throw new SubappPackageError("项目工作区绑定不存在或已移除。")
    const project = binding === undefined ? undefined : new ProjectWorkspace(binding.rootPath)
    const assertProjectAuthorized = async (): Promise<void> => {
      const current = await installations.get(request.installation.installationId)
      if (current?.state !== "ready" || current.packageHash !== request.installation.packageHash || !current.grant.capabilities.includes("workspace.project"))
        throw new SubappPackageError("项目工作区授权已失效或安装已变化。")
    }
    const writableProfile = request.profile === "coding-workspace" || request.profile === "coding-git" || request.profile === "coding-networked" || request.profile === "automation"
    const checkpoint = project !== undefined && binding !== undefined && writableProfile
      ? await projectCheckpoints.begin(request.installation.installationId, binding.bindingId, binding.rootPath, request.jobId)
      : undefined
    const inheritedApproved = new Set<"write" | "shell">()
    const confirmInheritedHost = async (confirmation: InheritedHostConfirmation): Promise<boolean> => {
      confirmation.signal.throwIfAborted()
      if (permissionMode !== "ask") return true
      const current = await installations.get(request.installation.installationId)
      if (current?.state !== "ready" || current.packageHash !== request.installation.packageHash || hostRef.current.isDestroyed()) return false
      const key = confirmation.kind === "shell" ? "shell" : "write"
      if (inheritedApproved.has(key)) return true
      const result = await dialog.showMessageBox(hostRef.current, {
        type: "warning",
        title: confirmation.kind === "shell" ? "确认执行本机命令" : confirmation.kind === "edit" ? "确认编辑本机文件" : "确认写入本机文件",
        message: `${request.installation.packageId} 的本机操作`,
        detail: confirmation.detail.slice(0, 3500),
        buttons: ["取消", "允许本次操作"],
        defaultId: 0,
        cancelId: 0,
        noLink: true,
        checkboxLabel: confirmation.kind === "shell" ? "本次 AI 运行内允许执行本机命令，不再逐次确认" : "本次 AI 运行内允许本机文件写入，不再逐次确认",
        checkboxChecked: false,
        signal: confirmation.signal,
      })
      if (result.response !== 1 || confirmation.signal.aborted) return false
      if (result.checkboxChecked === true) inheritedApproved.add(key)
      return true
    }
    const inheritedProxies = createInheritedHostToolProxies({ workspaceRoot, confirm: confirmInheritedHost, permissionMode })
    const approvedForRun = new Set<"file-change" | "command">()
    const confirmProject = async (title: string, detail: string, signal: AbortSignal, category?: "file-change" | "command"): Promise<void> => {
      signal.throwIfAborted()
      await assertProjectAuthorized()
      if (permissionMode !== "ask") return
      if (category !== undefined && approvedForRun.has(category)) return
      if (hostRef.current.isDestroyed()) throw new SubappPackageError("主机窗口不可用，无法确认项目操作。")
      const result = await dialog.showMessageBox(hostRef.current, {
        type: "warning",
        title,
        message: `${request.installation.packageId} 的项目工作区操作`,
        detail: `${detail.slice(0, 3500)}`,
        buttons: ["取消", "允许本次操作"],
        defaultId: 0,
        cancelId: 0,
        noLink: true,
        ...(category === undefined ? {} : {
          checkboxLabel: category === "command" ? "本次 AI 运行内允许执行项目命令，不再逐次确认" : "本次 AI 运行内允许同类文件修改，不再逐次确认",
          checkboxChecked: false,
        }),
        signal,
      })
      if (result.response !== 1 || signal.aborted) throw new SubappPackageError("项目操作未获确认或已取消。")
      if (category !== undefined && result.checkboxChecked === true) approvedForRun.add(category)
      await assertProjectAuthorized()
    }
    const legacyProxies: ScopedAiToolProxies = {
      readWorkspace: async (filePath, signal) => {
        const result = await sdk.dispatch({ installation: request.installation, source: "service", request: { operation: "workspace.read", payload: { path: filePath } }, signal, jobId: request.jobId, occurrenceId: request.occurrenceId })
        if (typeof result !== "string") throw new SubappPackageError("工作区读取结果无效。")
        return result
      },
      writeWorkspace: async (filePath, content, signal) => {
        await workspaceWriter.write({ installation: request.installation, relativePath: filePath, content, signal, permissionMode })
      },
      replaceWorkspace: async (filePath, expected, content, signal) => {
        await workspaceWriter.replace({ installation: request.installation, relativePath: filePath, expected, content, signal, permissionMode })
      },
      gitStatus: async signal => {
        return await commandRunner.gitStatus({ installation: request.installation, signal, permissionMode })
      },
      runReadOnlyCommand: async (program, args, signal) => {
        return await commandRunner.runReadOnly({ installation: request.installation, program, args, signal, permissionMode })
      },
      fetchNetwork: async (url, signal) => {
        const result = await sdk.dispatch({ installation: request.installation, source: "service", request: { operation: "network.fetch", payload: { url, method: "GET" } }, signal, jobId: request.jobId, occurrenceId: request.occurrenceId })
        if (typeof result !== "object" || result === null || typeof (result as { status?: unknown }).status !== "number" || typeof (result as { body?: unknown }).body !== "string") throw new SubappPackageError("网络读取结果无效。")
        return result as { status: number; body: string }
      },
    }
    const projectProxies: ScopedAiToolProxies = project === undefined || binding === undefined ? {} : {
      readWorkspace: async (filePath, signal) => { await assertProjectAuthorized(); signal.throwIfAborted(); return await project.readText(filePath) },
      writeWorkspace: async (filePath, content, signal) => {
        await confirmProject("确认创建项目文件", `项目：${binding.name}\n路径：${filePath}\n内容字节：${Buffer.byteLength(content, "utf8")}\n\n内容预览：\n${previewText(content)}`, signal, "file-change")
        await checkpoint?.capturePaths([filePath])
        await project.createFile(filePath, content)
      },
      replaceWorkspace: async (filePath, expected, content, signal) => {
        await confirmProject("确认替换项目文件", `项目：${binding.name}\n路径：${filePath}\n旧内容字节：${Buffer.byteLength(expected, "utf8")}\n新内容字节：${Buffer.byteLength(content, "utf8")}\n\n变更预览：\n${previewTextChange(expected, content)}`, signal, "file-change")
        await checkpoint?.capturePaths([filePath])
        await project.replaceFile(filePath, expected, content)
      },
      applyPatch: async (operations, signal) => {
        const summary = operations.map(operation => {
          if (operation.type === "rename") return `rename ${operation.from} -> ${operation.to}`
          if (operation.type === "edit") return `edit ${operation.path}`
          return `${operation.type} ${operation.path ?? ""}`
        }).join("\n")
        await confirmProject("确认项目文件变更", `项目：${binding.name}\n操作：\n${summary}\n\n变更预览：\n${previewProjectPatch(operations)}`, signal, "file-change")
        const affected: string[] = []
        for (const operation of operations) {
          if (operation.type === "rename") affected.push(operation.from, operation.to)
          else if (operation.type !== "mkdir") affected.push(operation.path)
        }
        await checkpoint?.capturePaths(affected)
        return await project.applyPatch(operations)
      },
      deleteFile: async (filePath, signal) => {
        await confirmProject("确认删除项目文件", `项目：${binding.name}\n路径：${filePath}`, signal, "file-change")
        await checkpoint?.capturePaths([filePath])
        await project.deleteFile(filePath)
      },
      renameFile: async (from, to, signal) => {
        await confirmProject("确认重命名项目文件", `项目：${binding.name}\n${from} -> ${to}`, signal, "file-change")
        await checkpoint?.capturePaths([from, to])
        await project.renameFile(from, to)
      },
      listDir: async (dirPath, signal) => { await assertProjectAuthorized(); signal.throwIfAborted(); return await project.listTree(dirPath ?? "") },
      searchProject: async (query, dirPath, signal) => { await assertProjectAuthorized(); signal.throwIfAborted(); return await project.search(query, dirPath ?? "") },
      gitStatus: async signal => { await assertProjectAuthorized(); return (await project.gitStatus(signal)).status },
      gitDiff: async (relative, signal) => { await assertProjectAuthorized(); return (await project.gitDiff(relative, signal)).diff },
      runProjectCommand: async (program, args, signal) => {
        await confirmProject("确认执行项目命令", `项目：${binding.name}\n目录：${binding.rootPath}\n命令：${program} ${args.join(" ")}`, signal, "command")
        return await project.runCommand(program, args, signal)
      },
    }
    const proxies: ScopedAiToolProxies = project === undefined
      ? { ...legacyProxies, ...inheritedProxies }
      : { ...projectProxies, ...inheritedProxies, ...(legacyProxies.fetchNetwork === undefined ? {} : { fetchNetwork: legacyProxies.fetchNetwork }) }
    const manifestExtension = await resolvePackage(input.dataRoot, request.installation, await loadPackageTrust())
      .then(({ manifest }) => manifest.extension)
      .catch(error => { console.error("[subapp] 读取 Subapp Extension Manifest 失败", error); return undefined })
    const grantedTools = manifestExtension === undefined ? [] : grantedSubappExtensionTools(manifestExtension, request.installation.grant)
    const authorizedToolRpc: SubappToolRpc = {
      invoke: async (toolRequest, signal) => {
        if (manifestExtension === undefined) return { ok: false, code: "denied", message: "当前应用未声明 Subapp Tool。" }
        const current = await installations.get(request.installation.installationId)
        if (current?.state !== "ready" || current.packageHash !== request.installation.packageHash || !current.grant.capabilities.includes("ai.run"))
          return { ok: false, code: "denied", message: "Subapp AI 授权已失效或安装已变化。" }
        if (!grantedSubappExtensionTools(manifestExtension, current.grant).some(tool => tool.name === toolRequest.toolName))
          return { ok: false, code: "denied", message: "当前应用未授权该 Subapp Tool。" }
        return await toolRpc.invoke(toolRequest, signal)
      },
    }
    return await ai.run({
      installationId: request.installation.installationId,
      sessionName: request.sessionName,
      profile: request.profile,
      model: await aiModels.resolve(request.installation.installationId, request.modelId),
      prompt: request.prompt,
      grantedCapabilities: request.installation.grant.capabilities,
      ...(request.signal === undefined ? {} : { signal: request.signal }),
      ...(request.onProgress === undefined ? {} : { onProgress: request.onProgress }),
      ...(request.conversationId === undefined ? {} : { conversationId: request.conversationId }),
      ...(request.toolContext === undefined ? {} : { toolContext: request.toolContext }),
      ...(grantedTools.length === 0 ? {} : { subappTools: { packageId: request.installation.packageId, tools: grantedTools, rpc: authorizedToolRpc } }),
      ...proxies,
    })
  }
  const hostOperations: SubappHostOperations | undefined = input.hostOperations?.({
    installations,
    guards: {
      isHostUsable: () => !hostRef.current.isDestroyed(),
      isPlatformClosing: () => platformRef.current?.isClosing() === true,
      isInstallationBusy: installationId => platformRef.current?.isInstallationBusy(installationId) === true,
      isUiVisible: installationId => platformRef.current?.isUiVisible(installationId) === true,
    },
  })
  const aiSession: AiSessionDispatchDeps = {
    open: async ({ installation, sessionKey, profile, modelId, permissionMode }) => {
      if (modelId !== undefined) await aiModels.resolve(installation.installationId, modelId)
      const session = await aiSessions.openSession({ installationId: installation.installationId, name: sessionKey, profile, grantedCapabilities: installation.grant.capabilities, ...(permissionMode === undefined ? {} : { permissionMode }) })
      if (modelId !== undefined || permissionMode !== undefined) await aiSessions.configureSession({ installationId: installation.installationId, sessionId: session.sessionId, ...(modelId === undefined ? {} : { modelId }), ...(permissionMode === undefined ? {} : { permissionMode }) })
      return await aiSessions.sessionInfo(installation.installationId, session.sessionId)
    },
    get: async ({ installation, sessionId }) => await aiSessions.sessionInfo(installation.installationId, sessionId),
    configure: async ({ installation, sessionId, instructions, context, modelId, thinkingLevel, permissionMode }) => {
      if (typeof modelId === "string") await aiModels.resolve(installation.installationId, modelId)
      if (thinkingLevel !== undefined && thinkingLevel !== null) {
        const info = await aiSessions.sessionInfo(installation.installationId, sessionId)
        const levels = await aiModels.supportedThinkingLevels(installation.installationId, typeof modelId === "string" ? modelId : info.modelId)
        if (!levels.includes(thinkingLevel)) throw new SubappPackageError("当前模型不支持该思考强度。")
      }
      return await aiSessions.configureSession({
        installationId: installation.installationId, sessionId,
        ...(instructions === undefined ? {} : { instructions }),
        ...(context === undefined ? {} : { context }),
        ...(modelId === undefined ? {} : { modelId }),
        ...(thinkingLevel === undefined ? {} : { thinkingLevel }),
        ...(permissionMode === undefined ? {} : { permissionMode }),
      })
    },
    send: async ({ installation, sessionId, input, modelId, projectBindingId, toolContext, signal, jobId, occurrenceId, onProgress }) => {
      if (runSubappAi === undefined) throw new SubappPackageError("Host 未配置 Subapp AI runner。")
      const info = await aiSessions.sessionInfo(installation.installationId, sessionId)
      const resolvedModel = await aiModels.resolve(installation.installationId, modelId ?? info.modelId)
      const sessionName = parseSubappAiSessionId(installation.installationId, sessionId)
      const result = await runSubappAi({
        installation,
        sessionName,
        profile: info.profile,
        permissionMode: info.permissionMode ?? "auto",
        prompt: input,
        modelId: resolvedModel.modelId,
        ...(signal === undefined ? {} : { signal }),
        ...(jobId === undefined ? {} : { jobId }),
        ...(occurrenceId === undefined ? {} : { occurrenceId }),
        ...(onProgress === undefined ? {} : { onProgress }),
        ...(projectBindingId === undefined ? {} : { projectBindingId }),
        ...(toolContext === undefined ? {} : { toolContext }),
      })
      return {
        sessionId,
        output: result.output,
        ...(result.textOutput === undefined ? {} : { textOutput: result.textOutput }),
        modelId: resolvedModel.modelId,
        chargedTokens: result.chargedTokens,
        ...(result.activity === undefined ? {} : { activity: result.activity }),
      }
    },
    abort: async ({ installation, sessionId }) => {
      await aiSessions.abortSession(installation.installationId, sessionId)
    },
    history: async ({ installation, sessionId, limit }) => await aiSessions.sessionHistory(installation.installationId, sessionId, limit),
    close: async ({ installation, sessionId }) => {
      const sessionName = parseSubappAiSessionId(installation.installationId, sessionId)
      await aiSessions.closeSession(installation.installationId, sessionName)
    },
  }
  const sdk: SubappSdkBrokerDispatcher = new SubappSdkBrokerDispatcher(input.dataRoot, { id: workspaceId, root: workspaceRoot }, async usage => await jobResources.charge(usage), {
    scheduler: jobs,
    canEnqueue: async (installationId): Promise<boolean> => {
      const installation = await installations.get(installationId)
      return installation?.state === "ready" && installation.upgrade === undefined && installation.recovery === undefined && runtimes.status(installationId)?.service === "ready"
    },
    canDeliver: async (installationId): Promise<boolean> => {
      const installation = await installations.get(installationId)
      return !platformRef.current!.isRestoring() && installation?.state === "ready" && installation.upgrade === undefined && installation.recovery === undefined && runtimes.status(installationId)?.service === "ready" && installation.grant.capabilities.includes("jobs.manage") && installation.grant.capabilities.includes("storage.records")
    },
  }, (jobId, occurrenceId) => jobResources.beginJobRequest(jobId, occurrenceId), async installation => await aiModels.list(installation.installationId), (installation, url) => {
    if (!platformRef.current!.isUiVisible(installation.installationId)) throw new SubappPackageError("只有当前可见的子应用可以打开浏览器。")
    platformRef.current!.hostWindow().webContents.send("pi:subapps:browser-open", { installationId: installation.installationId, url })
  }, input.knowledge, storageProvider, projectWorkspaces, chooseProjectDirectory, confirmProjectOperation, projectCheckpoints, confirmProjectBindPath, hostOperations, aiSession)
  const onUiClose = { current: undefined as ((installationId: string) => void) | undefined }
  const runtimeFactory = new ElectronSubappRuntimeFactory({
    host: hostRef.current,
    preload: input.preload,
    resolvePackage: async installation => await resolvePackage(input.dataRoot, installation, await loadPackageTrust()),
    dispatcher: sdk,
    appRpc: () => platformRef.current!.appRpc,
    eventBus: () => eventBusRef.current!,
    // 只为获授权的子页面放宽嵌入限制，其余 CSP 仍由 Chromium 执行。
    onServiceCrash: (installationId, message, runtime) => {
      if (!runtimes.isCurrent(installationId, runtime) || platformRef.current!.isClosing()) return
      platformRef.current!.markCrashed(installationId)
      void jobs.pauseInstallation(installationId)
      const wasVisible = platformRef.current!.visibleInstallationId() === installationId
      try {
        platformRef.current!.closeUi(installationId)
        if (wasVisible && !platformRef.current!.hostWindow().isDestroyed()) platformRef.current!.hostWindow().webContents.send("pi:subapps:ui-closed", installationId)
      } catch (error) {
        console.error("[subapp] Service 崩溃后关闭界面失败", error)
      }
      void platformRef.current!.runInstallationOperation(installationId, async () => {
        if (!runtimes.isCurrent(installationId, runtime)) return
        await platformRef.current!.eventBus.suspend(installationId)
        await platformRef.current!.appRpc.suspend(installationId)
        await runtimes.fail(installationId, message, runtime)
      })
        .catch(error => console.error("[subapp] Service 崩溃处理失败", error))
    },
    onUiClose: installationId => onUiClose.current?.(installationId),
  })
  const runtimes: SubappRuntimeManager = new SubappRuntimeManager({
    installations,
    onStopped: installationId => extensions.uninstall(installationId),
    factory: runtimeFactory,
  })
  const eventBus = createSubappEventBus({
    installations,
    runtimes,
    jobs,
    storage: id => sdk.storageFor(id),
    available: id => !platformRef.current!.isClosing() && !platformRef.current!.isRestoring() && !platformRef.current!.isCrashed(id),
    serialize: (id, operation) => platformRef.current!.runInstallationOperation(id, operation),
  }, input.eventWorker)
  eventBusRef.current = eventBus
  sdk.bindEvents(eventBus)
  const candidates = new SubappInstallCandidateStore()
  const self = new SubappPlatform({
    host: hostRef.current,
    rebindRuntimeHost: next => { hostRef.current = next; runtimeFactory.rebindHost(next) },
    closeSubappBrowser: input.closeSubappBrowser,
    preload: input.preload,
    hostVersion: input.hostVersion ?? "0.0.0",
    dataRoot: input.dataRoot,
    ...(input.packageWorker === undefined ? {} : { packageWorker: input.packageWorker }),
    workspaceRoot,
    buildWorker: input.buildWorker,
    aiRunnerConfigured: () => ai !== undefined && defaultModel() !== undefined,
    aiModels,
    prepareLocalBuild: input.prepareLocalBuild,
    rotateLocalSigning: input.rotateLocalSigning,
    loadPackageTrust,
    installations,
    runtimes: runtimes,
    eventBus,
    candidates,
    builder: createSubappPackageBuilder({ dataRoot: input.dataRoot, worker: input.buildWorker, executable: process.execPath, trust: input.packageTrust, ...(input.packageWorker === undefined ? {} : { workerPath: input.packageWorker }) }),
    installer: new SubappInstaller({ candidates, installations }),
    sdk,
    aiSessions,
    extensions,
    jobs,
    jobResources,
    diagnostics,
    migrations,
  })
  platformRef.current = self
  const platform = self
  // 主对话工具只通过 App RPC 读取授权并发起调用；写方法每次执行都由用户确认。
  extensions.bindAgentTools({
    rpc: {
      listMethods: async installationId => await self.appRpc.listAgentMethods(installationId),
      call: async (request, signal) => await self.appRpc.call(request, signal, "agent"),
      jobStatus: async jobId => await self.appRpc.jobStatus(jobId, "agent"),
      cancelJob: async jobId => await self.appRpc.cancelJob(jobId, "agent"),
    },
    confirm: async (request: SubappAgentWriteRequest): Promise<boolean> => {
      if (self.isClosing() || hostRef.current.isDestroyed()) return false
      const { method } = request
      const preview = JSON.stringify(request.input, null, 2) ?? "null"
      const result = await dialog.showMessageBox(hostRef.current, {
        type: "warning",
        title: "确认 Agent 写入应用数据",
        message: `允许主对话 Agent 写入「${method.displayName}」的记录集合 ${method.writeCollection ?? "（未声明）"}？`,
        detail: `${method.packageId} · ${method.installationId}\n${method.method} · API v${method.apiVersion}\n${method.description}\n\n本次输入（JSON）：\n${preview.length > 1200 ? `${preview.slice(0, 1200)}…` : preview}`,
        buttons: ["取消", "允许本次写入"], defaultId: 0, cancelId: 0, noLink: true,
        ...(request.signal === undefined ? {} : { signal: request.signal }),
      })
      return result.response === 1 && request.signal?.aborted !== true
    },
  })
  onUiClose.current = installationId => {
    if (platform.visibleInstallationId() !== installationId) return
    platform.closeUi(installationId)
    if (!platform.hostWindow().isDestroyed()) platform.hostWindow().webContents.send("pi:subapps:ui-closed", installationId)
  }
  return platform
}
