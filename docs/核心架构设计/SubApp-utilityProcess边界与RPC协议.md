# SubApp utilityProcess 边界与 RPC 协议

> 适用范围：`apps/desktop` 主进程内的 SubApp 平台。本文记录当前 6 个 `utilityProcess` worker 的职责、双向 RPC 协议、崩溃恢复、按需启动与本地回退策略。类型定义以源码为准。

## 1. 总原则

- **UI / 窗口 / 审批 / 模型配置读取仍留主进程**：`WebContentsView`、`BrowserWindow`、原生弹窗、`ModelSettings` 与密钥只在主进程持有。
- **非 UI 编排进入 `utilityProcess`**：SQLite 存储、资源账本、Job 调度、包构建编排、SubApp AI 会话、事件总线/outbox pump 各自独立进程执行。
- **每个 worker 独立故障隔离**：任意 worker 被强杀不影响主对话主进程；下次请求自动重建（或进入恢复流程）。
- **按需启动，不做无意义常驻**：
  - 空数据根不启动任何 SubApp worker。
  - 无互联事件声明不启动 event-bus worker。
  - 无 `subapps/jobs` 目录不启动 job-scheduler worker。
  - 无资源扣费/查询不启动 resource-ledger worker。
  - package-builder worker 空闲 10 秒自动退出。
- **本地回退**：非 Electron 环境或 worker 文件缺失时，各服务回退到主进程内实现，保持测试与 CLI 可用。

## 2. 六个 worker 边界

| Worker | 入口文件 | 进程内承载 | 启动时机 | 持久状态 |
|---|---|---|---|---|
| Storage | `dist/main/subapp-storage-worker.mjs` | 每个 installation 的 `StorageBroker`（SQLite / Blob / KV / Records / 配额） | 首次 storage SDK 调用 | `subapps/...` 下 SQLite / Blob |
| Resource Ledger | `dist/main/subapp-resource-ledger-worker.mjs` | `SubappResourceLedger`（按 installation / Job 计费） | 首次 charge / usage / reconcile | `subapps/resource-usage.sqlite` |
| Job Scheduler | `dist/main/subapp-job-scheduler-worker.mjs` | `SubappJobScheduler`（持久队列、重试、周期、取消、恢复） | 有 jobs 目录或首次 enqueue / drain / 查询 | `subapps/jobs/*.json`, `subapps/audit/jobs.jsonl` |
| Package Builder | `dist/main/subapp-package-builder-worker.mjs` | `SubappPackageBuilder` 编排（快照、构建、manifest/bundle 校验、发布/签名回调） | 首次 build / inspect / inspectRuntime；空闲 10s 退出 | 包产物在 `subapps/packages`，构建使用临时目录 |
| AI Session | `dist/main/subapp-ai-session-worker.mjs` | `SubappAiSessionManager`（独立 HarnessHost / SQLite / 模型调用） | 首次会话或 AI run | `subapps/installations/<id>/ai/*.sqlite` 与快照 |
| Event Bus | `dist/main/subapp-event-bus-worker.mjs` | `SubappEventBus`（事件授权路由、在线订阅、outbox pump、发布与 Job 交接） | 仅声明互联事件的应用 `resume` 后 | 通过 storage worker 持久化 outbox / pending events |

所有 worker 通过 `utilityProcess.fork(workerPath, args, { serviceName, stdio: "pipe" })` 启动；打包后在 `app.asar/dist/main` 内直接加载（已做 asar 验收）。worker 不执行 SubApp package 代码，只处理宿主 RPC。

## 3. RPC 协议形态

各 worker 协议文件与 service 同目录：`storage-protocol.ts`、`resource-ledger-protocol.ts`、`job-scheduler-protocol.ts`、`package-builder-protocol.ts`、`ai-session-protocol.ts`、`event-bus-protocol.ts`。

### 3.1 主进程 → worker

- 请求携带唯一 `id` 与 `method / args`，service 维护 `pending` Map 和超时计时器。
- 响应区分 `ok: true, value` 与 `ok: false, error: { name, message, ... }`；主进程按 error `name` 还原具体错误类（如 `SubappResourceQuotaError`、`StorageDeniedError`、`SubappEventDeliveryCancelled`）。
- 事件/通知：
  - job worker → 主进程：`onEvent`、`onOccurrenceFinished`。
  - AI worker → 主进程：`progress`（`ViewSnapshot` 投影）、`cancelCallback`。
  - event worker → 主进程：`sendLive`（在线订阅推送）、`cancelCallback`。

### 3.2 worker → 主进程回调

