/** Subapp 平台的稳定公开契约；不得包含 Electron、Node 或宿主内部对象。 */

import type { ModelThinkingLevel, PermissionMode } from "./domain.ts"
import type { ViewSnapshot } from "./frame.ts"
import type { ChatImage } from "./images.ts"
import type { KnowledgeCard, KnowledgeDocument, KnowledgeFolder, KnowledgeItem, KnowledgeOrganizeJob, KnowledgeOrganizerUsage, KnowledgeSearchItem } from "./knowledge.ts"

export type SubappCapabilityName =
  | "workspace.read"
  | "workspace.project"
  | "workspace.write"
  /** 受限于 manifest 声明子目录的子应用文件读写能力。 */
  | "workspace.files"
  | "command.run"
  | "network.fetch"
  | "network.directFetch"
  /** 允许在 Subapp iframe 中加载 manifest scope 声明的 HTTPS origin。 */
  | "external.embed"
  | "storage.kv"
  | "storage.records"
  | "storage.blobs"
  | "ai.run"
  | "connectors.use"
  | "knowledge.query"
  | "knowledge.write"
  | "knowledge.organize"
  | "system.notify"
  | "jobs.manage"

export interface SubappCapabilityRequest {
  name: SubappCapabilityName
  required: boolean
  reason: string
  /** 例如 workspace root、command ID；旧网络 scope 保留用于兼容。 */
  scopes?: readonly string[]
}

export interface SubappExtensionToolManifest {
  name: string
  description: string
  /** 纯 JSON Schema 描述；Host 必须校验后转换，不执行 package callback。 */
  parameters: Record<string, unknown>
  requiredCapabilities: readonly SubappCapabilityName[]
  timeoutMs?: number
  maxResultBytes?: number
}

export interface SubappExtensionManifest {
  formatVersion: 1
  tools: readonly SubappExtensionToolManifest[]
}

/** Detached signature over `pi-subapp-package-v1:<immutable packageHash>`。 */
export interface SubappPackageSignature {
  keyId: string
  algorithm: "ed25519"
  signature: string
}

export interface SubappServiceMethod {
  name: string
  inputSchema: Record<string, unknown>
  outputSchema: Record<string, unknown>
  allowedCallers: readonly ("ui" | "host" | "subapp" | "agent")[]
  requiredCapabilities: readonly SubappCapabilityName[]
  /** v5 本地 SubApp 显式公开的版本化方法。写方法只能条件写入声明的记录集合。 */
  exposure?: { apiVersion: number; description: string; effect: "read" | "write"; writeCollection?: string; execution?: "job" }
}

export interface SubappAppMethodRequest {
  packageId: string
  method: string
  apiVersion: number
}

export type SubappDataOperationName = "query" | "get" | "write"

export interface SubappDataRequest {
  packageId: string
  resource: string
  apiVersion: number
  operation: SubappDataOperationName
  /** 读操作请求的字段将随授权一起展示。 */
  fields?: readonly string[]
}

export interface SubappDataOperationManifest extends Omit<SubappServiceMethod, "name" | "allowedCallers" | "exposure"> {
  operation: SubappDataOperationName
  handler: string
  description: string
  allowedCallers: readonly ("host" | "subapp")[]
  /** write 仅可向本应用声明的一个记录集合提交条件写入。 */
  writeCollection?: string
}

export interface SubappDataResource {
  name: string
  apiVersion: number
  operations: readonly SubappDataOperationManifest[]
}

export interface SubappDataOperationTarget {
  installationId: string
  packageHash: string
  resource: string
  apiVersion: number
  operation: SubappDataOperationName
}

export interface SubappDataOperation extends SubappDataOperationTarget {
  packageId: string
  displayName: string
  description: string
  allowedCallers: SubappDataOperationManifest["allowedCallers"]
  inputSchema: Record<string, unknown>
  /** 此主体能选择的顶层字段。缺省选择此列表中的全部字段。 */
  fields?: readonly string[]
  granted: boolean
}

export interface SubappDataCall extends Omit<SubappDataOperationTarget, "operation"> {
  input: unknown
  timeoutMs?: number
}

export interface SubappDataGet extends SubappDataCall {
  /** 省略时返回当前授权范围内的全部字段。 */
  fields?: readonly string[]
}

