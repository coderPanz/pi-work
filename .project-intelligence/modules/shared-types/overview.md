---
id: module-shared-types
title: 模块：shared-types
type: module
status: verified
source:
  - packages/shared-types/src/index.ts
  - packages/shared-types/package.json
  - AGENT.md
related_modules:
  - shared-types
related_files:
  - packages/shared-types/src/ipc.ts
  - packages/shared-types/src/frame.ts
  - packages/shared-types/src/knowledge.ts
  - packages/shared-types/src/subapps.ts
created_at: 2026-12-25
updated_at: 2026-12-25
verified_at: 2026-12-25
tags:
  - module-overview
---

# 模块：shared-types

- 包名：`@pi/shared-types`
- 路径：`packages/shared-types`
- 类型：package
- 职责：IPC、帧协议、领域模型、知识库与 SubApp 平台稳定公开契约。

## 关键文件

- `ipc.ts`：`IpcMap`，渲染进程调用主进程的方法契约。
- `frame.ts` / `push.ts`：帧与推送契约。
- `domain.ts` / `errors.ts` / `host-status.ts`：领域模型与错误码。
- `knowledge.ts`：知识库类型、限制与图片引用规则。
- `subapps.ts`：SubApp capability、manifest、grant、SDK operation 契约。
- `limits.ts`：资源上限常量。

## 关键约束

- 契约写在代码里；文档只解释为什么，不重复类型定义。
- 渲染进程只依赖本包，不依赖 core/electron。
- 名称（operation、capability、kind）一旦写入库或契约不随意改名。
