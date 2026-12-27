# @pi/extensions

Pi Agent Desktop 的**本机能力扩展集合**。扩展把工具、任务（Task）和运行前后钩子（Hook）注册到 pi-durable 的注册表；它们由 CLI 和 Electron **主进程**装配，渲染进程不直接 import 或执行扩展代码。

## 当前状态
| 包 | 状态 | 职责 |
|---|---|---|
| [`@pi/ext-coding`](./coding/) | ✅ 已接入 | 本机文件、检索、补丁、Git 提交与 shell 工具，工作区路径边界、三档审批 |
| [`@pi/ext-kb`](./kb/) | ✅ 已接入 | 本地文档、原文快照、Wiki、引用和词法检索 |
| [`@pi/ext-intelligence`](./intelligence/) | ✅ 已接入 | Project Intelligence 的 Pi 工具与 PromptSection |
| [`@pi/ext-web`](./web/) | ✅ 已接入 | 桌面主对话网页搜索 |
| [`@pi/ext-toolsmith`](./toolsmith/) | 🚧 占位 | 工具自举：生成、校验、试跑、人工确认安装与热替换 |
| [`@pi/ext-smartui`](./smartui/) | 🚧 占位 | 模型生成的界面；先实现 DSL 白名单校验，再实现渲染 |

`coding`、`kb`、`intelligence` 已被 CLI 与桌面运行时注册，`web` 仅注册在桌面主对话；`toolsmith`、`smartui` 仍是占位。内存模式不注册知识库，避免写入本地资料。

## 装配方式

调用方创建扩展，再把它交给 `@pi/core` 的 `createPiRegistry`：

```ts
import { createPiRegistry } from "@pi/core"
import { createCodingExtension } from "@pi/ext-coding"

const registry = createPiRegistry({
  extensions: [
    createCodingExtension({
      workspace: paths.workspace,
      approve: approver,
    }),
  ],
})
```

实际装配位置：

- `apps/cli/src/main.ts`：通过终端的单消费者事件队列处理审批；非交互模式自动拒绝需要审批的调用。
- `apps/desktop/src/main/runtime.ts`：通过 `ApprovalBroker` 把审批请求推送到渲染进程。

扩展不应自行创建 `Harness`、`Storage` 或 Electron 窗口。它们接收运行时给出的 API、执行环境和 `context`，并只返回工具/任务/Hook 定义。

## `@pi/ext-coding`

`createCodingExtension(options)` 注册名为 `coding` 的扩展，提供：

| 工具 | 说明 | 重放 / 并发策略 |
|---|---|---|
| `read` | 读取工作区内文件 | `safe` / 默认并发 |
| `list_dir` | 列出工作区内目录 | `safe` / 默认并发 |
| `grep` | 在工作区内按字面或正则检索 | `safe` / 默认并发 |
| `glob` | 在工作区内按路径模式检索 | `safe` / 默认并发 |
| `write` | 写入文件 | `unsafe` / 串行 |
| `edit` | 精确替换编辑文件 | `unsafe` / 串行 |
| `apply_patch` | 一次校验并执行多文件补丁 | `unsafe` / 串行 |
| `git_commit` | 只提交显式点名的文件，不 push、不 amend | `unsafe` / 串行 |
| `bash` | 从工作区起点运行 shell 命令 | `unsafe` / 串行 |

### 工作区边界

`workspace` 是相对路径的解析基准。文件工具的路径会在调用前校验，越出工作区或通过软链接指向工作区外都会拒绝；`bash` 的起始 `cwd` 也必须在工作区内。

默认策略信任工作区写入（`trustWorkspaceWrites: true`）和沙箱内命令（`trustBash: true`），危险命令仍直接拒绝；会话审批模式为 `ask` 时会临时切回逐次询问（写文件与有副作用的命令），超时或无答复按拒绝处理。这不是操作系统沙箱：`bash` 的边界由 macOS Seatbelt 约束，其他平台为应用层检查。

### 审批策略

工具执行前的 Hook 将调用分为三档：

| 判定 | 示例 | 行为 |
|---|---|---|
| `allow` | 只读检索、默认模式下的工作区写入、受限的只读 shell 命令 | 直接执行 |
| `ask` | `ask` 审批模式下的 `write`/`edit`/`apply_patch`、未知或有副作用的 shell 命令 | 调用 `approve`，超时或无答复即拒绝 |
| `deny` | 抹盘、根目录/家目录破坏性删除、关机重启、fork 炸弹等 | 不执行，并把拒绝说明返回给模型 |