export interface SubappDataQuery extends SubappDataGet {
  /** 上一页返回的 nextCursor，须沿用同一目标、筛选和字段。 */
  cursor?: string
}

export type SubappDataResult<Value = unknown> =
  (Extract<SubappServiceResult, { ok: false }> | { ok: true; value: Value }) & { requestId: string }

export interface SubappDataPage {
  items: readonly Record<string, unknown>[]
  nextCursor?: string
}

export interface SubappDataClient {
  list(installationId?: string): Promise<readonly SubappDataOperation[]>
  query(request: SubappDataQuery): Promise<SubappDataResult<SubappDataPage>>
  get(request: SubappDataGet): Promise<SubappDataResult<{ item?: Record<string, unknown> }>>
  write(request: SubappDataCall): Promise<SubappDataResult>
}

export interface SubappKnowledgeDocumentInput {
  id?: string
  revision?: string
  title: string
  content: string
  folderId?: string | null
}

export interface SubappKnowledgeReadInput {
  kind: "source" | "wiki" | "document"
  id: string
  hash?: string
}

export interface SubappKnowledgeOrganizerState {
  enabled: boolean
  onDemand: boolean
  jobs: readonly KnowledgeOrganizeJob[]
  modelId?: string
  dailyTokenLimit: number
  usage: KnowledgeOrganizerUsage
}

/** 权限受知识库 capability 约束的窄知识库 API；不暴露文件系统路径或 Store。 */
export interface SubappKnowledgeClient {
  list(offset?: number): Promise<{ items: readonly KnowledgeItem[]; nextOffset: number | null }>
  cards(offset?: number): Promise<{ cards: readonly KnowledgeCard[]; nextOffset: number | null }>
  search(query: string): Promise<{ results: readonly KnowledgeSearchItem[]; truncated: boolean }>
  read(request: SubappKnowledgeReadInput): Promise<KnowledgeDocument>
  saveDocument(input: SubappKnowledgeDocumentInput): Promise<KnowledgeDocument>
  deleteDocument(id: string, revision: string): Promise<void>
  folders(): Promise<{ folders: readonly KnowledgeFolder[] }>
  createFolder(name: string): Promise<KnowledgeFolder>
  saveImage(image: ChatImage): Promise<{ path: string }>
  readImage(path: string): Promise<{ image: ChatImage }>
  organizer: {
    list(): Promise<SubappKnowledgeOrganizerState>
    enable(enabled: boolean): Promise<void>
    onDemand(enabled: boolean): Promise<void>
    configure(modelId: string | undefined, dailyTokenLimit: number): Promise<void>
    enqueue(id: string): Promise<void>
    apply(id: string): Promise<void>
    dismiss(id: string): Promise<void>
  }
}

export interface SubappAppCallerTarget {
  installationId: string
  packageHash: string
  packageActivation: string
}

/** 主对话 Agent 不绑定任何安装实例，其余调用方必须给出完整身份。 */
export type SubappAppCallerIdentity = SubappAppCallerTarget | "agent"

/** 公开方法进入 Service Runtime 时使用的调用来源。 */
export type SubappAppCallSource = "host" | "subapp" | "agent"

export interface SubappAppCaller extends SubappAppCallerTarget {
  packageId: string
  displayName: string
  granted: boolean
  fields?: readonly string[]
}

export interface SubappAppMethodTarget {
  installationId: string
  packageHash: string
  method: string
  apiVersion: number
}

export interface SubappAppMethod extends SubappAppMethodTarget {
  packageId: string
  displayName: string
  allowedCallers: SubappServiceMethod["allowedCallers"]
  description: string
  inputSchema: Record<string, unknown>
  outputSchema: Record<string, unknown>
  requiredCapabilities: readonly SubappCapabilityName[]
  effect: "read" | "write"
  /** 写方法唯一允许条件写入的记录集合。 */
  writeCollection?: string
  execution?: "job"
  granted: boolean
  /** 主对话 Agent 是否已获得此方法授权。 */
  agentGranted: boolean
}

export interface SubappAppCall extends SubappAppMethodTarget {
  input: unknown
  timeoutMs?: number
}

