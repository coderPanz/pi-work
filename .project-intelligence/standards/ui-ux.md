---
id: standard-ui-ux
title: UI/UX 设计规范
type: standard
status: verified
source:
  - apps/desktop/DESIGN_SYSTEM.md
  - apps/desktop/DESIGN_SYSTEM.md
related_modules:
  - desktop
created_at: 2026-12-25
updated_at: 2026-12-25
verified_at: 2026-12-25
tags:
  - standard
  - ui
---

# UI/UX 设计规范

权威来源：`apps/desktop/DESIGN_SYSTEM.md`。

## 设计基线

- 白色主背景、黑白灰主色调，简约克制，避免大面积渐变、发光与装饰性图形。
- 复用全局 CSS 变量与 `components/ui` 共用组件，不新建第二套控件体系。
- 字体：系统无衬线；代码使用 SF Mono / Consolas。
- 间距以 4px 为基础单位；圆角：控件 8px、面板 12px、模态 16px。
- 图标使用 Lucide，通常 16px、线宽 1.75。
- 状态必须同时提供文字或图标，不只依靠颜色。

> 具体变量、布局约束与验收项以 `apps/desktop/DESIGN_SYSTEM.md` 为准。
