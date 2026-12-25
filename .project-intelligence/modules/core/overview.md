---
id: module-core
title: 模块：core
type: module
status: verified
source:
  - packages/core/src/index.ts
  - packages/core/package.json
  - AGENT.md
related_modules:
  - core
related_files:
  - packages/core/src/index.ts
created_at: 2026-12-25
updated_at: 2026-12-25
verified_at: 2026-12-25
tags:
  - module-overview
---

# 模块：core

- 包名：`@pi/core`
- 路径：`packages/core`
- 类型：package
- 职责：纯 Node 运行时层，CLI 与桌面主进程共用；禁止 import electron。

## 关键入口

- `src/index.ts`：Core 对外导出的唯一入口。
- `src/harness/host.ts`、`open-harness.ts`、`registry.ts`：Harness 生命周期与扩展注册表。
- `src/storage/create-storage.ts`、`purge.ts`：文件/内存存储与物理删除会话。
- `src/session/manager.ts`：会话操作与队列模式。
- `src/frames/frame-hub.ts`：多会话帧订阅与顺序推送。
- `src/approvals/broker.ts`：审批请求代理。
- `src/ipc/router.ts`、`agent/*`、`git/changes.ts`、`diagnostics/inspect.ts`。

## 关键约束

- 依赖方向：`main → core → shared-docs / shared-types`；`core → pi-durable / pi-ai / chord`。
- `packages/**` 与 `apps/cli/**` 不得 import `electron`。
- `pi-durable` 是 experimental，SDK 用法收敛在 `packages/core/src/harness/**`。
- 唯一写者：Harness 只活在主进程或 CLI 进程；渲染进程只读副本。
