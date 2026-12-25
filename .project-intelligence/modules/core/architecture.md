---
id: module-core-architecture
title: core 模块架构
type: module
status: verified
source:
  - packages/core/src/index.ts
  - packages/core/README.md
related_modules:
  - core
related_files:
  - packages/core/src/harness/host.ts
  - packages/core/src/session/manager.ts
  - packages/core/src/frames/frame-hub.ts
  - packages/core/src/storage/create-storage.ts
created_at: 2026-12-25
updated_at: 2026-12-25
verified_at: 2026-12-25
tags:
  - module-architecture
---

# core 模块架构

## 装配链路

`createStorage` → `HarnessHost.open`（`openHarness` + `createPiRegistry`）→ `SessionManager.open` → `FrameHub` → 接入层（CLI 渲染器或桌面 IPC/推送）。

## 分层

| 目录 | 职责 |
|---|---|
| `harness/` | Harness 打开、恢复、注册表、提交物化、崩溃探针 |
| `storage/` | SQLite 文件库 / 内存库创建；物理删除会话（级联事务） |
| `session/` | 会话列表、新建、切换、分叉、重置、压缩、队列模式 |
| `frames/` | 多会话 watch → seq → sink，保证已提交状态驱动界面 |
| `approvals/` | 审批 broker，超时与拒绝策略 |
| `agent/` | 模型网关、模型设置、Node 执行环境、macOS Seatbelt 沙箱、标题摘要 |
| `ipc/` | IpcRouter 与 chat input 处理 |
| `git/` | 本轮改动统计与 diff 基线 |
| `diagnostics/` | 脱敏诊断摘要 |

## 错误分级

- `UserError`：当前状态不满足操作前提。
- `ConfigError`：配置缺失，必须改配置。
- `SessionFailed`：存储失败，Harness 不可用，唯一正确处理是重建 Harness。
