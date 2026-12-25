---
id: workflow-code-review
title: 工作流：代码评审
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

# 工作流：代码评审

1. 执行 `pii context "<变更范围>" --type review`。
2. 对照规范、模块约束与 ADR 检查变更。
3. 运行项目要求的检查命令。
