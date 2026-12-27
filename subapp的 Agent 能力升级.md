# 任务：SubApp 平台级 Agent 能力架构重构

仓库：`/Users/tal/personal/pi-agent-desktop`

技术栈：Electron + TypeScript。

## 一、核心目标

对当前 SubApp 平台的 AI 能力进行架构级升级。

目前 SubApp 只能通过 `ai.run` 执行一次 AI Chat，缺乏真正的多步工具调用和 Agent 执行能力。

本次目标不是给研发周报等单个 SubApp 打补丁，而是将 AI 能力升级为一套**平台级、通用的 SubApp Agent Runtime**。

最终希望达到：

任何声明并获得 `ai.run` 权限的 SubApp，都可以像主应用 Agent 一样：

- 支持多步 Agent Loop，模型可以连续调用工具、获取结果并继续执行。
- 支持 SubApp 注册自己的业务工具，由模型自主决定何时调用。
- 工具通过 RPC 回到对应 SubApp Service Runtime 执行。
- 支持多轮会话、上下文管理和会话恢复。
- 支持执行中止、超时、预算控制。
- 工具调用与执行结果通过现有 ai-progress 投影到 SharedChat。
- 支持结构化输出，供 SubApp 完成后续业务处理。

**核心原则：Agent 编排、工具调度和执行治理由宿主平台负责，SubApp 只负责提供业务工具和消费执行结果。**

## 二、现有架构与重点调研范围

以下模块必须先阅读真实实现，不能仅根据描述直接修改。

### 1. AI Session 与执行链路

位置：`apps/desktop/src/main/subapps/`

重点文件：

- `sd.dispatcher.ts`
- `ai-service.ts`
- `ai-session-manager.ts`
- `ai-session-service.ts`
- `ai-session-worker.ts`
- `ai-session-protocol.ts`
- `ai-progress.ts`

当前执行链路：

`ai.run → SubappAiService.run → SubappAiRunGovernor → SubappAiSessionManager.runPrompt`

当前 `runPrompt` 主要执行一次 `submit + wait`，获取最后一条 Assistant Message 后返回，没有完整建立平台级多步 Agent 执行语义。

需要重点研究 `@earendil-works/pi-durable` 的 Harness Session、Host、Extension、Tool 和 Submission 机制，判断如何复用其原生 Agent Loop。

**优先扩展现有 Harness 能力，不要自己实现第二套 Agent Runtime。**

### 2. SubApp 工具注册机制

当前主对话已经存在一套工具代理体系：

`manifest.extension.tools → extension-proxy.ts → extension-registry.ts → SubappToolRpc → pi-subapp:tool-request → SubApp Service Runtime`

SubApp Preload 已提供：

`piSubapp.tools.handle(name, handler)`

目前这套机制没有完整接入独立 AI Session。

本次需要重点研究如何复用现有工具代理机制，让 SubApp 注册的工具能够被自己的独立 AI Session 调用。

要求同时支持本地执行和 UtilityProcess Worker 执行两种模式。

### 3. 权限与资源治理

重点阅读：

- `packages/shared-types/src/subapps.ts`
- `packages/shared-types/src/limits.ts`
- `scoped-coding-tools.ts`
- `inherited-host-tools.ts`
- `SubappAiRunGovernor`
- `SubappAiModels`

保留现有 Capability、Grant、Profile、沙箱、审计、并发、时长、Token 配额和结果大小限制。

现有 workspace.*、project.*、command.run、network.fetch 及继承本机工具的授权规则不能被破坏。

### 4. SharedChat

继续复用：

`renderer/src/shared-chat/index.tsx`

即 `<pi-shared-chat>`。

不复制宿主聊天组件，确保多步 Tool Call、Tool Result、执行状态和中止状态能够正确展示。

## 三、核心设计与实现要求

### 1. 真正的 Agent Loop

一次 Agent Run 必须支持：

模型调用工具 → 宿主执行 → 结果回灌 → 模型继续推理 → 再次调用工具 → 最终返回结果。

由 Harness 和宿主负责执行循环及治理。

需要支持最大执行步数、工具调用次数、Token 预算、执行超时、工具超时和 AbortSignal。

兼容现有 `ai.run` 调用方，不能破坏原有单次执行语义。必要时提供明确的新旧执行模式。

### 2. SubApp 自有工具

SubApp 可以声明工具并在 Service Runtime 注册 Handler。

需要打通完整链路：

`Agent → Tool Extension → 权限校验 → SubappToolRpc → Worker / 主进程 → SubApp Service Runtime → Handler → Tool Result → Agent`

要求：

- 工具仅对当前 installationId 的独立 AI Session 可见。
- 不同 SubApp 之间严格隔离。
- 不直接暴露主对话 Agent 的工具 Registry。
- 工具参数经过 Schema 校验。
- 工具执行遵守权限、超时、结果大小限制。
- 支持取消、异常处理和 pending RPC 清理。
- 工具返回内容视为不可信数据。
- 不允许工具注册绕过现有沙箱和权限体系。

优先复用 `extension-proxy.ts`、`extension-registry.ts`、`SubappToolRpc` 和现有 Preload 通信机制。

### 3. 多轮会话