export type SubappServiceResult = { ok: true; value: unknown } | { ok: false; code: string; message: string }
export type SubappAppCallResult = (SubappServiceResult | { ok: true; jobId: string; value?: never }) & { requestId: string }

export interface SubappAppJobStatus {
  jobId: string
  state: SubappJobState
  result?: SubappServiceResult
}

/** 记录约束由 Host 在整个写入事务结束前执行。引用字段指向目标集合的记录 key。 */
export interface SubappRecordModel {
  collection: string
  schema: Record<string, unknown>
  keyField?: string
  indexes?: readonly string[]
  references?: readonly { field: string; collection: string }[]
}

/** 本地界面可以发布声明过的业务事件，每个事件触发一条应用任务。 */
export interface SubappJobEvent {
  name: string
  inputSchema: Record<string, unknown>
}

export type SubappStorageMigrationOperation =
  | { type: "renameField"; collection: string; from: string; to: string }
  | { type: "removeField"; collection: string; field: string }
  | { type: "setDefault"; collection: string; field: string; value: string | number | boolean | null }
  /** 缺省为 installation；workspace/conversation 操作分别作用于已有的各个持久 scope。 */
  | { type: "renameKvKey"; scope?: "installation" | "workspace" | "conversation"; from: string; to: string }
  | { type: "removeKvKey"; scope?: "installation" | "workspace" | "conversation"; key: string }
  | { type: "setKvDefault"; scope?: "installation" | "workspace" | "conversation"; key: string; value: string | number | boolean | null }
  /** 只修改同 scope 记录指定字段引用的 JSON object Blob。 */
  | { type: "renameBlobJsonField"; collection: string; blobField: string; from: string; to: string }
  | { type: "removeBlobJsonField"; collection: string; blobField: string; field: string }
  | { type: "setBlobJsonDefault"; collection: string; blobField: string; field: string; value: string | number | boolean | null }
  /** 原字节校验通过后替换二进制片段；Base64 使用标准编码。 */
  | { type: "spliceBlobBytes"; collection: string; blobField: string; offset: number; expectedBase64: string; replacementBase64: string }

export interface SubappStorageMigration {
  from: number
  to: number
  operations: readonly SubappStorageMigrationOperation[]
}

export interface SubappPackageManifest {
  /** v2 将存储写入限定为 Service；旧 Host 必须拒绝未知的格式版本。 */
  formatVersion: 1 | 2 | 3 | 4 | 5
  apiVersion: 1
  /** 可选的宿主最低 semver；Host 在 build / install 前失败关闭。 */
  minimumHostVersion?: string
  /** package 自己的 storage namespace schema 版本；迁移只能由 Host 调度。 */
  storageSchemaVersion?: number
  /** 自 v3 起可声明。 */
  recordModels?: readonly SubappRecordModel[]
  storageMigrations?: readonly SubappStorageMigration[]
  jobEvents?: readonly SubappJobEvent[]
  packageId: string
  packageVersion: string
  name: string
  description: string
  ui: { entry: "ui/index.html" }
  service: { entry: "service/index.js"; methods?: readonly SubappServiceMethod[] }
  /** v5 本地应用的资源声明和互联请求。 */
  interop?: {
    resources?: readonly SubappDataResource[]
    requests?: readonly (SubappAppMethodRequest | SubappDataRequest)[]
    events?: {
      publishes?: readonly SubappEventPublication[]
      subscriptions?: readonly SubappEventSubscription[]
    }
  }
  /** Origin allowlist enforced by the Host before any external iframe navigation. */
  embedOrigins?: readonly string[]
  /** Origins an embedded frame may navigate to for authentication; they are not iframe entry points. */
  embedRedirectOrigins?: readonly string[]
  /** Open this URL as the trusted Subapp UI itself, without an iframe wrapper. */
  externalUi?: { readonly url: string }
  /** v4 起本地 UI 可引用宿主提供的浏览器模块。API 主版本从 minimumVersion 推导。 */
  sharedModules?: readonly { id: string; minimumVersion: string }[]
  capabilities: readonly SubappCapabilityRequest[]
  /** 静态 Tool 声明；Host 仅据此生成 proxy，绝不加载 package callback。 */
  extension?: SubappExtensionManifest
}

