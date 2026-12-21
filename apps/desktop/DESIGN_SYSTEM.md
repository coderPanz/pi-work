# WorkPi 2.0 · AI-Native Desktop Workspace

WorkPi 的工作区包含 Agent 对话与执行、子应用。知识库是独立 SubApp：经应用工坊安装后出现在侧栏，与其他应用共用安装、打开、更新和卸载生命周期；卸载应用不会删除知识文档，也不会关闭 Agent 的知识检索。知识库 UI 不再属于宿主 Renderer 页面。

## 现有结构与迁移边界

| 层 | 入口 | 职责 |
| --- | --- | --- |
| 全局框架 | `src/renderer/src/App.tsx` | 工作区导航、侧栏偏好、业务 hooks |
| 设计变量 | `src/renderer/src/styles/globals.css` | 唯一的色彩、材质、字体、圆角与动效变量 |
| 共用组件 | `src/renderer/src/components/ui` | Button、Input、Select、Dialog、Feedback |
| 会话工作区 | ConversationTree、MessageList、Composer | 会话操作、内容与任务执行、输入与附件 |
| 知识库应用 | 工作区 `subapps/knowledge-base/` | 独立 UI，通过获授权的知识库 SDK 读写资料 |
| 应用管理 | SubappWorkshop、SubappSidebarMenu | 安装应用、后台任务和能力管理 |
| 嵌入聊天 | `src/renderer/src/shared-chat` | 子应用复用宿主聊天组件 |

布局与排版可以在工作区 CSS 中定义。页面不得重新声明 `--pi-*` 调色板或各自实现 Primary、Secondary、Dialog 等控件体系。

## 视觉规范

| 角色 | 变量 | 值 |
| --- | --- | --- |
| 主内容背景 | `--pi-canvas` / `--pi-surface` | `#FFFFFF` |
| 导航、辅助区域 | `--pi-sidebar` / `--pi-subtle` | `#F7F7F8` |
| 区域边界 | `--pi-divider` | `#EEEEF0` |
| 输入边界 | `--pi-control-border` | `#DEDEE3` |
| 主要文字与操作 | `--pi-text` / `--pi-accent` | `#19191B` |
| 正文辅助信息 | `--pi-secondary` | `#64646C` |
| 元信息 | `--pi-tertiary` | `#77777D` |

成功、警告和错误使用语义变量，仅用于状态信息。状态必须同时提供文字或图标，避免依靠颜色传递含义。

- 字体：系统无衬线字体；代码使用 SF Mono / Consolas。导航 13px，辅助信息 11–12px，正文 14–15px，正文行高 1.8–1.85。
- 间距：4px 基础单位。常用布局间距 8 / 12 / 16 / 24 / 32px。
- 圆角：控件 8px、面板 12px、模态 16px、聊天输入工作区 24px（`--pi-radius-composer`）。品牌标记保留自己的形状。
- 阴影：菜单与模态分别使用 `--pi-shadow-popover`、`--pi-shadow-dialog`；输入工作区只使用轻微悬浮边界，普通页面和卡片不加投影。
- 图标：Lucide，通常 16px，线宽 1.75。WorkPi 品牌 SVG 是品牌资产，不承担通用控件图标职责。
- 动效：140–180ms 的淡入、状态反馈和浮层微缩放；遵守 `prefers-reduced-motion`。AI 流式输出保留原有 400ms 的逐词收束效果，不改写流式节拍和落定逻辑。

## 共用组件

```tsx
import { Button, Dialog, Feedback, Input, Select } from "./components/ui/index.ts"

<Button variant="primary" loading={saving} onClick={save}>保存</Button>
<Button variant="secondary" onClick={cancel}>取消</Button>
<Button variant="ghost" size="icon" aria-label="关闭" onClick={close}>…</Button>
<Input label="名称" value={name} onChange={changeName} hint="最多 24 个字" />
<Feedback tone="success">配置已保存</Feedback>
```

