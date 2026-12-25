---
id: project-architecture
title: 整体架构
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
  - architecture
---

# 整体架构

## 模块划分

| 模块 | 路径 | 类型 | 职责 |
|---|---|---|---|
| `cli` | `apps/cli` | app | 与桌面主进程共用 @pi/core 的终端入口。 |
| `desktop` | `apps/desktop` | app | 本机 Agent 工作台：对话、工具执行、知识沉淀、界面状态全部落在可恢复的本地存储里 |
| `core` | `packages/core` | package | 纯 Node 运行时层：Harness、存储、会话、审批、Git 与 IPC 路由。 |
| `coding` | `packages/extensions/coding` | extension | 本机文件与 shell 工具、工作区路径边界、三档审批与项目上下文注入。 |
| `kb` | `packages/extensions/kb` | extension | 本地文档知识库：原文快照、Wiki、引用、词法检索与 lint。 |
| `smartui` | `packages/extensions/smartui` | extension | 模型生成界面扩展（占位）。 |
| `toolsmith` | `packages/extensions/toolsmith` | extension | 工具自举扩展（占位）。 |
| `web` | `packages/extensions/web` | extension | 待补充 |
| `project-intelligence` | `packages/project-intelligence` | package | Project Intelligence：项目级 AI 工程化与智能认知系统 Core |
| `shared-docs` | `packages/shared-docs` | package | app.* 业务文档定义。 |
| `shared-types` | `packages/shared-types` | package | IPC、帧协议、领域模型与知识库契约类型。 |

## 工作区内部依赖

- `cli` → `core`
- `cli` → `coding`
- `cli` → `kb`
- `cli` → `shared-types`
- `desktop` → `core`
- `desktop` → `coding`
- `desktop` → `kb`
- `desktop` → `web`
- `desktop` → `shared-docs`
- `desktop` → `shared-types`
- `core` → `shared-docs`
- `core` → `shared-types`
- `coding` → `shared-docs`
- `coding` → `shared-types`
- `kb` → `shared-docs`
- `kb` → `shared-types`
- `smartui` → `shared-docs`
- `smartui` → `shared-types`
- `toolsmith` → `shared-docs`
- `toolsmith` → `shared-types`
- `shared-docs` → `shared-types`

## 依赖方向说明

依赖边来自各模块 `package.json` 的 dependencies；更详细的工程约束见 `standards/coding.md` 与 `AGENTS.md` / `AGENT.md`。
