# SubApp 共享聊天组件

宿主在 `/__pi_host/chat/v1/` 下提供入口 `chat.js`、样式 `chat.css` 以及入口静态引用的拆分 chunk（仅允许该目录内普通 `.js` / `.css` 文件名）。这些地址由宿主协议处理，不能由应用包覆盖；组件运行在 SubApp 的沙箱内，不获得主会话或额外 IPC 权限。应用更新宿主后重新加载页面即可使用新版本的组件，不必把聊天组件复制到应用包中。

`pi-shared-chat` 使用与主窗口相同的 `MessageList`、`Composer`、Markdown 和工具时间线。它通过 `state` 属性接收应用提供的消息、模型、模式及 `onSend` 等回调；应用业务与持久化仍由自身 Service 负责。组件使用 Shadow DOM 隔离样式，并按 `conversationKey` 保存页面生命周期内的输入草稿。

Service 调用可以在声明了 `ai.run` 能力时通过 `onProgress` 接收当前调用的实时快照，使用 `signal` 取消，最长超时为五分钟。调用仍受声明的能力、授权、AI 并发和时长配额约束；运行时只推送当前调用的展示信息，不推送提示词、先前会话、隐藏思考或模型签名。普通 Service 调用保持原有三十秒限制，旧 SDK 调用仍可用。

`ai-rnd-workbench` 按项目、需求及工作模式创建独立 AI 会话。原记录继续展示，但不会把可能混合了多个项目的旧 AI 上下文自动迁移到新会话。工作台的运行记录在停止或异常中断后，下次读取面板时标为暂停；已经发生的工作区变更仍需核对。

目前共享聊天会话模式已接入文本、模型选择、思考强度与权限档位（`ask / auto / full`）配置；权限档位默认 `auto`（自动审批级别），可在共享聊天输入区切换。图片附件与历史工具过程的持久化尚未接入。流式信息只展示模型和工具实际返回的内容。共享组件资源属于宿主，工作台源码发生变更后仍需要构建并升级一次子应用，之后宿主对共享聊天样式的更新无需再次修改应用包。

## 消息流插槽（slots）

v2 会话态（`SharedChatSessionState`）支持可选的 `slots`，用于把 SubApp 自己渲染的交互式组件（编辑器、预览面板、状态条等）挂到共享聊天组件内。宿主只负责挂载和卸载节点，不 clone、不重排子树、不解析内容，也不会修改节点属性。

```ts
type SharedChatSlotPlacement =
  | { position: "after-entry"; entryId: number } // 挂在某条 ViewEntry 之后
  | { position: "before-composer" }               // 输入框上方
  | { position: "after-composer" }                // 输入框下方

type SharedChatSlot = {
  id: string                 // 稳定标识；同 id 换新 element 时只替换该插槽
  placement: SharedChatSlotPlacement
  element: HTMLElement       // SubApp 创建并维护的节点
  label?: string             // 可选无障碍分组名
}
```

语义与行为：

- 不传 `slots` 时行为与旧版完全一致；`LegacySharedChatState` 仅支持 `before-composer` / `after-composer`。
- `after-entry` 位于消息列表滚动容器内部，随消息滚动；目标 entry 还没出现或不存在时暂存在列表末尾，等 entry 出现后自动归位。
- `before-composer` / `after-composer` 是 `pi-embedded-chat` 的固定 flex 子项，不受压缩；空会话也会渲染 `before-composer`。
- 从 `state.slots` 移除某个 `id` 时，宿主立即把对应节点从 DOM 上移除以完成卸载；SubApp 仍负责自己的事件监听和内容销毁。
- 同一位置有多个 slot 时按 `slots` 数组顺序渲染；组件根节点带 `.pi-agent-slot` class，SubApp 可通过样式自行控制内容高度与滚动。

最小示例：

```ts
const editorHost = document.createElement("div")
editorHost.className = "weekly-editor-slot"

chatElement.state = {
  sessionId,
  slots: [
    {
      id: "weekly-editor",
      placement: { position: "before-composer" },
      element: editorHost,
      label: "周报编辑器",
    },
  ],
}
```

如果 SubApp 自身在 Shadow DOM / iframe 内创建节点，需要确保元素可跨边界传入 `pi-shared-chat` 的 `state`；节点所有权始终属于 SubApp，宿主只执行挂载/卸载。
