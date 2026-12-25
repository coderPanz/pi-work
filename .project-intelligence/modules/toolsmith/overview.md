---
id: module-toolsmith
title: 模块：toolsmith
type: module
status: proposed
source:
  - packages/extensions/toolsmith/src/index.ts
  - packages/extensions/README.md
related_modules:
  - toolsmith
related_files:
  - packages/extensions/toolsmith/src/index.ts
created_at: 2026-12-25
updated_at: 2026-12-25
tags:
  - module-overview
---

# 模块：toolsmith

- 包名：`@pi/ext-toolsmith`
- 路径：`packages/extensions/toolsmith`
- 类型：extension
- 状态：占位扩展，尚未实现完整能力。

## 规划职责（待确认）

工具自举：生成、校验、试跑、人工确认安装与热替换。

## 关键约束

- 名称与扩展边界已存在；实现前不要假设已可用。
- 接入注册表前需确认真实行为，不把构建成功当作行为正确。
