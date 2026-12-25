---
id: pi-readme
title: Project Intelligence 使用说明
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
  - readme
---

# Project Intelligence

项目智能认知系统：项目知识、模块认知、工程规范、架构决策与开发经验的统一事实源。

## 目录

- `manifest.yaml`：项目画像、模块登记与校验配置。
- `project/`：L1 项目全局知识。
- `standards/`：工程规范与设计偏好。
- `modules/`：L2 模块知识。
- `decisions/`：L3 架构决策（ADR）。
- `experiences/`：L3 开发经验。
- `workflows/`：Agent 工作流。
- `proposals/`：待审核知识变更提案（JSON，含变更前后内容与状态）。

## 常用命令

```bash
pnpm pii status
pnpm pii scan --json
pnpm pii validate --json
pnpm pii context "<任务描述>" --type feature
pnpm pii knowledge list
pnpm pii knowledge search "<关键词>"
pnpm pii module list
pnpm pii adr list
```

## Agent 接入

- Pi 扩展：`@pi/ext-intelligence`，提供 `pi_context` / `pi_search` / `pi_module` / `pi_adr` / `pi_experience` / `pi_validate` / `pi_propose` / `pi_proposal` 工具。
- MCP Server：`pnpm pii:mcp`（stdio），提供 `get_project_overview`、`get_project_architecture`、`get_module_context`、`search_project_knowledge`、`search_experiences`、`get_related_adrs`、`assemble_task_context`、`propose_knowledge_update`、`validate_project_knowledge`。
- 所有接入层共用 `@pi/project-intelligence` Core API，不各自维护知识。

## 知识更新流程

1. 生成提案：`pii propose --file proposal.json`（或 Agent 调用 `pi_propose`）。
2. 查看 Diff：`pii diff <proposal-id>`。
3. 确认后应用：`pii apply <proposal-id> --yes`；应用前会检查文件是否已被改动，避免覆盖人工确认内容。
4. 应用后执行 `pii validate`。
5. 如需撤销：`pii rollback <proposal-id>`（仅在应用后文件未被再次修改时允许）。

## Dashboard

Dashboard 为独立 SubApp，当前仅支持工作区本地安装：

```bash
pii dashboard install --workspace <工作区目录> [--force]
```

安装后在工作区通过应用工坊或 Agent 的 `prepare_subapp_install` 构建安装 `subapps/project-intelligence-dashboard`，并授予 `workspace.project` capability。Dashboard 绑定项目目录后读取 `.project-intelligence/`，支持项目概览、项目认知、知识中心、工程规范、架构决策、认知进化与 Agent 接入页面。

## 知识状态

- `verified`：已核对代码或权威文档，可作为项目事实使用。
- `proposed`：AI 或扫描推断，需人工确认后才能视为事实。
- `deprecated`：已过时，不应作为当前实现依据。
- `superseded`：已被其他知识替代。
