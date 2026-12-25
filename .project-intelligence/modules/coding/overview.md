---
id: module-coding
title: 模块：coding
type: module
status: verified
source:
  - packages/extensions/coding/src/index.ts
  - packages/extensions/coding/src/context.ts
  - packages/extensions/README.md
related_modules:
  - coding
related_files:
  - packages/extensions/coding/src/index.ts
  - packages/extensions/coding/src/context.ts
  - packages/extensions/coding/src/policy.ts
created_at: 2026-12-25
updated_at: 2026-12-25
verified_at: 2026-12-25
tags:
  - module-overview
---

# 模块：coding

- 包名：`@pi/ext-coding`
- 路径：`packages/extensions/coding`
- 类型：extension
- 职责：本机文件与 shell 工具、工作区路径边界、三档审批、项目上下文注入。

## 工具

`read`、`list_dir`、`grep`、`glob`、`write`、`edit`、`apply_patch`、`git_commit`、`bash`。

## 关键机制

- `guard.ts` / `paths.ts`：工作区路径边界，软链越界拒绝。
- `policy.ts`：三档审批 allow / ask / deny；灾难性命令直接 deny。
- `context.ts`：把项目约定与结构注入 system prompt；优先 `AGENTS.md`，兼容回退 `AGENT.md`。
- `tools/apply-patch.ts`：多文件先全量校验，再临时文件 + rename，失败回滚。
- `tools/git-commit.ts`：必须显式传 `paths`，只提交点名文件，不 push/amend。

## 关键约束

- 工具名是契约，写入会话历史后不能改名。
- 副作用工具默认 `unsafe` 且串行；只读工具标 `safe`。
- 审批策略写成可独立核对的纯函数，不散落在 UI 事件中。