/** 最终 grant 保存 scope；能力名称本身不足以表达 workspace root 等边界。 */
export interface SubappCapabilityGrant {
  name: SubappCapabilityName
  scopes: readonly string[]
}

export interface SubappGrant {
  installationId: string
  packageId: string
  packageVersion: string
  grantedAt: number
  capabilities: readonly SubappCapabilityName[]
  /** 与 capabilities 同步的最终 scope 快照；缺项等于该能力没有 scope。 */
  scopedCapabilities: readonly SubappCapabilityGrant[]
}

export type SubappInstallationState =
  | "candidate"
  | "confirmed"
  | "installed"
  | "starting"
  | "ready"
  | "disabled"
  | "failed"
  | "upgrading"
  | "removing"

export interface SubappInstallation {
  installationId: string
  packageId: string
  /** v4 安装时采用清单名称，用户可修改；不改变应用包身份。 */
  displayName?: string
  /** 用户为此安装实例选择的模型；缺省时使用宿主默认模型。 */
  aiModelId?: string
  packageVersion: string
  packageHash: string
  state: SubappInstallationState
  createdAt: number
  updatedAt: number
  grant: SubappGrant
  /** 升级已中断，必须由用户明确选择后才能尝试继续当前版本。 */
  recovery?: { kind: "upgrade"; message: string; retryAllowed: boolean }
}

export type SubappPackageTrustStatus = "unsigned" | "trusted" | "local"

export interface SubappInstallCandidate {
  candidateId: string
  packageHash: string
  /** Host 已验签后的安装来源摘要；renderer 不可填写或提升它。 */
  trust: { status: SubappPackageTrustStatus; publisherKeyId?: string }
  manifest: SubappPackageManifest
  trustedSenderId: number
  consumedAt?: number
}

/** Public SDK v1 的低风险操作；payload 不包含 installationId，可信身份由 WebContents 重算。 */
export type SubappDiagnosticKind = "sdk" | "jobs"
export interface SubappDiagnosticEvent {
  at: number
  installationId: string
  state?: string
  operation?: string
  outcome?: string
  code?: string
  /** app.rpc.call 记录公开方法来源；其余事件保留 SDK 派发时的来源。 */
  source?: SubappAppCallSource | "ui" | "service"
  method?: string
  requestId?: string
  durationMs?: number
  usage?: { aiTokens: number; networkBytes: number; blobBytes: number }
}

export type SubappJobTrigger = "manual" | "schedule" | "event"
export type SubappJobState = "queued" | "running" | "succeeded" | "failed" | "cancelled"

export interface SubappEventTopic {
  name: string
  apiVersion: number
}

export interface SubappEventPublication extends SubappEventTopic {
  payloadSchema: Record<string, unknown>
}

export interface SubappEventSubscription extends SubappEventTopic {
  packageId: string
  /** 后台 handler 可访问指定的本机记录集合。省略 handler 时仅支持在线订阅。 */
  background?: { handler: string; collection: string }
}

export interface SubappEventMessage extends SubappEventTopic {
  eventId: string
  publisherInstallationId: string
  publisherPackageId: string
  publishedAt: number
  payload: unknown
}

export interface SubappEventPublisher extends SubappAppCallerTarget {
  packageId: string
}

/** 主窗口订阅不绑定 SubApp 安装实例；SubApp 订阅仍使用完整调用身份。 */
export type SubappEventSubscriber = SubappAppCallerTarget | "host"

export interface SubappEventSource extends SubappEventTopic {
  publisher: SubappEventPublisher
}

export interface SubappEventAccess extends SubappEventSource {
  /** 省略表示发布授权；`host` 表示主窗口订阅授权。 */
  subscriber?: SubappEventSubscriber
}

export interface SubappEventAccessEntry extends SubappEventAccess {
  displayName: string
  granted: boolean
  background?: boolean
}

/** 持久投递保留本次授权及启用代次，防止恢复时使用新授权重放旧事件。 */
export interface SubappEventDelivery {
  message: SubappEventMessage
  source: SubappEventSource
  subscriber: SubappAppCallerTarget
  publishGrantId: string
  subscribeGrantId: string
  publisherEpoch: string
  subscriberEpoch: string
}

