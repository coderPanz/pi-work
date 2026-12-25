---
id: module-cli
title: 模块：cli
type: module
status: verified
source:
  - apps/cli/README.md
  - apps/cli/src/main.ts
  - apps/cli/src/args.ts
  - apps/cli/src/commands.ts
related_modules:
  - cli
related_files:
  - apps/cli/src/main.ts
  - apps/cli/src/args.ts
  - apps/cli/src/commands.ts
  - apps/cli/src/approvals.ts
  - apps/cli/src/render.ts
created_at: 2026-12-25
updated_at: 2026-12-25
verified_at: 2026-12-25
tags:
  - module-overview
---

# 模块：cli

- 包名：`@pi/cli`
- 路径：`apps/cli`
- 类型：app
- 职责：不启动 Electron 的终端入口，与桌面主进程共用 `@pi/core`，用于开发、验收与排障。

## 文件地图

- `src/main.ts`：装配与主循环；收尾顺序 `hub.closeAll()` → `manager.closeWatches()` → `host.close()`。
- `src/args.ts`：参数解析与帮助；非法参数退出码 2。
- `src/commands.ts`：REPL 命令解析；拼错不当作消息发给模型。
- `src/approvals.ts`：单消费者 stdin 队列，用户输入与审批共用。
- `src/render.ts`：把 `ViewFrame` 渲染为终端文本，只补后缀不整段重画。

## 关键约束

- 禁止 import `electron`。
- 不重复实现业务逻辑，会话/存储/审批来自 `@pi/core` 与扩展。
- `pnpm smoke` 必须不联网、不需要凭证。
