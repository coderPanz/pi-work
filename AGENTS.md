# 项目统一入口（AGENTS.md）

本文件是所有 Agent 进入本项目的统一入口；无论使用 Pi、Claude Code、Codex 还是其他支持文件读取 / CLI / MCP 的 Agent，都先读这里。

## 1. 项目工程约定

工程约定的权威正文在 [`AGENT.md`](./AGENT.md)，包含依赖方向、契约命名、唯一写者、错误分级、提交前检查、文档规则与前端约束。修改代码前必须遵守，不在本文件重复维护第二份规范。

## 2. 项目认知体系（Project Intelligence）

项目知识统一存放在 [`.project-intelligence/`](./.project-intelligence/README.md)，事实源为仓库内 Markdown + YAML，纳入 Git 版本管理。

新 Agent 接入顺序：

1. 阅读本文件与 [`AGENT.md`](./AGENT.md)。
2. 阅读 [`.project-intelligence/README.md`](./.project-intelligence/README.md) 与 `.project-intelligence/manifest.yaml`。
3. 根据当前任务执行 `pnpm pii context "<任务描述>" --type <feature|bugfix|refactor|ui|architecture|review>`。
4. 只读取上下文指出的相关模块知识、规范、ADR、历史经验与真实代码；不要一次加载全部知识。
5. 开发完成后执行 `pnpm pii validate`，将具有长期复用价值的变化整理为知识提案，经确认后再写入。

## 3. 常用命令

```bash
pnpm pii status                    # 项目知识与健康度概览
pnpm pii validate --json           # 一致性、来源与过期检查
pnpm pii impact                    # 根据 Git 变更分析受影响知识
pnpm pii context "<任务>" --json   # 任务级上下文组装
pnpm pii knowledge search "<词>"   # 检索项目知识
pnpm pii module list               # 模块列表
pnpm pii adr list                  # 架构决策列表
pnpm pii propose --file <file>     # 创建知识变更提案
pnpm pii diff <proposal-id>        # 查看提案 Diff
pnpm pii apply <proposal-id> --yes # 应用提案
pnpm pii:mcp                       # 启动 MCP stdio Server
pnpm pii dashboard install --workspace <工作区目录>  # 安装 Dashboard SubApp 源码
```

Pi 扩展 `@pi/ext-intelligence` 提供同一套能力的工具调用入口；MCP 与其他 Agent 接入共用 Core API。

## 4. 知识状态约定

- `verified`：已核对代码或权威文档，可作为项目事实。
- `proposed`：AI 或扫描推断，需确认后才能当作事实。
- `deprecated` / `superseded`：已过时或被替代，不应作为当前实现依据。