- 需要主进程能力的操作通过反向 `call` 消息完成，主进程回调完成后回发响应：
  - storage：无反向回调（worker 独立打开 SQLite）。
  - resource-ledger：无反向回调。
  - job-scheduler：`canExecute`、`canDelete`、`execute`、`abortExecution`。
  - package-builder：`sign`、`validateManifest`、`inspectRuntime`。
  - ai-session：`proxy`（`readWorkspace` / `writeWorkspace` / `replaceWorkspace` / `gitStatus` / `runReadOnlyCommand` / `fetchNetwork`），遵循主进程 scoped tool 授权与审批。
  - event-bus：`installations.get/setAppMethodAccess/rotateEventEpoch`、`runtimes.interop/callEvent`、`jobs.enqueue/cancelEventJobsBy`、`storage.*`、`approve`。
- 可取消回调使用 `callbackId` 关联：主进程维护 `AbortController`，worker 发送 `cancelCallback` 或请求 abort 时触发。
- 事件总线 worker → 主进程调用统一带 `callbackId` 前缀参数；主进程解析后按原方法分发。

### 3.3 关键契约

- **事件总线 `cancelEventJobsBy`**：跨进程不能传 predicate，改为可序列化匹配 `{ installationIds?, grantIds? }`。
- **~10s package-builder 空闲退出**：每次 build 完成后重置空闲计时；空闲退出不输出“意外退出”；下次请求自动重建；`close()` 取消计时并等待正在进行的退出。
- **AI 模型配置透传**：主进程通过内存 RPC 传 `GatewayRuntimeConfig`（可选 `apiKey`）到 worker；worker 用 `createRuntimeModels()` 重建 `Models`。密钥不落日志、不落盘、不进入 SubApp 渲染层。
- **审批留主进程**：event `setAccess`、AI workspace write/replace、Agent 写入等审批仍由主进程完成，worker 只等待布尔确认或 revalidate 回执。

## 4. 崩溃恢复策略

| Worker | 退出后行为 |
|---|---|
| Storage | 下次请求重建连接并重新 `open` installation；SQLite / Blob 数据保留 |
| Resource Ledger | 下次请求重建；账本 SQLite 保留 |
| Job Scheduler | 标记 `#needsRecover`；下次请求前先 `recover()`：running → queued 并重新执行（已演练 executed=2） |
| Package Builder | 下次 build/inspect 自动重建；空闲退出不视为崩溃 |
| AI Session | 下次请求重建 worker；SQLite 会话、上下文快照保留；UI/主进程重放已打开会话 |
| Event Bus | 主进程 `RemoteEventBus` 记录已 resume 的 installation 与在线订阅（source/subscriber/send）；重建后自动重放 `resume` 与 `subscribe`，不静默丢路由/订阅 |

公共约束：

- worker 退出时清理 pending Promise（reject）与在途回调 AbortController。
- `SubappPlatform.close` 先等待 UI / restore / installation 操作收敛，再关闭事件总线与其余 worker，避免恢复任务与关闭竞态。
- 关闭/空闲后对 `closeDocument`、`unsubscribe` 等清理调用幂等，不因 worker 已退出抛未处理拒绝。

## 5. 启动与回退

- 工厂函数：
  - `createSubappStorageProvider`
  - `createSubappResourceLedger`
  - `createSubappJobScheduler`
  - `createSubappPackageBuilder`
  - `createSubappAiSessionManager`
  - `createSubappEventBus`
- 可用条件：`process.versions.electron !== undefined` 且传入 `workerPath` 且 `existsSync(workerPath)`。
- 不可用时回退本地实现（`StorageBroker` / `SubappResourceLedger` / `SubappJobScheduler` / `SubappPackageBuilder` / `SubappAiSessionManager` / `SubappEventBus` 直接在主进程内运行）。
- 打包入口由 `apps/desktop/build/build.ts` 产出 6 个 worker；`apps/desktop/src/main/index.ts` 传入 asar 内路径。

## 6. 进程数量决策（当前）

- 实测六个 worker 全部空闲常驻约 573 MB working set；单个约 70–126 MB。
- 但按需启动后常见路径常驻很少：空数据根 0 个；知识库安装/打开仅 package-builder，且空闲 10 秒后退出为 0 个。
- **当前决定：保留独立 worker，不合并为单 `subapp-platform-worker`**，以保留故障隔离。
- 后续若真实使用中同时长期常驻 ≥3 个 worker，再评估合并低频计算类 worker（package/event/job/resource），AI 与 storage 保留独立。

## 7. 验收覆盖

- 6 个 worker asar 直连 + 强杀重建演练（storage / resource-ledger / job / package / ai / event）。
- 真实 Provider 下 AI worker：runPrompt、progress、scoped tools、取消、token 账本、崩溃恢复、密钥不落盘。
- 真实已安装知识库 SubApp 全链路：安装、打开、保存、搜索、整理任务、重启恢复。
- 打包应用空数据根基线与已安装知识库冷启动基准。
