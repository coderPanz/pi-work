---
id: standard-git
title: Git 与提交规范
type: standard
status: verified
source:
  - AGENT.md
  - README.md
  - packages/extensions/coding/src/context.ts
related_modules:
  - coding
  - core
created_at: 2026-12-25
updated_at: 2026-12-25
verified_at: 2026-12-25
tags:
  - standard
  - git
---

# Git 与提交规范

## 提交信息

- 使用中文。
- 第一行是标题，不超过 50 字，直接说明「做了什么」，结尾不加句号。
- 需要解释原因时，空一行再写正文，讲「为什么」而不是重复标题。
- 不写 emoji、不写「update」「fix bug」这类空话。
- 一次提交只做一件事；与本次无关的改动不要顺手带上。
- 若项目采用 Conventional Commits（`type(scope): …`），按该格式提交。

## 自动化边界

- 不自动执行 `git commit`、`git push`、合并、打 tag、建 PR。
- 只有用户明确命令时才执行对应操作；只说了「提交」就不要顺带 push。
- 用户未要求时不要提前 `git add`，保持工作区可审阅。
- `git_commit` 工具必须显式传 `paths`，只提交点名文件，不 push、不 amend。
