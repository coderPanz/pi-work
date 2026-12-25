---
id: module-desktop-architecture
title: desktop 模块架构
type: module
status: verified
source:
  - apps/desktop/src/main/index.ts
  - apps/desktop/src/main/runtime.ts
  - apps/desktop/src/main/subapps/platform.ts
  - apps/desktop/DESIGN_SYSTEM.md
related_modules:
  - desktop
related_files:
  - apps/desktop/src/main/runtime.ts
  - apps/desktop/src/main/subapps/platform.ts
  - apps/desktop/src/main/subapps/sdk-dispatcher.ts
  - apps/desktop/src/renderer/src/App.tsx
created_at: 2026-12-25
updated_at: 2026-12-25
verified_at: 2026-12-25
tags:
  - module-architecture
---

# desktop 模块架构

## 主进程

- `DesktopRuntime` 持有 `HarnessHost`、`FrameHub`、`ApprovalBroker`、`IpcRouter`、动态 Extension Registry。
- 默认扩展装配：`@pi/ext-coding`、`@pi/ext-web`、可选 `@pi/ext-kb`、`@pi/ext-intelligence`、Yach 连接器。
- 主进程通过 `PushMap` 向渲染进程推送已提交帧与状态。

## 渲染进程

- `App.tsx` 负责侧栏、会话工作区、SubApp 入口与懒加载弹窗。
- 组件拆分遵循“一文件一组件、列表项独立组件、组件不直接调 IPC”。
- 状态以 `useConversation` 的副本为唯一主人，派生状态不复制。

## SubApp 平台

- `subapps/platform.ts` 管理安装、授权、运行时与升级。
- `subapps/sdk-dispatcher.ts` 按 installation grant 重新授权每个 SDK 请求。
- `subapp-preload/` 暴露窄公共 SDK `window.piSubapp`，不透传原始 IPC。
- 本地应用源码位于工作区 `subapps/<packageId>/`，通过构建、检查、用户确认后安装。