export interface SubappJobSummary {
  jobId: string
  installationId: string
  trigger: SubappJobTrigger
  state: SubappJobState
  createdAt: number
  updatedAt: number
  scheduledAt?: number
  attempt: number
  progress?: { current: number; total?: number }
  error?: { code: string }
}

/** 子应用仅能读取本安装实例由应用提交的任务状态，不返回任务输入或其他安装实例的标识。 */
export interface SubappJobStatus {
  jobId: string
  state: SubappJobState
  createdAt: number
  updatedAt: number
  scheduledAt?: number
  repeatEveryMs?: number
  lastSucceededAt?: number
  attempt: number
  progress?: { current: number; total?: number; message?: string }
  error?: { code: string }
}

export interface SubappJob {
  jobId: string
  installationId: string
  trigger: SubappJobTrigger
  /** 应用 UI 提交的任务需继续拥有 jobs.manage 授权才能派发。旧记录缺省为宿主任务。 */
  origin?: "subapp"
  /** 宿主排队的公开 Service 请求。调用方的普通 jobs SDK 看不到此记录。 */
  rpc?: { target: SubappAppMethodTarget; caller?: SubappAppCallerIdentity; grantId: string; timeoutMs?: number }
  rpcResult?: SubappServiceResult
  eventDelivery?: SubappEventDelivery
  state: SubappJobState
  createdAt: number
  updatedAt: number
  /** 下一次计划时间，Unix 毫秒；宿主关闭期间不执行。 */
  scheduledAt?: number
  /** 周期任务的间隔与初始时间；重启时恢复当前 scheduledAt。 */
  recurrence?: { everyMs: number; firstAt: number }
  lastSucceededAt?: number
  /** 提交去重键的摘要；只在该任务记录保留期间有效。 */
  idempotencyKeyHash?: string
  idempotencyNamespace?: "event" | "outbox"
  input: Record<string, unknown>
  /** 已启动次数；retry 由 Host Scheduler 记录，Subapp 不可伪造。 */
  attempt: number
  progress?: { current: number; total?: number; message?: string }
  error?: { code: string; message: string }
}

/** SubApp AI 会话权限档位；由宿主决定可用工具集合。 */
export type SubappAiProfile = "analysis" | "coding-readonly" | "coding-workspace" | "coding-git" | "coding-networked" | "automation"

/** 宿主统一管理的 SubApp AI 会话描述。 */
export interface SubappAiSessionInfo {
  readonly sessionId: string
  readonly sessionKey: string
  readonly profile: SubappAiProfile
  /** 会话权限档位；默认 auto（主会话自动审批级别）。 */
  readonly permissionMode: PermissionMode
  readonly modelId?: string
  readonly thinkingLevel?: ModelThinkingLevel
  readonly instructions?: string
  readonly context?: unknown
  readonly running: boolean
}

export interface SubappAiSessionMessage {
  readonly id: string
  readonly role: "user" | "assistant"
  readonly content: string
}

export interface SubappAiSessionHistory {
  readonly sessionId: string
  readonly messages: readonly SubappAiSessionMessage[]
}

export interface SubappAiSessionOpenInput {
  readonly sessionKey: string
  readonly profile?: SubappAiProfile
  readonly modelId?: string
  readonly permissionMode?: PermissionMode
}

export interface SubappAiSessionConfigureInput {
  readonly sessionId: string
  /** 会话级专属提示词；null 清除。 */
  readonly instructions?: string | null
  /** 会话级业务上下文；null 清除。 */
  readonly context?: unknown
  /** 会话默认模型；null 清除。 */
  readonly modelId?: string | null
  /** 会话思考强度；null 清除。 */
  readonly thinkingLevel?: ModelThinkingLevel | null
  /** 会话权限档位；null 恢复默认 auto。 */
  readonly permissionMode?: PermissionMode | null
}

export interface SubappAiSessionSendInput {
  readonly sessionId: string
  readonly input: string
  readonly modelId?: string
  readonly projectBindingId?: string
  readonly toolContext?: unknown
}

export type SubappAiSessionEvent =
  | { readonly sessionId: string; readonly type: "run.started" }
  | { readonly sessionId: string; readonly type: "progress"; readonly snapshot: ViewSnapshot }
  | { readonly sessionId: string; readonly type: "run.completed"; readonly result: SubappAiSessionSendResult }
  | { readonly sessionId: string; readonly type: "run.failed"; readonly message: string }
  | { readonly sessionId: string; readonly type: "run.aborted" }