`Button` 支持 primary / secondary / ghost / danger，sm / md / icon 与 loading。`Input` 支持标签、说明、错误与尾部操作。`Select` 复用已有应用级选择器，支持搜索和键盘操作。不要使用原生 `select` 替代。

`Dialog` 挂载到 body，统一标题、说明、内容、底部操作与尺寸，复用 `useDialogFocus` 保持焦点并在关闭后恢复；`busy` 阻止处理中关闭。关闭、保存、取消、清除操作须有准确的名称和禁用状态。

编辑器标题、消息 textarea、文档树和菜单条目可以使用语义 HTML 与专用布局样式；这些是内容交互，不是新建另一套表单控件。菜单复用 `ActionMenu` 的键盘导航与定位。禁止无行为的按钮或选择器。

## 工作区约束

全局侧栏保持展开 264px、收起 64px。**主进程 `subapps/platform.ts` 中原生 WebContentsView 的定位依赖这两个尺寸**；改变时必须同步调整和验收。侧栏尺寸不做渐变动画，以免与原生视图错位。macOS 交通灯与窗口拖动区应保持可用。

侧栏一级导航只保留新建会话、子应用、最近会话；子应用树只显示已安装实例，知识库不做宿主硬编码，也可从应用工坊安装或卸载。导航行高、字号、悬停和选中态与最近会话保持一致。聊天区不再展示顶部会话工具栏；模型与浏览器入口位于输入区，重命名、置顶和删除沿用最近会话的行内菜单。任务建议填入当前会话草稿，由用户发送。消息草稿、排队、附件数量/大小限制与失败重试沿用现有逻辑。图片拖拽使用同一套附件验证；界面不声称支持尚未接入的文件类型。

空会话在第一条消息落盘前不能重命名，菜单提前展示禁用原因。输入控件按实际可用的工作区宽度适配，包含浏览器分栏场景。

用户消息、回答、思考、工具执行和改动摘要具有不同的内容层级。执行过程可折叠；新执行和失败有明确反馈；保留调用参数、输出、打开文件、复制路径与 Diff 操作。历史条目与实时内容不得重复。

知识库 UI 与宿主隔离运行，保留知识导航 / 文档工作区；所有读写经 `knowledge.query`、`knowledge.write`、`knowledge.organize` 权限校验，并复用共享富文本编辑器能力。实例卸载不触碰知识资料、来源快照、Wiki 与图片；Agent 检索仍使用同一知识存储。

模型设置保留环境变量优先规则、密钥不回显、默认配置仅用于新会话的约束。API Key 显示/隐藏只影响本次输入；不读取已保存密钥。保存、失败与清除使用统一反馈。

## P0 → P3 实施与验收

1. P0：先建立全局变量与共用组件，再迁移全局侧栏与工作区布局。
2. P1：升级欢迎区、草稿建议、输入区、消息、思考、工具与 Diff。
3. P2：知识库已迁为独立 SubApp；继续统一模型设置和文档弹窗，子应用管理使用同一套操作组件与表面规范。
4. P3：执行类型、lint、构建和现有行为回归，在真实 Electron 窗口中检查 1100×760 / 720×480、侧栏收放、保存与焦点、原生视图覆盖。

验证入口：

```sh
pnpm typecheck
pnpm lint
pnpm build
pnpm check:workpi-ui
pnpm check:conversation-timeline
pnpm check:chat-images
pnpm check:sidebar-overlays
pnpm check:subapp-ui-controls
```

`check:workpi-ui` 在临时数据目录中启动构建后的真实桌面应用，验证导航、草稿恢复、文档保存、设置显隐与焦点、窄窗口和侧栏尺寸；截图输出到 `.data-test/workpi-ui/`。其他检查覆盖工具从实时到历史的接替、图片与草稿、原生子应用视图旁的菜单，以及应用级选择器。

模型请求使用本地 SSE 模拟服务，验证真实渲染器、preload、IPC、对话持久化与反馈；不依赖远程模型服务。安装失败反馈使用不存在的候选，确认操作保持禁用。
