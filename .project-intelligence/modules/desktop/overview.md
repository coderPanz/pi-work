---
id: module-desktop
title: 模块：desktop
type: module
status: verified
source:
  - apps/desktop/package.json
  - apps/desktop/DESIGN_SYSTEM.md
  - AGENT.md
related_modules:
  - desktop
related_files:
  - apps/desktop/src/main/index.ts
  - apps/desktop/src/main/runtime.ts
  - apps/desktop/src/renderer/src/App.tsx
created_at: 2026-12-25
updated_at: 2026-12-25
verified_at: 2026-12-25
tags:
  - module-overview
---

# 模块：desktop

- 包名：`@pi/desktop`
- 路径：`apps/desktop`
- 类型：app
- 职责：Electron 桌面端：主进程持有 HarnessHost，渲染进程通过 preload + IPC 展示已提交状态；同时承载 SubApp 平台。

## 关键入口

- `src/main/index.ts`：Electron 启动、窗口、运行时与 SubApp 平台装配。
- `src/main/runtime.ts`：DesktopRuntime，装配存储、Harness、扩展、IPC、推送。
- `src/main/ipc.ts`、`src/preload/index.ts`：主窗口 IPC 契约与桥接。
- `src/renderer/src/App.tsx`：工作区导航、会话、SubApp 宿主界面。
- `src/main/subapps/platform.ts`：SubApp 安装、授权、运行与生命周期。
- `DESIGN_SYSTEM.md`：视觉规范与组件约束。

## 关键约束

- 渲染进程不得 import `electron`、`node:*`、`pi-durable`、`@pi/core`、`@pi/shared-docs`。
- 渲染进程不持有 Harness、不读库、不算业务真相；IPC 调用集中在 `ipc.ts` 与 hooks。
- 知识库与 Dashboard 等业务 UI 走独立 SubApp，不硬编码进宿主 Renderer。
- 视觉遵循 `DESIGN_SYSTEM.md`：白色、黑白灰、复用 `components/ui` 与全局 CSS 变量。
