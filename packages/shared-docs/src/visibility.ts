/**
 * `app.conversation-visibility`：会话是否从主聊天列表/时间线隐藏。
 *
 * 仅用于宿主内部辅助会话（例如连接器 Agent 专用会话）。隐藏只影响列表展示，
 * 会话仍可通过 conversationId 正常打开和提交消息。
 */
import { defineDoc } from "@earendil-works/pi-durable"

export type AppConversationVisibility = {
  hidden: boolean
}

export const AppConversationVisibilityDoc = defineDoc({
  kind: "app.conversation-visibility",
  version: 1,
  scope: "conversation",
  history: "latest",
  fork: "current",
  initial: (): AppConversationVisibility => ({ hidden: false }),
  checkpointWhen: (_value, _ops, info) => info.deltasSinceBase >= 32,
})
