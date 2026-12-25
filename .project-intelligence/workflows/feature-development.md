---
id: workflow-feature-development
title: 工作流：功能开发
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

# 工作流：功能开发

1. 执行 `pii context "<需求>" --type feature`。
2. 核对相关模块知识、规范与 ADR。
3. 阅读真实代码并确认文档是否过期。
4. 开发完成后执行 `pii validate`，将有长期价值的变化整理为知识提案。
