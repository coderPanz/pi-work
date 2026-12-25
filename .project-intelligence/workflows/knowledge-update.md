---
id: workflow-knowledge-update
title: 工作流：知识更新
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

# 工作流：知识更新

1. 执行 `pii validate` 获取过时、冲突与缺失证据。
2. 生成知识变更提案并展示 Diff。
3. 经确认后写入；未确认内容保持 `proposed`。
4. 写入后再次执行 `pii validate`。
