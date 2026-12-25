---
id: module-intelligence
title: 模块：intelligence
type: module
status: verified
source:
  - packages/extensions/intelligence/src/index.ts
  - packages/extensions/intelligence/package.json
  - packages/extensions/intelligence/README.md
related_modules:
  - intelligence
  - project-intelligence
related_files:
  - packages/extensions/intelligence/src/index.ts
created_at: 2026-12-25
updated_at: 2026-12-25
verified_at: 2026-12-25
tags:
  - module-overview
---

# 模块：intelligence

- 包名：`@pi/ext-intelligence`
- 路径：`packages/extensions/intelligence`
- 类型：extension
- 职责：Project Intelligence 的 Pi 扩展接入层，通过 Core API 暴露工具与精简 PromptSection。

## 工具

`pi_context`、`pi_search`、`pi_module`、`pi_adr`、`pi_experience`、`pi_validate`、`pi_propose`、`pi_proposal`。

## 关键约束

- 只依赖 `@pi/project-intelligence` Core API，不直接实现文件读写逻辑。
- `pi_propose` 只生成提案，不直接修改知识库；应用需用户确认。
- PromptSection 只注入项目名称与使用指引，不加载整个知识库。
