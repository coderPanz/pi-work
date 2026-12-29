/**
 * 桌面主进程的运行时配置：存储 → Harness → 会话/帧/审批/路由
 */
import path from "node:path"
import { mkdir } from "node:fs/promises"
import { clipboard, dialog, shell } from "electron"

import type { Context } from "@earendil-works/chord"
import type { ConversationId as DurableConversationId, Harness } from "@earendil-works/pi-durable"
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context"
import { createModels, type Models } from "@earendil-works/pi-ai"
import {
  ApprovalBroker,
  createNodeEnvFactory,
  createPiRegistry,
  createConversationPurge, // 删除会话记录
  createStorage,
  createTitleSummarizer, // 会话标题处理
  DEFAULT_APPROVAL_TIMEOUT_MS,
  ensureWorkspacePaths,
  FrameHub,
  HarnessHost,
  IpcRouter,
  materializeSubmission,
  ModelSettings,
  PROVIDER_ID,
  RecoveryStore,
  sandboxModeFromEnv,
  SecurityAuditLog,
  SessionManager,
  summarizeRegistry,
  workspacePaths,
  type WorkspacePaths,
} from "@pi/core"
import type { GatewayRuntimeConfig } from "@pi/core"
import type { ApprovalContext, ApprovalRequest } from "@pi/ext-coding"
import { createCodingExtension } from "@pi/ext-coding"
import { createKnowledgeExtension, KnowledgeStore } from "@pi/ext-kb"
import { createIntelligenceExtension } from "@pi/ext-intelligence"
import { createWebSearchExtension } from "@pi/ext-web"
import { AppApprovalModeDoc, AppConversationVisibilityDoc, AppPermissionModeDoc, AppSecurityPolicyDoc, resolveWorkspace } from "@pi/shared-docs"
import { matchSecurityRule, normalizePermissionMode, RESOURCE_LIMITS } from "@pi/shared-types"
import type { HostInfo, PushMap, PushChannel, ViewFrame } from "@pi/shared-types"

import { createSafeStorageSecret } from "./secret-store.ts"
import { KnowledgeOrganizer } from "./knowledge-organizer.ts"
import { createSubappKnowledgeGateway, type SubappKnowledgeGateway } from "./subapps/knowledge-gateway.ts"
import { HostNetworkProxy } from "./security/network-proxy.ts"

// 桌面端运行时配置
export type DesktopRuntimeOptions = {
  /** 数据根： 桌面端所有 durable 状态都在 dataRoot/session.sqlite； 工作区 dataRoot/workspace/*（包括模型产出的文件、工具执行的痕迹）；  自定义工具 dataRoot/tools */
  readonly dataDir: string
  /** 推送通信 ：Electron 里是 `webContents.send` */
  readonly publish: <K extends PushChannel>(
    channel: K,
    payload: PushMap[K],
  ) => void
  readonly appVersion: string
  readonly platform: string
  readonly versions: {
    readonly electron: string | undefined
    readonly node: string
    readonly chrome: string | undefined
  }
  /** 是否写文件；`false` 用内存库（排障用） */
  readonly memory?: boolean
  readonly log?: (line: string, detail?: Record<string, unknown>) => void
  /** 平台层只安排应用重启，不在进程内重建 Harness。 */
  readonly restart?: () => void | Promise<void>
}

/** 
 * 配置好的桌面运行时
 * 谁能拿到 Harness？
 ```
   主进程（唯一）
     DesktopRuntime          ← apps/desktop/src/main/runtime.ts
      ├─ host.harness        HarnessHost → Harness → Storage(SQLite)
      ├─ hub                 FrameHub（watch 会话，发帧）
      ├─ approvals           ApprovalBroker
      └─ router              IpcRouter（认知这些对象）

   渲染进程（只有副本）
     window.pi.invoke / subscribe
      └─ ViewSnapshot（纯 JSON：条目 + 内置文档）
 ```
 */