export interface SubappAiSessionSendResult {
  readonly sessionId: string
  readonly output: string
  readonly textOutput?: string
  readonly modelId: string
  readonly chargedTokens: number
  readonly activity?: SubappAiToolActivity
}

/** Host 实际执行的 AI 文件/命令活动；用于从宿主事实而不是模型声明生成变更与检查结果。 */
export interface SubappAiToolActivity {
  readonly readFiles: readonly string[]
  readonly writtenFiles: readonly string[]
  readonly gitChangedFiles: readonly string[]
}

/** 独立 AI Session 调用 SubApp 业务工具时传给 Handler 的运行上下文；不携带宿主内部对象。 */
export interface SubappToolContext {
  readonly runId: string
  readonly sessionName: string
  readonly profile: string
  readonly conversationId?: string
  readonly toolContext?: unknown
  readonly isCancelled: () => boolean
  readonly onCancel: (listener: () => void) => () => void
}

export type SubappSdkOperation = "storage.kv.get" | "storage.kv.set" | "storage.kv.delete" | "storage.transaction" | "storage.transactionAndEmit" | "storage.transaction.callback.version" | "storage.transaction.callback.commit" | "storage.transaction.callback.commitAndEmit" | "storage.transaction.callback.query" | "storage.records.get" | "storage.records.put" | "storage.records.list" | "storage.records.query" | "storage.records.batch" | "storage.records.conditionalBatch" | "storage.records.transaction" | "storage.records.transactionAndEmit" | "storage.blobs.put" | "storage.blobs.get" | "storage.blobs.delete" | "workspace.read" | "workspace.list" | "workspace.writeText" | "workspace.delete" | "workspace.project.list" | "workspace.project.bind" | "workspace.project.bindPath" | "workspace.project.remove" | "workspace.project.gitStatus" | "workspace.project.gitDiff" | "workspace.project.gitLog" | "workspace.project.revert" | "workspace.project.gitCommit" | "workspace.project.gitBranches" | "workspace.project.gitCreateBranch" | "workspace.project.gitSwitchBranch" | "workspace.project.commandsGet" | "workspace.project.commandsSave" | "workspace.project.runPreset" | "workspace.project.checkpointsList" | "workspace.project.rollbackCheckpoint" | "workspace.project.intelligence" | "workspace.project.intelligence.save" | "workspace.project.intelligence.proposal" | "system.notify" | "network.fetch" | "browser.open" | "ai.models" | "ai.session.open" | "ai.session.configure" | "ai.session.get" | "ai.session.send" | "ai.session.abort" | "ai.session.history" | "ai.session.close" | "service.call" | "connectors.list" | "connectors.invoke" | "jobs.enqueue" | "jobs.schedule" | "jobs.scheduleRecurring" | "jobs.emitEvent" | "jobs.get" | "jobs.list" | "jobs.cancel" | "jobs.delete" 
  | "knowledge.list" | "knowledge.cards" | "knowledge.search" | "knowledge.read" | "knowledge.saveDocument" | "knowledge.deleteDocument" | "knowledge.folders" | "knowledge.createFolder" | "knowledge.saveImage" | "knowledge.readImage"
  | "knowledge.organizer.list" | "knowledge.organizer.enable" | "knowledge.organizer.onDemand" | "knowledge.organizer.configure" | "knowledge.organizer.enqueue" | "knowledge.organizer.apply" | "knowledge.organizer.dismiss"
  | "events.publish" | "events.transactionRecords" | "events.list" | "events.subscribe" | "events.unsubscribe"

export type SubappRecordMutation =
  | { type: "put"; collection: string; key: string; value: unknown }
  | { type: "delete"; collection: string; key: string }

export type SubappRecordCondition =
  | { collection: string; key: string; exists: false }
  | { collection: string; key: string; exists: true; value: unknown }

export type SubappConditionalBatchResult = { ok: true } | { ok: false; conflictIndex: number }

export type SubappRecordFilter =
  | { field: string; equals: string | number | boolean | null }
  | { field: string; gt: number }
  | { field: string; gte: number }
  | { field: string; lt: number }
  | { field: string; lte: number }

