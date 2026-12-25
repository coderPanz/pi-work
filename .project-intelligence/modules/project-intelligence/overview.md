---
id: module-project-intelligence
title: 模块：project-intelligence
type: module
status: verified
source:
  - packages/project-intelligence/package.json
  - packages/project-intelligence/src/index.ts
  - packages/project-intelligence/README.md
related_modules:
  - project-intelligence
related_files:
  - packages/project-intelligence/src/cli.ts
  - packages/project-intelligence/src/mcp.ts
  - packages/project-intelligence/src/store.ts
  - packages/project-intelligence/src/proposals.ts
created_at: 2026-12-25
updated_at: 2026-12-25
verified_at: 2026-12-25
tags:
  - module-overview
---

# 模块：project-intelligence

- 包名：`@pi/project-intelligence`
- 路径：`packages/project-intelligence`
- 类型：package
- 职责：Project Intelligence Core：项目扫描、知识模型、校验、检索、任务上下文、知识提案、Dashboard 源码与 CLI/MCP 入口。

## 关键文件

- `src/types.ts` / `frontmatter.ts`：知识元数据与 YAML frontmatter。
- `src/store.ts`：`.project-intelligence/` 原子读写、知识列表、提案列表。
- `src/scanner.ts`：扫描项目、工作区模块、内部依赖、脚本、Git 状态。
- `src/validate.ts`：来源/路径/模块/重复/过期/ADR 一致性校验。
- `src/context.ts`：任务类型识别、模块匹配、检索与预算控制。
- `src/proposals.ts`：提案创建、Diff、应用、拒绝、回滚与冲突保护。
- `src/cli.ts`：`pii` CLI；`src/mcp.ts`：stdio MCP Server。
- `dashboard/`：独立 Dashboard SubApp 源码。

## 关键约束

- 事实源是仓库内 Markdown + YAML，不引入独立数据库或向量库。
- 提案不静默覆盖人工确认内容；应用前检查文件未被修改。
- CLI、MCP、Pi 扩展、Dashboard 共用 Core API，不各自实现业务逻辑。