export class DesktopRuntime {
  readonly paths: WorkspacePaths // 工作区路径
  readonly host: HarnessHost // Harness 主机，包括 Harness-根会话-storeage 以及初始化和关闭 Harness 的方法
  readonly hub: FrameHub // FrameHub（监听会话变更，统一进行发帧）
  readonly approvals: ApprovalBroker // 审批
  readonly router: IpcRouter // 路由处理
  readonly info: HostInfo // 宿主信息
  /** 仅主进程使用的动态 Extension Registry；Subapp 永不直接获得该对象。 */
  readonly registry: ReturnType<typeof createPiRegistry>
  /** 只读模型网关 resolver；Subapp 仅复用 provider 配置，不复用主 Harness。 */
  readonly subappModels: () => Models
  readonly subappDefaultModel: () => { provider: string; modelId: string } | undefined
  readonly subappKnowledge: SubappKnowledgeGateway | undefined
  readonly #modelSettings: ModelSettings | undefined
  readonly #publish: DesktopRuntimeOptions["publish"] // 推送出口： 用于运行时想把某个状态告诉界面时
  readonly #stopSink: () => void // 停止帧 sink ：用于停止向接受者推送会话帧
  #closing: Promise<void> | undefined // 应用退出，持续关闭
  readonly #manager: SessionManager
  readonly #stopClose: () => void
  readonly #log: NonNullable<DesktopRuntimeOptions["log"]>
  readonly #organizer: KnowledgeOrganizer | undefined
  readonly #stopProxies: () => Promise<void>
  #viewsClosing: Promise<void> | undefined