export interface SubappRecordQuery {
  limit?: number
  after?: string
  filters?: readonly SubappRecordFilter[]
}

export interface SubappRecordPage {
  records: readonly { key: string; value: unknown }[]
  nextCursor?: string
}

export type SubappRecordTransactionAction = SubappRecordMutation
  | { type: "get"; collection: string; key: string }
  | { type: "query"; collection: string; options?: SubappRecordQuery }

export type SubappRecordTransactionResult =
  | { ok: true; results: readonly (null | { record: { key: string; value: unknown } | null } | { page: SubappRecordPage })[] }
  | { ok: false; conflictIndex: number }

export type SubappStorageTransactionCondition = SubappRecordCondition
  | { type: "kv"; key: string; exists: false }
  | { type: "kv"; key: string; exists: true; value: unknown }

export type SubappStorageTransactionAction = SubappRecordTransactionAction
  | { type: "kv.get"; key: string }
  | { type: "kv.set"; key: string; value: unknown }
  | { type: "kv.delete"; key: string }

export type SubappStorageTransactionResult =
  | { ok: true; results: readonly (null | { record: { key: string; value: unknown } | null } | { page: SubappRecordPage } | { kv: { exists: false } | { exists: true; value: unknown } })[] }
  | { ok: false; conflictIndex: number }

export interface SubappCallbackTransaction {
  kv: {
    get(key: string): Promise<unknown>
    set(key: string, value: unknown): void
    delete(key: string): void
  }
  records: {
    get(collection: string, key: string): Promise<{ key: string; value: unknown } | undefined>
    query(collection: string, options?: SubappRecordQuery): Promise<SubappRecordPage>
    put(collection: string, key: string, value: unknown): void
    delete(collection: string, key: string): void
  }
}
export type SubappCallbackTransactionResult<T> = { ok: true; value: T } | { ok: false; reason: "conflict" }
export type SubappCallbackEventTransactionResult = { ok: true; jobId: string } | { ok: false; reason: "conflict" }

export interface SubappTransactionalEvent { name: string; eventId: string; data: Record<string, unknown> }
export type SubappEventTransactionResult = SubappRecordTransactionResult & { eventId?: string }
export type SubappRecordEventTransactionResult =
  | (Extract<SubappRecordTransactionResult, { ok: true }> & { jobId: string })
  | Extract<SubappRecordTransactionResult, { ok: false }>
export type SubappStorageEventTransactionResult =
  | (Extract<SubappStorageTransactionResult, { ok: true }> & { jobId: string })
  | Extract<SubappStorageTransactionResult, { ok: false }>

export interface SubappSdkRequest {
  operation: SubappSdkOperation
  payload: Record<string, unknown>
}

export interface SubappInstallReview {
  candidateId: string
  packageHash: string
  trust: { status: SubappPackageTrustStatus; publisherKeyId?: string }
  manifest: SubappPackageManifest
  upgradeTargets: readonly SubappUpgradeTarget[]
  /** Host 自动选择的更新目标；优先当前打开的同一应用。 */
  preferredUpgradeTargetId?: string
  /** 当前 package 无法验证，因而不能作为升级目标的安装实例数。 */
  unavailableUpgradeTargets: number
}

export interface SubappUpgradeTarget {
  installation: SubappInstallation
  storageSchemaVersion: number
  /** 来自已验证的当前 package，用于审核存储写入边界的变化。 */
  storageWriteAccess: "service" | "ui-and-service"
  /** Host 绑定候选、调用方和安装实例当前状态的审核凭据。 */
  reviewToken: string
}

export interface SubappInstallConfirmation {
  candidateId: string
}

export interface SubappUpgradeConfirmation extends SubappInstallConfirmation {
  installationId: string
  reviewToken?: string
  /** 兼容旧版调用；安装界面不再传递或配置此字段。 */
  grantedCapabilities?: readonly SubappCapabilityName[]
}

export interface SubappRuntimeStatus {
  installationId: string
  ui: "stopped" | "starting" | "ready" | "failed"
  service: "stopped" | "starting" | "ready" | "failed"
  updatedAt: number
  error?: { code: string; message: string }
}
