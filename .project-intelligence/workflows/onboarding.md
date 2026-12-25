---
id: workflow-onboarding
title: 工作流：新 Agent 接入
type: workflow
status: verified
source:
  - 项目级 AI 工程化.md
  - AGENT.md
created_at: 2026-12-25
updated_at: 2026-12-25
verified_at: 2026-12-25
tags:
  - workflow
---

# 工作流：新 Agent 接入

1. 读取根目录 `AGENTS.md`。
2. 读取 `.project-intelligence/README.md` 与 `manifest.yaml`。
3. 执行 `pii context "<当前任务>"` 获取任务上下文。
4. 只按需读取相关模块知识与代码，不一次加载全部知识。
