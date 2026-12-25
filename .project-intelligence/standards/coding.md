---
id: standard-coding
title: 通用代码规范
type: standard
status: verified
source:
  - AGENTS.md
  - AGENT.md
  - AGENTS.md
created_at: 2026-12-25
updated_at: 2026-12-25
verified_at: 2026-12-25
tags:
  - standard
  - coding
---

# 通用代码规范

项目工程约定的权威来源是根目录 `AGENTS.md`（统一入口）与 `AGENT.md`（工程约定正文）。

## 核心约束摘要

- 依赖方向与导入边界以 ESLint `no-restricted-imports` 与 `AGENT.md` 为准。
- Extension / Tool / Document kind / Entry kind / Task name / provider id 一旦写入库不再改名。
- 唯一写者：Harness 只存在于主进程或 CLI 进程，渲染进程通过 IPC 请求变更。
- 错误按范围分级：`UserError`、`ConfigError`、`SessionFailed`。
- 提交前必须通过：`pnpm typecheck && pnpm lint && pnpm smoke && pnpm build`。
- 不新增或维护 `.test.*` 自动化测试文件；不自动 commit / push。

> 修改规范前请先核对 `AGENT.md` 原文，本页只是索引与摘要。