`approve` 可省略；省略时所有 `ask` 调用都按拒绝处理。默认审批超时为 120 秒，可用 `approvalTimeoutMs` 覆盖。会话级审批模式由 `app.approval-mode` 控制。

## `@pi/ext-kb`

主对话可通过 `kb_ingest` 导入工作区内不超过 1 MiB 的 UTF-8 文本，经 `kb_read` 读取后由模型整理，使用 `kb_write_page` 保存引用原文版本的 Markdown Wiki。`kb_list`、`kb_search` 和 `kb_lint` 分别列出、词法检索、检查死链和失效引用；`kb_forget` 移除当前资料但保留历史快照，相关 Wiki 仍可能被检索到。资料变更需重新导入，引用旧版本的页面会标记过期。搜索支持中文子串，不是语义搜索；超过扫描或结果上限会返回截断标志。

`kb_related` 可按文档或 Wiki 查询已存在的正向、反向引用及来源过期状态；同名 Wiki 的标题链接无法唯一解析时不会猜测目标。自动整理会从标题、别名、标签和标题词召回候选，由模型选择关联；这不是语义检索，也不能保证发现所有相关文档。引用与反向关联按现有页面实时计算，不改写被引用页面，旧页面无需迁移。

桌面自动整理和按需整理默认关闭。自动整理处理现有文档，编辑保存后等待 1 分钟合并整理；已成功整理且正文和标题未变时跳过。开启按需整理后，Agent 可用 `kb_prepare_document` 为选中的用户文档补建或更新 Wiki，任务后台运行，回答仍须读取当前原文；是否调用由 Agent 决定。小范围改动可基于上次快照发送变更前后片段；其他长文按段处理并保存进度，失败后手动重试，不会发布部分结果。整理支持独立模型和每日 Token 软限额；统计依赖服务商报告，未知用量和单次超额意味着它不是计费硬上限。分段摘要可能遗漏细节，过期 Wiki 仍须查看最新原文。

知识库存放在数据根的 `knowledge/`，原文内容按 hash 保存，来源记录维护当前与历史版本。Wiki 正文可能有错误，引用只能帮助追溯，不能保证结论真实。桌面 UI 由用户工作区安装的知识库 SubApp 提供，通过 `piSubapp.knowledge` 使用经 `knowledge.query`、`knowledge.write`、`knowledge.organize` 授权的 SDK；Agent 扩展与知识库 SubApp 共用同一知识存储。卸载知识库应用不会删除文档、Wiki、来源快照或图片，也不会关闭 Agent 检索。不支持 PDF 等二进制文档。

## 开发约定

1. **扩展运行在可信的主进程 / CLI 侧，UI 一律通过 IPC 展示状态。**不要从 `apps/desktop/src/renderer` import 扩展，也不要在扩展中 import `electron`。
2. **工具名、扩展名和持久化文档 kind 是契约。**已经写入会话历史或注册表的名字不能随意改名。
3. **将策略写成可独立核对的纯函数。**尤其是路径判断、审批分类、危险命令识别；不要把安全规则散落在 UI 事件中。
4. **副作用工具默认 `unsafe` 且串行。**只有中断后重复运行仍安全、结果可接受的只读操作，才标为 `safe`。
5. **接入注册表前确认真实行为。**手动验证路径边界、审批、策略和工具注册，不新增或维护测试文件及专用 fixture。

## 验证

```bash
pnpm typecheck && pnpm lint && pnpm smoke && pnpm build
```

`pnpm smoke` 用 CLI 的内存存储验证真实装配链路，不依赖网络或模型凭证。安全边界与副作用另做必要的手动验证；不新增测试 npm/CI 任务。

## 相关文档

- 根项目架构与工具审批说明：[`README.md`](../../README.md)
- 共享运行时、注册表与装配入口：[`packages/core/README.md`](../core/README.md)
- CLI 的审批交互：[`apps/cli/README.md`](../../apps/cli/README.md)
- 长期设计：[`docs/核心架构设计/技术方案.md`](../../docs/核心架构设计/技术方案.md)