基于现有 Harness Session 和 SQLite 持久化能力，完善：

- conversationId。
- 会话创建与恢复。
- 多轮消息历史。
- 会话隔离。
- Context Snapshot。
- 中止与异常后的状态恢复。

避免重复维护 Harness 已经持久化的数据。

### 4. 结构化输出与业务副作用

保留 `outputSchema` 或等价的结构化输出能力。

Agent 可以生成业务操作意图、Patch 和修改建议，但不能绕过 SubApp 既有业务路径直接执行需要用户授权的副作用。

特别是需要用户手势的操作，必须继续遵守现有授权机制。

### 5. 兼容性

如果涉及 Manifest、Capability、SDK Operation 或 storage schema 变化，遵循现有版本管理机制。

重点检查：

- `package-store.ts`
- `upgrade-compatibility.ts`
- formatVersion / apiVersion
- storageSchemaVersion

旧 SubApp 必须保持兼容。

不要随意新增依赖，不要推翻现有架构，也不要修改无关模块。

## 四、研发周报接入

第一个消费者：

`/Users/tal/Library/Application Support/@pi/desktop/workspace/subapps/weekly-report`

当前采用 `ai_chat` + `buildSystemPrompt` + `{reply, patch, restore}` JSON 协议，由 UI 应用模型返回的修改结果。

需要基于新平台能力改造为普通 Agent Tool Consumer。

建议提供的业务工具：

- 读取周报模板。
- 读取历史周报。
- 读取当前编辑内容。
- 获取项目上下文。
- 修改指定周报模块。

要求：

1. AI 能够根据任务自主决定调用哪些工具。
2. 支持多步读取和修改。
3. 严格遵循周报模板。
4. 历史周报仅作为参考，不能冒充本周成果。
5. 局部修改不能覆盖无关内容。
6. 最终返回结构化结果。
7. 只有用户明确要求保存时，才走现有保存路径。

保存仍然经过现有 `save-dialog` 和 `save_draft` 业务流程。

特别注意 `piSubapp.yach.saveWeeklyDraft` 的用户手势要求，以及 `navigator.userActivation.isActive`。

不能因为引入 Agent 就绕过原有保存授权。

周报只是第一个消费者，平台架构不能针对周报做特殊处理。

修改 SubApp 后递增 `packageVersion`，遵循 Package Store 不可变版本规则。

## 五、实施流程

按照以下顺序执行：

**第一阶段：代码调研**

阅读相关代码，重点研究 Harness 原生 Agent Loop、现有工具代理机制、本地与 Worker 执行差异。

输出简要现状分析，明确当前问题、可复用模块和技术风险。

**第二阶段：架构设计**

明确 Agent Loop、工具注册、RPC、权限治理、Session 管理和兼容策略。

输出：

`docs/subapp-agent/架构设计.md`

设计需要有必要的架构图和关键调用时序图，不需要为了文档而过度设计。

**第三阶段：平台能力实施**

在现有架构上增量改造，优先完成 Agent Loop、SubApp 工具调用、本地与 Worker 双模式、会话管理和 Progress 集成。

**第四阶段：研发周报接入**

使用新平台能力改造周报，验证通用工具注册与多步 Agent 执行。

**第五阶段：测试与交付**

补充必要的自动化测试、接入文档和 CHANGELOG。

不要只停留在架构分析和方案设计阶段，最终需要完成实际代码改造。

## 六、测试与验收

重点验证：

1. 一次 Agent Run 能连续调用多个工具，并根据工具结果继续执行。
2. 工具结果能够正确回灌模型。
3. SubApp 工具只在对应安装实例的 AI Session 中可见。
4. 本地模式和 UtilityProcess 模式均能正常调用工具。
5. 工具超时、中止、异常和 Worker 崩溃能够正确处理。
6. 多轮会话可以持久化和恢复。
7. 旧版 `ai.run` 调用方不回归。
8. 现有宿主工具权限不发生变化。
9. SharedChat 正确展示工具调用时间线。
10. 周报能够完成多步读取、局部修改和结构化输出。
11. 未明确保存时不产生业务副作用，明确保存后仍走原有授权路径。

按照仓库现有规范执行：

- TypeScript 类型检查。
- ESLint。
- Build。
- checks/。
- subapp-m1-*。
- yach-connector.ts。
- inspect_subapp。
- diagnose_subapp。
- prepare_subapp_install。

能自动化的尽量自动化。

不能执行的检查必须明确标记，不能伪造通过结果。

## 七、最终交付

完成后输出：

1. 核心架构变化及执行链路。
2. 关键技术决策与设计原因。
3. 新增和修改的核心文件。
4. SubApp Agent 工具注册及调用方式。
5. 研发周报接入情况。
6. 权限、安全与兼容性说明。
7. 已执行的测试及结果。
8. 未完成事项与已知问题。

遵循仓库现有 Git 规范，不覆盖用户已有修改，不擅自执行破坏性操作。

**最终目标：让 SubApp 平台真正具备通用 Agent 能力。后续任何 SubApp 都可以直接复用平台提供的 Agent Runtime，只需要关注自身业务工具和业务逻辑，而不需要重复开发 Agent 编排体系。**