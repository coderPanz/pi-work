---
id: exp-workspace-vs-data-root
title: 经验：区分数据根与工作区目录
type: experience
status: verified
source:
  - packages/core/src/paths.ts
  - AGENT.md
related_modules:
  - core
  - desktop
  - cli
related_files:
  - packages/core/src/paths.ts
created_at: 2026-12-25
updated_at: 2026-12-25
verified_at: 2026-12-25
tags:
  - experience
  - pitfall
  - paths
---

# 经验：区分数据根与工作区目录

## 问题描述

新增文件读写或项目工具时，容易把数据根（SQLite、日志、knowledge）与 Agent 工作区（工具读写与 bash 起点）混用，导致读写越界或找不到项目文件。

## 原因

`workspacePaths(root)` 中 `root` 是数据根，`workspace` 默认是 `<root>/workspace`；工具与沙箱以 `workspace` 为边界。

## 解决方案

- 数据类路径使用 `paths.root`（如 `session.sqlite`、`knowledge/`、`logs/`、`tools/`）。
- 文件工具、bash cwd、项目上下文扫描使用 `paths.workspace`。
- Project Intelligence 的目标项目根目录可独立指定（CLI 用 `PI_PROJECT_ROOT` 或当前目录，桌面用绑定项目目录）。

## 注意事项

不要把数据根下的数据库或日志暴露给工作区文件工具；也不要把工作区路径当作数据根写入本地状态。
