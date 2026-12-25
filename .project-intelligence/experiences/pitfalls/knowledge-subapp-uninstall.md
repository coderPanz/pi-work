---
id: exp-knowledge-subapp-uninstall
title: 经验：卸载知识库 SubApp 不会删除知识数据
type: experience
status: verified
source:
  - README.md
  - apps/desktop/DESIGN_SYSTEM.md
  - packages/extensions/README.md
related_modules:
  - kb
  - desktop
related_files:
  - packages/extensions/kb/src/store.ts
created_at: 2026-12-25
updated_at: 2026-12-25
verified_at: 2026-12-25
tags:
  - experience
  - knowledge
---

# 经验：卸载知识库 SubApp 不会删除知识数据

## 结论

知识库 UI 是独立 SubApp，但知识数据由主进程 `KnowledgeStore` 管理；卸载应用不会删除知识文档、来源快照、Wiki 与图片，也不会关闭 Agent 的知识检索。

## 影响

- 不要为了实现“卸载清理”而删除数据根下的 `knowledge/`。
- 知识库 SubApp 与 Agent 的 `kb_*` 工具共用同一知识存储，读写经能力授权隔离。
- 排查知识检索问题时应先看 `KnowledgeStore` 与 `kb` 扩展，而不是 SubApp 安装状态。
