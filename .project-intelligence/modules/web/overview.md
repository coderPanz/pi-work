---
id: module-web
title: 模块：web
type: module
status: verified
source:
  - packages/extensions/web/src/index.ts
  - packages/extensions/web/package.json
  - README.md
related_modules:
  - web
related_files:
  - packages/extensions/web/src/index.ts
  - packages/extensions/web/src/provider.js
created_at: 2026-12-25
updated_at: 2026-12-25
verified_at: 2026-12-25
tags:
  - module-overview
---

# 模块：web

- 包名：`@pi/ext-web`
- 路径：`packages/extensions/web`
- 类型：extension
- 职责：桌面主对话的网页搜索扩展，注册 `web_search` 工具并复用 `pi-web-access` 搜索路由与 `~/.pi/web-search.json` 配置。

## 关键约束

- 网页搜索在主进程发起，不受 shell 的 `PI_SANDBOX_NET` 设置控制。
- 默认服务失败不会自动切换其他服务；更换服务会把查询发送给另一服务。
- 当前不包含网页正文抓取、交互式浏览、SubApp 独立 AI 会话或 CLI 接入。
