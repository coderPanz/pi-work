---
id: standard-backend
title: 后端与主进程开发规范
type: standard
status: verified
source:
  - AGENT.md
  - packages/core/src/index.ts
  - apps/desktop/src/main/subapps/sdk-dispatcher.ts
related_modules:
  - core
  - desktop
created_at: 2026-12-25
updated_at: 2026-12-25
verified_at: 2026-12-25
tags:
  - standard
  - backend
---

# 后端与主进程开发规范

## 依赖与边界

- `packages/core` 是纯 Node 运行时层；`apps/cli` 与桌面主进程共用它。
- 依赖方向：`main → core → shared-docs / shared-types`；`core → pi-durable / pi-ai / chord`。
- `packages/**`、`apps/cli/**` 不得 import `electron`；Electron 相关代码只在桌面主进程/preload/renderer 边界。

## 唯一写者

- Harness 只活在主进程或 CLI 进程；一个库文件只允许一个 Harness。
- 渲染进程只有只读副本，通过 `IpcMap` 请求变更。
- 物理删除会话必须空闲时调用、单事务级联删除，且不碰 `durable_metadata.next_id / next_seq`。

## 错误处理

- `UserError`：当前状态不满足操作前提。
- `ConfigError`：配置缺失，必须改配置。
- `SessionFailed`：存储失败，Harness 不可用；唯一正确处理是重建 Harness。
- 不吞掉需要显式处理的错误；只对“拿不到上下文不是错误”类只读兜底静默。

## 契约与存储

- IPC / 推送 / 错误码 / SubApp SDK 契约只在 `packages/shared-types`；`app.*` 只在 `packages/shared-docs`。
- 名称是契约：Extension / Tool / Document kind / Entry kind / Task name / provider id 一旦写入库不再改名。
- 不提前引入新数据库或第二套抽象；优先复用现有存储与能力授权机制。
