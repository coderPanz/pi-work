import { createHash } from "node:crypto"
import path from "node:path"

import { dialog } from "electron"
import type { BrowserWindow } from "electron"
import type { ModelRef, Registry, ToolRegistration } from "@earendil-works/pi-durable"
import type { Models } from "@earendil-works/pi-ai"
import { createPiRegistry, type GatewayRuntimeConfig } from "@pi/core"
import type { SubappPackageSignature, SubappWeeklyDraft } from "@pi/shared-types"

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
import { SubappExtensionRegistry } from "./extension-registry.ts"
import type { SubappJobSchedulerApi } from "./job-scheduler.ts"
import { createSubappJobScheduler } from "./job-scheduler-service.ts"
import { SubappJobResourceGovernor } from "./job-resource-governor.ts"
import { createSubappResourceLedger } from "./resource-ledger-service.ts"
import { SubappDiagnostics } from "./diagnostics.ts"
import { SubappStorageMigrations } from "./storage-migrations.ts"
import { SubappPackageTrustStore } from "./package-trust.ts"
import type { SubappKnowledgeGateway } from "./knowledge-gateway.ts"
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
  saveWeeklyDraft?: (draft: SubappWeeklyDraft, signal?: AbortSignal) => Promise<void>
  knowledge?: SubappKnowledgeGateway
}

/** 组装 SubApp 平台的依赖图；生命周期仍留在 SubappPlatform 内。 */
export const openSubappPlatform = async (input: OpenSubappPlatformInput): Promise<SubappPlatform> => {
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
  const extensions = new SubappExtensionRegistry(input.registry ?? createPiRegistry(), createElectronSubappToolRpc())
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
    const stillValid = (): boolean => !request.signal.aborted && !input.host.isDestroyed() && !platformRef.current!.isClosing() && !platformRef.current!.isInstallationBusy(request.installation.installationId)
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
    const replacing = request.expected !== undefined
    const result = await dialog.showMessageBox(input.host, {
      type: "warning", title: replacing ? "确认替换工作区文件" : "确认创建工作区文件", message: `${request.installation.packageId} 的 AI 请求${replacing ? "替换现有文件" : "创建新文件"}`,
      detail: replacing ? `路径：${request.relativePath}\n旧内容 SHA-256：${request.expectedHash}\n新内容 SHA-256：${request.contentHash}\n\n旧内容：\n${request.expected}\n\n新内容：\n${request.content}\n\n取消或中断时请检查文件；可能残留临时文件。` : `路径：${request.relativePath}\nSHA-256：${request.contentHash}\n\n文件内容：\n${request.content}\n\n只允许创建新文件，取消或中断时可能留下不完整文件。`,
      buttons: ["取消", replacing ? "替换文件" : "创建文件"], defaultId: 0, cancelId: 0, noLink: true, signal: request.signal,
    })
    return result.response === 1 && await authorized() ? { revalidate: authorized, stillValid } : undefined
  } })
  const commandRunner = new SubappAiCommandRunner({ workspaceRoot, workspaceId, dataRoot: input.dataRoot, confirm: async request => {
    const stillValid = (): boolean => !request.signal.aborted && !input.host.isDestroyed() && !platformRef.current!.isClosing() && !platformRef.current!.isInstallationBusy(request.installation.installationId)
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
    const result = await dialog.showMessageBox(input.host, {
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
  const sdk: SubappSdkBrokerDispatcher = new SubappSdkBrokerDispatcher(input.dataRoot, { id: workspaceId, root: workspaceRoot }, ai === undefined ? undefined : async request => await ai.run({ installationId: request.installation.installationId, sessionName: request.sessionName, profile: request.profile, model: await aiModels.resolve(request.installation.installationId, request.modelId), prompt: request.prompt, grantedCapabilities: request.installation.grant.capabilities, signal: request.signal, onProgress: request.onProgress, readWorkspace: async (filePath, signal) => {
    const result = await sdk.dispatch({ installation: request.installation, source: "service", request: { operation: "workspace.read", payload: { path: filePath } }, signal, jobId: request.jobId, occurrenceId: request.occurrenceId })
    if (typeof result !== "string") throw new SubappPackageError("工作区读取结果无效。")
    return result
  }, writeWorkspace: async (filePath, content, signal) => {
    await workspaceWriter.write({ installation: request.installation, relativePath: filePath, content, signal })
  }, replaceWorkspace: async (filePath, expected, content, signal) => {
    await workspaceWriter.replace({ installation: request.installation, relativePath: filePath, expected, content, signal })
  }, gitStatus: async signal => {
    return await commandRunner.gitStatus({ installation: request.installation, signal })
  }, runReadOnlyCommand: async (program, args, signal) => {
    return await commandRunner.runReadOnly({ installation: request.installation, program, args, signal })
  }, fetchNetwork: async (url, signal) => {
    const result = await sdk.dispatch({ installation: request.installation, source: "service", request: { operation: "network.fetch", payload: { url, method: "GET" } }, signal, jobId: request.jobId, occurrenceId: request.occurrenceId })
    if (typeof result !== "object" || result === null || typeof (result as { status?: unknown }).status !== "number" || typeof (result as { body?: unknown }).body !== "string") throw new SubappPackageError("网络读取结果无效。")
    return result as { status: number; body: string }
  } }), async usage => await jobResources.charge(usage), {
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
  }, input.saveWeeklyDraft === undefined ? undefined : async (installation, draft, signal) => {
    const id = installation.installationId
    const current = await installations.get(id).catch(() => undefined)
    if (!platformRef.current!.isUiVisible(id) || current?.state !== "ready" || current.upgrade !== undefined ||
        current.packageHash !== installation.packageHash || !current.grant.capabilities.includes("yach.weeklyDraft.save"))
      throw new SubappPackageError("请在当前可见且已授权的子应用中保存草稿。")
    signal?.throwIfAborted()
    await input.saveWeeklyDraft!(draft, signal)
  }, input.knowledge, storageProvider)
  const onUiClose = { current: undefined as ((installationId: string) => void) | undefined }
  const runtimes: SubappRuntimeManager = new SubappRuntimeManager({
    installations,
    onStopped: installationId => extensions.uninstall(installationId),
    factory: new ElectronSubappRuntimeFactory({
      host: input.host,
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
    }),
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
    host: input.host,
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
      if (self.isClosing() || input.host.isDestroyed()) return false
      const { method } = request
      const preview = JSON.stringify(request.input, null, 2) ?? "null"
      const result = await dialog.showMessageBox(input.host, {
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
