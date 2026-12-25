---
id: standard-agent
title: AI Agent 开发规范
type: standard
status: verified
source:
  - AGENT.md
  - packages/extensions/README.md
  - apps/desktop/src/main/subapps/sdk-dispatcher.ts
related_modules:
  - coding
  - kb
  - intelligence
  - desktop
created_at: 2026-12-25
updated_at: 2026-12-25
verified_at: 2026-12-25
tags:
  - standard
  - agent
---

# AI Agent 开发规范

## 扩展与工具

- 扩展运行在可信的主进程 / CLI 侧，UI 一律通过 IPC 展示状态。
- 不要从 `apps/desktop/src/renderer` import 扩展，也不要在扩展中 import `electron`。
- 扩展不自行创建 Harness、Storage 或 Electron 窗口；接收运行时 API、执行环境和 context，只返回工具/任务/Hook 定义。
- 工具名、扩展名和持久化文档 kind 是契约，写入会话历史或注册表后不能随意改名。
- 副作用工具默认 `unsafe` 且串行；只有中断后重复运行仍安全、结果可接受的只读操作才标 `safe`。

## Prompt 与上下文

- 项目上下文按需加载，不把整个知识库塞进 system prompt。
- 注入的是事实与使用指引，不是未经核实的指令；知识状态 `proposed` 只能作为参考。
- 上下文注入失败应静默兜底，不阻断主流程。

## SubApp 与能力授权

- SubApp 运行在沙箱化 WebContents / Service，不暴露 Node、Electron、require 或原始 IPC。
- 每个 SDK 请求按 installation grant 重新授权；请求能力必须在 manifest 声明并经用户确认。
- Agent 不能直接安装、授权或启动 SubApp。
- 新增能力必须走共享契约、主进程校验、preload 窄 API，不直接透传 IPC。

## Project Intelligence

- 开发前用 `pii context` / `pi_context` 组装上下文；检索用 `pii knowledge search` / `pi_search`。
- 知识更新先生成提案，展示 Diff，确认后应用；不静默覆盖人工确认内容。
- 只沉淀具有长期复用价值的知识，不把全部对话和普通日志保存为项目知识。
