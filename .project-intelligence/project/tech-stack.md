---
id: project-tech-stack
title: 技术栈
type: project
status: verified
source:
  - package.json
  - AGENTS.md
  - AGENT.md
  - README.md
  - pnpm-workspace.yaml
created_at: 2026-12-25
updated_at: 2026-12-25
verified_at: 2026-12-25
tags:
  - tech-stack
---

# 技术栈

- 语言与类型：TypeScript（严格模式，见 `tsconfig.base.json`）。
- 包管理与工作区：pnpm@10.30.3。
- 工作区模块：

  - `cli`（app，`apps/cli`）：与桌面主进程共用 @pi/core 的终端入口。
  - `desktop`（app，`apps/desktop`）：本机 Agent 工作台：对话、工具执行、知识沉淀、界面状态全部落在可恢复的本地存储里
  - `core`（package，`packages/core`）：纯 Node 运行时层：Harness、存储、会话、审批、Git 与 IPC 路由。
  - `coding`（extension，`packages/extensions/coding`）：本机文件与 shell 工具、工作区路径边界、三档审批与项目上下文注入。
  - `kb`（extension，`packages/extensions/kb`）：本地文档知识库：原文快照、Wiki、引用、词法检索与 lint。
  - `smartui`（extension，`packages/extensions/smartui`）：模型生成界面扩展（占位）。
  - `toolsmith`（extension，`packages/extensions/toolsmith`）：工具自举扩展（占位）。
  - `web`（extension，`packages/extensions/web`）：待补充
  - `project-intelligence`（package，`packages/project-intelligence`）：Project Intelligence：项目级 AI 工程化与智能认知系统 Core
  - `shared-docs`（package，`packages/shared-docs`）：app.* 业务文档定义。
  - `shared-types`（package，`packages/shared-types`）：IPC、帧协议、领域模型与知识库契约类型。

## 主要脚本

- `dev`：`pnpm --filter @pi/desktop dev`
- `build`：`pnpm --filter @pi/desktop build`
- `gate`：`pnpm --filter @pi/desktop gate`
- `typecheck`：`tsc --noEmit -p tsconfig.json && tsc --noEmit -p apps/desktop/tsconfig.json`
- `lint`：`eslint .`
- `smoke`：`node -e "process.stdout.write('/list\n/new\n/list\n/quit\n')" | tsx --env-file-if-exists=.env apps/cli/src/main.ts --memory`

> 依赖版本以各包 `package.json` 与 `pnpm-lock.yaml` 为准。
