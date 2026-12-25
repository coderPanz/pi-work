---
id: module-shared-docs
title: 模块：shared-docs
type: module
status: verified
source:
  - packages/shared-docs/src/index.ts
  - packages/shared-docs/package.json
  - AGENT.md
related_modules:
  - shared-docs
related_files:
  - packages/shared-docs/src/entries.ts
  - packages/shared-docs/src/workspace.ts
  - packages/shared-docs/src/settings.ts
created_at: 2026-12-25
updated_at: 2026-12-25
verified_at: 2026-12-25
tags:
  - module-overview
---

# 模块：shared-docs

- 包名：`@pi/shared-docs`
- 路径：`packages/shared-docs`
- 类型：package
- 职责：定义 `app.*` 业务文档（entries、workspace、settings、pins、trash、title、approvals、activity、changes 等）。

## 关键约束

- `app.*` 文档与条目定义只在 `packages/shared-docs/src/`。
- 文档 kind 是契约，修改需有意识并配迁移或明确接受旧数据读不出来。
- 不在此包定义 IPC 传输形状（归 `shared-types`）。
