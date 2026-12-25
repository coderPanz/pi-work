---
id: exp-subapp-capability-grant
title: 经验：SubApp 能力必须声明并经用户授权
type: experience
status: verified
source:
  - apps/desktop/src/main/subapps/sdk-dispatcher.ts
  - docs/子应用构建方案.md
  - packages/shared-types/src/subapps.ts
related_modules:
  - desktop
related_files:
  - apps/desktop/src/main/subapps/sdk-dispatcher.ts
  - packages/shared-types/src/subapps.ts
created_at: 2026-12-25
updated_at: 2026-12-25
verified_at: 2026-12-25
tags:
  - experience
  - pitfall
  - subapp
  - capability
---

# 经验：SubApp 能力必须声明并经用户授权

## 问题描述

SubApp 调用 SDK 返回 capability 未授权或“该 Subapp SDK capability 尚未启用”。

## 原因

- 请求的能力必须在 manifest `capabilities` 中声明，并经安装确认写入 grant。
- 主进程 `SubappSdkBrokerDispatcher` 每次请求都会按当前 installation grant 重新授权，而不是信任 UI 声明。
- 部分操作还有额外限制：例如 `workspace.project` 需要先绑定项目目录；写操作可能只允许本地 UI 发起。

## 解决方案

1. 在 manifest 声明 capability 与原因（必要时带 scope）。
2. 安装/升级时由用户确认授权。
3. UI 通过 `piSubapp.supports` 判断能力，再调用 SDK。
4. 新增 SDK operation 时同步更新 `shared-types`、preload、主进程 dispatcher 与必要的 grant 校验。

## 注意事项

不要在 SubApp 中尝试直接 import Node/Electron 或绕过 SDK；不要假设构建成功等于能力已授权。