  private constructor(input: {
    options: DesktopRuntimeOptions // 运行时配置
    paths: WorkspacePaths // 工作区路径
    host: HarnessHost // Harness 主机
    hub: FrameHub // FrameHub（监听会话变更，统一进行发帧）
    approvals: ApprovalBroker // 审批
    router: IpcRouter // 路由处理
    info: HostInfo // 宿主信息
    stopSink: () => void // 停止帧 sink ：用于停止向接受者推送会话帧
    manager: SessionManager
    registry: ReturnType<typeof createPiRegistry>
    subappModels: () => Models
    subappDefaultModel: () => { provider: string; modelId: string } | undefined
    subappKnowledge: SubappKnowledgeGateway | undefined
    modelSettings?: ModelSettings
    organizer: KnowledgeOrganizer | undefined
    stopProxies: () => Promise<void>
  }) {
    this.paths = input.paths
    this.host = input.host
    this.hub = input.hub
    this.approvals = input.approvals
    this.router = input.router
    this.info = input.info
    this.registry = input.registry
    this.subappModels = input.subappModels
    this.subappDefaultModel = input.subappDefaultModel
    this.subappKnowledge = input.subappKnowledge
    this.#modelSettings = input.modelSettings
    this.#organizer = input.organizer
    this.#stopProxies = input.stopProxies
    this.#publish = input.options.publish
    this.#stopSink = input.stopSink
    this.#manager = input.manager
    this.#log = input.options.log ?? (() => {})
    // close 通知在 Session 线上：只排微任务，不能在监听器里调用 Session API。
    this.#stopClose = this.host.harness.subscribeClose(() => {
      queueMicrotask(() => {
        if (this.#closing !== undefined) return
        this.approvals.closeAll()
        this.#stopSink()
        const status = this.host.unavailableStatus
        if (status !== undefined) this.publishStatus(status)
      })
    })
    void this.host.closed.then(end => {
      this.#stopClose()
      if (end.reason !== "failed") return
      this.#log("runtime failed", { error: String(end.error) })
      this.approvals.closeAll()
      this.#stopSink()
      this.publishStatus(this.host.unavailableStatus!)
      void this.#closeViews().catch(error => this.#log("view cleanup failed", { error: String(error) }))
    })
  }

  // 打开运行时： 初始化所有对象，并返回运行时实例
  static async open(options: DesktopRuntimeOptions): Promise<DesktopRuntime> {
    const log = options.log ?? (() => {})
    const publish: DesktopRuntimeOptions["publish"] = (channel, payload) => {
      try { options.publish(channel, payload) }
      catch (error) { log("push failed", { channel, error: String(error) }) }
    }
    const paths = workspacePaths(path.resolve(options.dataDir))
    if (options.memory !== true) {
      await ensureWorkspacePaths(paths)
      // 任务工作区默认会获得主工作区 subapps 的读写授权；提前确保该目录存在，便于新建 SubApp。
      await mkdir(path.join(paths.workspace, "subapps"), { recursive: true })
    }

    // 创建存储： 用于存储会话状态
    const target =
      options.memory === true
        ? ({ kind: "memory" } as const)
        : ({ kind: "file", file: paths.db } as const)
    const storage = await createStorage(target)

    // 创建审批管理
    const approvalsRef: { current?: ApprovalBroker } = {}
    const organizerRef: { current?: KnowledgeOrganizer } = {}
    const permissionHarnessRef: { current?: Harness } = {}
    const audit = new SecurityAuditLog(path.join(paths.root, "security-audit.jsonl"))
    void audit.trim(5000).catch(() => undefined)
    const recovery = new RecoveryStore(paths.root)
    const evaluateNetwork = async (url: string, conversationId: number) => {
      const harness = permissionHarnessRef.current
      if (harness === undefined) return { action: "deny" as const, detail: "运行时尚未就绪。" }
      const policy = await harness.snapshot(AppSecurityPolicyDoc, BACKGROUND_CONTEXT).catch(() => undefined)
      const rule = matchSecurityRule(policy?.rules ?? [], "network", url)
      if (rule !== undefined) return { action: rule.action, detail: `命中规则 ${rule.pattern}` }
      let mode: "ask" | "auto" | "full" = "auto"
      const id = conversationId as DurableConversationId
      const current = await harness.snapshot(AppPermissionModeDoc, id, BACKGROUND_CONTEXT).catch(() => undefined)
      const legacy = current === undefined ? await harness.snapshot(AppApprovalModeDoc, id, BACKGROUND_CONTEXT).catch(() => undefined) : undefined
      mode = normalizePermissionMode(current?.mode ?? legacy?.mode)
      if (mode !== "ask") return { action: "allow" as const, detail: mode === "full" ? "完全访问模式允许网络。" : "自动批准模式默认允许网络。" }
      try {
        const host = new URL(url).hostname.toLowerCase()
        if (host === "localhost" || host === "127.0.0.1" || host === "::1") return { action: "allow" as const, detail: "本地地址默认允许。" }
      } catch { /* 非法 URL 按拒绝处理。 */ }
      return { action: "deny" as const, detail: "始终询问模式下未命中允许规则，默认拒绝远程网络访问。" }
    }
    const proxyPromises = new Map<string, Promise<HostNetworkProxy>>()
    const proxyFor = async (conversationId: number): Promise<HostNetworkProxy> => {
      const key = `${conversationId}:shell`
      const existing = proxyPromises.get(key)
      if (existing !== undefined) return await existing
      const pending = (async () => {
        const instance = new HostNetworkProxy({
          evaluate: url => evaluateNetwork(url, conversationId),
          audit: entry => { void audit.append({ ...entry, conversationId }) },
        })
        await instance.start()
        return instance
      })()
      proxyPromises.set(key, pending)
      return await pending
    }
    const stopProxies = async (): Promise<void> => {
      const results = await Promise.allSettled([...proxyPromises.values()])
      await Promise.all(results.flatMap(result => result.status === "fulfilled" ? [result.value.stop().catch(() => undefined)] : []))
      proxyPromises.clear()
    }
    const releaseProxies = async (conversationId: number): Promise<void> => {
      const keys = [...proxyPromises.keys()].filter(key => key.startsWith(`${conversationId}:`))
      const pending = keys.flatMap(key => {
        const promise = proxyPromises.get(key)
        proxyPromises.delete(key)
        return promise === undefined ? [] : [promise]
      })
      const results = await Promise.allSettled(pending)
      await Promise.all(results.flatMap(result => result.status === "fulfilled" ? [result.value.stop().catch(() => undefined)] : []))
    }
    // UI 与 Agent 必须共用写入队列，避免来源快照和页面更新互相覆盖。
    const knowledge = options.memory === true ? undefined : new KnowledgeStore({ root: path.join(paths.root, "knowledge"), workspace: paths.workspace })
    if (knowledge !== undefined) await knowledge.reconcileDocuments()
    // 创建注册表： 用于存储扩展
    const registry = createPiRegistry({
      extensions: [
        // 创建 coding 扩展
        createCodingExtension({
          workspace: paths.workspace, // 工作目录
          approve: (request: ApprovalRequest, context: ApprovalContext) => // 审批
            approvalsRef.current?.request(request, context) ?? false,
          onAudit: entry => { void audit.append(entry) },
          onBackup: async (conversationId, files) => { await recovery.backup(conversationId, files) },
          onTrash: async (conversationId, file) => {
            const entry = await recovery.trash(conversationId, file)
            return { trashPath: entry.trashPath }
          },
          onBackupWorkspace: async (conversationId, workspace) => { await recovery.backupWorkspace(conversationId, workspace) },
        }),
        createWebSearchExtension(),
        ...(knowledge === undefined ? [] : [createKnowledgeExtension({ root: path.join(paths.root, "knowledge"), workspace: paths.workspace, store: knowledge, onDemand: id => organizerRef.current?.requestOnDemand(id) ?? Promise.resolve("unavailable") })]),
        createIntelligenceExtension({ root: process.env.PI_PROJECT_ROOT ?? paths.workspace }),
      ],
    })

    // 模型设置：配置从 app.settings 读，密钥经 safeStorage 加密存文件。
    // Harness 的 models 先返回空集合，等 warm() 完成后再换成真实网关。
    const fallbackModels = createModels()
    const modelRef: { current?: ModelSettings } = {}
    const resolveModels = (): Models => modelRef.current?.current() ?? fallbackModels

    // 创建 Harness 主机： 整体 harness 流程
    const host = await HarnessHost.open({
      storage,
      registry,
      models: resolveModels,
      // 创建了 node 环境，用于执行 bash 命令；桌面端按会话权限模式解析沙箱策略。
      env: createNodeEnvFactory({
        workspace: paths.workspace,
        resolveSandbox: async (target, context) => {
          const harness = permissionHarnessRef.current
          let mode = "auto"
          let workspace = paths.workspace
          let writableRoots: string[] = []
          if (harness !== undefined) {
            const current = await harness.snapshot(AppPermissionModeDoc, target.conversationId, context).catch(() => undefined)
            const legacy = current === undefined ? await harness.snapshot(AppApprovalModeDoc, target.conversationId, context).catch(() => undefined) : undefined
            mode = normalizePermissionMode(current?.mode ?? legacy?.mode)
            const resolved = await resolveWorkspace(harness, target.conversationId, context, paths.workspace)
            workspace = resolved.root
            writableRoots = resolved.grants.filter(grant => grant.write).map(grant => grant.path)
            if (resolved.kind === "task") await mkdir(workspace, { recursive: true })
          }
          // 完全访问与自动批准都放开网络（直连，不经过代理），只有始终询问模式受网络规则限制。
          if (mode === "full") return { network: "allow", allowWriteAll: true, workspace }
          if (mode === "auto") return { network: "allow", allowWriteAll: false, workspace, writableRoots }
          const security = permissionHarnessRef.current === undefined ? undefined : await permissionHarnessRef.current.snapshot(AppSecurityPolicyDoc, context).catch(() => undefined)
          const networkAllowed = (security?.rules ?? []).some(rule => rule.kind === "network" && rule.action === "allow")
          if (!networkAllowed) return { network: "deny", allowWriteAll: false, workspace, writableRoots }
          const proxy = await proxyFor(target.conversationId)
          return { network: "allow", allowWriteAll: false, workspace, writableRoots, proxyUrl: proxy.url }
        },
      }),
      onHarnessCreated: harness => { permissionHarnessRef.current = harness },
      settings: () => ({
        // 连接器创建扩展只在连接器专用会话显式选择，默认主聊天不加载其提示词与工具。
        extensions: registry.snapshot().installed().filter(extension => extension.name !== "connector-authoring"),
        progress: { partialIntervalMs: 100 },
        compaction: {
          enabled: true,
          reserveTokens: RESOURCE_LIMITS.model.compactionReserveTokens,
          keepRecentTokens: RESOURCE_LIMITS.model.compactionKeepRecentTokens,
          backgroundTokens: RESOURCE_LIMITS.model.compactionBackgroundTokens,
        },
      }),
      log,
    })

    // 配置就绪后 Harness 才拿得到真实模型；没配置时仍可开窗，发消息会报 no_model。
    modelRef.current = new ModelSettings({
      harness: host.harness,
      secret: createSafeStorageSecret(path.join(paths.root, "model-key.bin")),
    })
    const active = await modelRef.current.warm(BACKGROUND_CONTEXT)
    const organizer = knowledge === undefined ? undefined : new KnowledgeOrganizer(path.join(paths.root, "knowledge"), knowledge, resolveModels, () => modelRef.current?.snapshot()?.modelId, log)
    organizerRef.current = organizer
    if (organizer !== undefined) await organizer.start()
    const subappKnowledge = knowledge === undefined || organizer === undefined
      ? undefined
      : createSubappKnowledgeGateway(knowledge, organizer, log)

    // 创建会话管理器： 用于管理会话状态
    const manager = await SessionManager.open({
      harness: host.harness,
      storage,
      // 改动统计要用工作区所在的 git 仓库算基线
      workspace: paths.workspace,
      // 文件库才有物理删除；内存库（--memory）退回「从列表移除」
      purge: createConversationPurge(target),
      // 超过 10 字的第一条用户消息：后台问一次模型压成标题，生成好就推给界面
      summarizeTitle: createTitleSummarizer(resolveModels),
      onTitle: (conversationId, title) =>
        publish("conv.title", { conversationId, title }),
    })
    // 新会话跟随已生效的配置；旧版本空模型会话补一次默认模型（不覆盖已有选择）。
    manager.setDefaultModel(active === undefined ? undefined : { provider: PROVIDER_ID, modelId: active.modelId })
    await manager.backfillModel(BACKGROUND_CONTEXT)

    // 创建帧管理器： 用于管理会话帧
    const hub = new FrameHub(host.harness, {
      onError: error => log("frame sink 抛错", { message: String(error) }),
    })
    // 创建会话帧的接受者
    const stopFrames = hub.addSink((frame: ViewFrame) =>
      publish("view", frame),
    )
    // 停止提交
    const stopSubmissions = host.harness.subscribeCommits(publication => {
      for (const change of publication.changes) {
        if (change.type !== "submission") continue
        const view = materializeSubmission(change.value)
        if (view !== undefined) publish("submission", view)
      }
    })
    // 停止向接收方发帧
    const stopSink = (): void => {
      stopFrames()
      stopSubmissions()
    }

    // 创建审批管理器： 用于管理审批状态
    const broker = new ApprovalBroker({
      harness: host.harness,
      onChange: (conversationId, pending) =>
        publish("approval", { conversationId, pending }),
      timeoutMs: DEFAULT_APPROVAL_TIMEOUT_MS,
    })
    approvalsRef.current = broker

    // 创建根会话 Agent 配置
    const rootAgent = await host.root.agent(BACKGROUND_CONTEXT)
    // 创建宿主信息： 用于存储宿主信息
    const info: HostInfo = {
      appVersion: options.appVersion,
      electron: options.versions.electron,
      node: options.versions.node,
      chrome: options.versions.chrome,
      platform: options.platform,
      dataDir: paths.root,
      rootConversationId: manager.conversationId,
      model: rootAgent.model,
    }

    // 桌面与 Agent 共用知识库目录，资料内容由知识库存储校验。
    // 创建路由处理： 用于处理 IPC 请求
    const router = new IpcRouter({
      harness: host.harness,
      manager,
      hub,
      approvals: broker,
      info,
      host,
      restart: options.restart,
      models: modelRef.current,
      workspace: paths.workspace,
      audit,
      recovery,
      onConversationDeleted: async id => { await releaseProxies(id) },
      chooseDirectory: async () => {
        const result = await dialog.showOpenDialog({ properties: ["openDirectory", "createDirectory"] })
        return result.canceled ? undefined : result.filePaths[0]
      },
      copyText: text => clipboard.writeText(text),
      openFile: async target => {
        // 空字符串表示成功；返回错误信息时抛出去，让界面看到原因。
        const error = await shell.openPath(target)
        if (error !== "") throw new Error(`无法打开文件：${error}`)
      },
    })

    log("registry", summarizeRegistry(registry.snapshot()))
    log("runtime ready", {
      conversationId: manager.conversationId,
      dataDir: paths.root,
      // 排障：命令被拦时先看这一行（PI_SANDBOX / PI_SANDBOX_NET）
      sandbox: `${sandboxModeFromEnv()}/permission-mode`,
      model: active === undefined ? "none" : `${active.modelId}(${active.source})`,
    })

    return new DesktopRuntime({
      options: { ...options, publish },
      paths,
      host,
      hub,
      approvals: broker,
      router,
      info,
      stopSink,
      manager,
      registry,
      subappKnowledge,
      modelSettings: modelRef.current,
      organizer,
      stopProxies,
      subappModels: resolveModels,
      subappDefaultModel: () => {
        const modelId = modelRef.current?.snapshot()?.modelId
        return modelId === undefined ? undefined : { provider: PROVIDER_ID, modelId }
      },
    })
  }

  /** 创建不进入主聊天列表的辅助会话，并显式选择所需扩展。 */
  async createAuxiliaryConversation(input: { readonly extensions: readonly string[]; readonly hidden?: boolean }): Promise<{ readonly conversationId: number }> {
    const snapshot = this.registry.snapshot()
    const extensions = input.extensions.flatMap(name => {
      const extension = snapshot.extension(name)
      return extension === undefined ? [] : [extension]
    })
    const conversation = await this.#manager.create(BACKGROUND_CONTEXT, { agent: { extensions } })
    if (input.hidden === true) {
      await this.host.harness.commit(async tx => {
        const doc = await tx.doc(AppConversationVisibilityDoc, conversation.id)
        doc.hidden = true
      }, BACKGROUND_CONTEXT)
    }
    return { conversationId: conversation.id }
  }

  /** 幂等关闭：先停推送，再结算审批，然后停帧，最后关 Harness（连存储一起收）。 */
  close(context: Context = BACKGROUND_CONTEXT): Promise<void> {
    this.#closing ??= this.#close(context)
    return this.#closing
  }

  async subappModelConfig(): Promise<GatewayRuntimeConfig | undefined> {
    return await this.#modelSettings?.runtimeGatewayConfig(BACKGROUND_CONTEXT)
  }







  // 关闭运行时
  async #close(context: Context): Promise<void> {
    // 先告诉界面「要关了」，再停推送：反过来的话这条状态发不出去。
    this.publishStatus({
      scheduling: "closing",
      tasks: 0,
      running: 0,
      blocked: 0,
      submissions: 0,
    })
    this.#stopSink()
    this.approvals.closeAll()
    try {
      await this.#closeViews()
    } finally {
      await this.host.close(context)
      await this.#stopProxies().catch(() => undefined)
      this.#stopClose()
    }
  }

  #closeViews(): Promise<void> {
    this.#viewsClosing ??= (async () => {
      const results = await Promise.allSettled([this.hub.closeAll(), this.#manager.closeWatches(), this.#organizer?.close()])
      const errors = results.flatMap(result => result.status === "rejected" ? [result.reason] : [])
      if (errors.length > 0) throw new AggregateError(errors, "会话订阅清理失败。")
    })()
    return this.#viewsClosing
  }

  /** 推送一条宿主状态（给状态栏用）。 */
  publishStatus(status: PushMap["host.status"]): void {
    // 已失效的宿主不能被迟到的健康度查询或普通关机通知覆盖。
    this.#publish("host.status", this.host.unavailableStatus ?? status)
  }
}
