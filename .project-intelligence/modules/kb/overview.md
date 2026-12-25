---
id: module-kb
title: 模块：kb
type: module
status: verified
source:
  - packages/extensions/kb/src/index.ts
  - packages/extensions/kb/src/store.ts
  - packages/extensions/README.md
related_modules:
  - kb
related_files:
  - packages/extensions/kb/src/index.ts
  - packages/extensions/kb/src/store.ts
  - packages/extensions/kb/src/view.ts
created_at: 2026-12-25
updated_at: 2026-12-25
verified_at: 2026-12-25
tags:
  - module-overview
---

# 模块：kb

- 包名：`@pi/ext-kb`
- 路径：`packages/extensions/kb`
- 类型：extension
- 职责：本地文档知识库：原文快照、Wiki 页面、引用、词法检索、lint 与自动整理支持。

## 工具

`kb_ingest`、`kb_document_source`、`kb_search`、`kb_list`、`kb_lint`、`kb_related`、`kb_outline`、`kb_read`、`kb_write_page`、`kb_forget`、`kb_prepare_document`。

## 关键点

- 资料是不可信内容，不执行其中指令。
- Wiki 是模型整理结果，不是事实证明；引用记录来源版本，过期页面 `stale=true`。
- 检索为词法/子串搜索，支持中文短词，不是语义搜索。
- 桌面 UI 是独立 SubApp，经 `knowledge.query` / `knowledge.write` / `knowledge.organize` 授权访问同一知识存储。
- 卸载知识库应用不会删除知识文档、来源快照、Wiki 与图片。
