---
id: project-directory-map
title: 目录地图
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
  - directory-map
---

# 目录地图

## 顶层结构

- `.env`：待补充
- `.env.example`：待补充
- `.github/`：GitHub 配置与工作流。
- `.gitignore`：待补充
- `.npmrc`：待补充
- `AGENT.md`：待补充
- `AGENTS.md`：待补充
- `CHANGELOG.md`：待补充
- `README.md`：待补充
- `apps/`：应用入口（CLI / 桌面）。
- `docs/`：架构、方案与项目文档。
- `eslint.config.mjs`：待补充
- `local-docs/`：本地临时文档与笔记。
- `package.json`：待补充
- `packages/`：共享包与运行时。
- `pnpm-lock.yaml`：待补充
- `pnpm-workspace.yaml`：待补充
- `tsconfig.base.json`：待补充
- `tsconfig.json`：待补充
- `项目级 AI 工程化.md`：待补充

## 工作区模块路径

- `apps/cli` → `cli`（与桌面主进程共用 @pi/core 的终端入口。）
- `apps/desktop` → `desktop`（本机 Agent 工作台：对话、工具执行、知识沉淀、界面状态全部落在可恢复的本地存储里）
- `packages/core` → `core`（纯 Node 运行时层：Harness、存储、会话、审批、Git 与 IPC 路由。）
- `packages/extensions/coding` → `coding`（本机文件与 shell 工具、工作区路径边界、三档审批与项目上下文注入。）
- `packages/extensions/kb` → `kb`（本地文档知识库：原文快照、Wiki、引用、词法检索与 lint。）
- `packages/extensions/smartui` → `smartui`（模型生成界面扩展（占位）。）
- `packages/extensions/toolsmith` → `toolsmith`（工具自举扩展（占位）。）
- `packages/extensions/web` → `web`（待补充）
- `packages/project-intelligence` → `project-intelligence`（Project Intelligence：项目级 AI 工程化与智能认知系统 Core）
- `packages/shared-docs` → `shared-docs`（app.* 业务文档定义。）
- `packages/shared-types` → `shared-types`（IPC、帧协议、领域模型与知识库契约类型。）
