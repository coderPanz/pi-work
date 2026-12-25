---
id: standard-frontend
title: 前端开发规范
type: standard
status: verified
source:
  - AGENT.md
  - apps/desktop/DESIGN_SYSTEM.md
related_modules:
  - desktop
created_at: 2026-12-25
updated_at: 2026-12-25
verified_at: 2026-12-25
tags:
  - standard
  - frontend
---

# 前端开发规范

权威来源：`AGENT.md §12` 与 `apps/desktop/DESIGN_SYSTEM.md`。

## 渲染进程边界

- 渲染进程只做两件事：把主进程推来的副本画出来，把用户意图变成 IPC 调用。
- 不持有 Harness、不读库、不算业务真相；`invoke` 只出现在 `ipc.ts` 和 hook 里。
- 禁止 import `electron`、`node:*`、`pi-durable`、`@pi/core`、`@pi/shared-docs`。

## 组件拆分

- 一个文件一个组件，文件名 = 组件名，不建 `index.tsx` 桶文件。
- 列表项必须是独立组件：`MessageList` 只负责遍历，`MessageRow` / `ToolCard` 各自成文件。
- 取数据与画界面分开；订阅/请求放 hook，展示组件只接 props。
- 能算的不要写在组件里：纯函数放到 `@pi/shared-types` 或 `renderer/lib/`。

## 状态与副作用

- `ViewSnapshot` 只归 `useConversation` 管，其他组件只读。
- 派生状态不复制，不用 `useEffect` 同步两个 state。
- 每个 `subscribe` 必须在同一个 effect 里返回退订函数；定时器、动画帧、AbortController 在清理函数里收掉。
- 异步结果落地前校验轮次号，旧请求结果必须丢弃。

## 呈现

- 内容一律当不可信数据：不 `dangerouslySetInnerHTML`；Markdown 走 `react-markdown` 默认转义。
- 颜色与间距用 Tailwind 类，不写内联 style；重复色值提为 CSS 变量。
- 键盘可达；图标按钮必须有 `aria-label`。
- “生成中 / 已停止”只用已提交状态表达，不在本地伪造消息。
