---
id: standard-component
title: 组件设计规范
type: standard
status: verified
source:
  - apps/desktop/DESIGN_SYSTEM.md
related_modules:
  - desktop
created_at: 2026-12-25
updated_at: 2026-12-25
verified_at: 2026-12-25
tags:
  - standard
  - component
  - ui
---

# 组件设计规范

权威来源：`apps/desktop/DESIGN_SYSTEM.md`。

## 共用组件

统一使用 `apps/desktop/src/renderer/src/components/ui`：

- `Button`：primary / secondary / ghost / danger，sm / md / icon 与 loading。
- `Input`：标签、说明、错误与尾部操作。
- `Select`：复用应用级选择器，支持搜索与键盘操作；不使用原生 `select` 替代。
- `Dialog`：挂载到 body，统一标题、说明、内容、底部操作与尺寸，复用 `useDialogFocus`。
- `Feedback`：成功/错误等统一反馈。

## 约束

- 页面不得重新声明 `--pi-*` 调色板或各自实现 Primary、Secondary、Dialog 等控件体系。
- 菜单复用 `ActionMenu` 的键盘导航与定位。
- 禁止无行为的按钮或选择器；关闭、保存、取消、清除操作须有准确名称与禁用状态。
- 图标使用 Lucide，通常 16px、线宽 1.75。
