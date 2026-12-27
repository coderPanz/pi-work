---
id: project-overview
title: 项目概述
type: project
status: verified
source:
  - package.json
  - AGENTS.md
  - AGENT.md
  - README.md
  - pnpm-workspace.yaml
created_at: 2026-12-25
updated_at: 2026-12-27
verified_at: 2026-12-27
tags:
  - overview
---

# 项目概述

- 名称：`pi-work`
- 版本：`0.1.0`
- 定位：本机 Agent 工作台：对话、工具执行、知识沉淀、界面状态全部落在可恢复的本地存储里
- 产品第一要义：**Agent-first**。能力、交互、架构与取舍优先围绕 Agent 设计；UI、SubApp 与连接器是 Agent 能力的承载与补充，不以传统应用为中心反向限制 Agent。
- README 标题：Pi Agent Desktop
- 包管理器：`pnpm@10.30.3`
- 工作区模块数：11
- 已发现 Agent 约定文件：`AGENTS.md`、`AGENT.md`

## 可用脚本

- `dev`：`pnpm --filter @pi/desktop dev`
- `start`：`pnpm --filter @pi/desktop start`
- `build`：`pnpm --filter @pi/desktop build`
- `package`：`pnpm --filter @pi/desktop package`
- `package:dir`：`pnpm --filter @pi/desktop package:dir`
- `gate`：`pnpm --filter @pi/desktop gate`
- `cli`：`tsx --env-file-if-exists=.env apps/cli/src/main.ts`
- `typecheck`：`tsc --noEmit -p tsconfig.json && tsc --noEmit -p apps/desktop/tsconfig.json`
- `lint`：`eslint .`
- `smoke`：`node -e "process.stdout.write('/list\n/new\n/list\n/quit\n')" | tsx --env-file-if-exists=.env apps/cli/src/main.ts --memory`
- `check:knowledge-organizer`：`tsx apps/desktop/checks/knowledge-organizer.ts && tsx apps/desktop/checks/knowledge-agent.ts`
- `check:chat-images`：`tsx apps/desktop/checks/run-chat-images-e2e.ts`
- `check:conversation-timeline`：`tsx apps/desktop/checks/run-conversation-timeline-e2e.ts`
- `check:subapp-ai-models`：`pnpm --filter @pi/desktop build && tsx apps/desktop/checks/subapp-ai-models.ts && tsx apps/desktop/checks/run-subapp-ai-models-runtime-e2e.ts`
- `check:subapp-browser`：`pnpm --filter @pi/desktop build && tsx apps/desktop/checks/run-subapp-browser-e2e.ts`
- `check:sidebar-overlays`：`pnpm --filter @pi/desktop build && tsx apps/desktop/checks/run-sidebar-overlays-e2e.ts`
- `check:subapp-ui-controls`：`tsx apps/desktop/checks/run-subapp-ui-controls-e2e.ts`
- `p0:subapps:sandbox`：`pnpm --filter @pi/desktop exec electron checks/subapp-p0-sandbox.mjs`
- `p0:subapps:public-sdk`：`pnpm --filter @pi/desktop exec electron checks/subapp-p0-public-sdk.mjs`
- `p0:subapps:capability-broker`：`tsx apps/desktop/checks/subapp-p0-capability-broker.ts`
- `p0:subapps:ai-session`：`tsx apps/desktop/checks/subapp-p0-ai-session.ts`
- `p0:subapps:extension-proxy`：`tsx apps/desktop/checks/subapp-p0-extension-proxy.ts`
- `p0:subapps:service-runtime`：`pnpm --filter @pi/desktop exec electron checks/subapp-p0-service-runtime.mjs`
- `p0:subapps:storage-broker`：`tsx apps/desktop/checks/subapp-p0-storage-broker.ts`
- `p0:subapps:e2e`：`tsx apps/desktop/checks/run-subapp-p0-e2e.ts`
- `m1:subapps:package-store`：`tsx apps/desktop/checks/subapp-m1-package-store.ts`
- `m1:subapps:installation-store`：`tsx apps/desktop/checks/subapp-m1-installation-store.ts`
- `m1:subapps:runtime-manager`：`tsx apps/desktop/checks/subapp-m1-runtime-manager.ts`
- `m1:subapps:runtime-e2e`：`pnpm --filter @pi/desktop build && tsx apps/desktop/checks/run-subapp-m1-runtime-e2e.ts`
- `m1:subapps:embed-e2e`：`pnpm --filter @pi/desktop build && tsx apps/desktop/checks/run-subapp-m1-embed-e2e.ts`

> 本文件由 `pii init` 基于仓库扫描生成；架构判断与业务规则见对应知识文档。
