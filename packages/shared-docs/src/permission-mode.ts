/**
 * `app.permission-mode`：会话级权限模式。
 *
 * - `ask`：需要审批的操作每次先问；
 * - `auto`：工作区内自动，越界/高风险才询问；
 * - `full`：当前会话放开网络与工作区外访问，但保留危险命令与敏感路径保护。
 *
 * conversation 作用域 + latest：跟着会话走，分叉携带当前值。
 */
import { defineDoc } from "@earendil-works/pi-durable"

import type { PermissionMode } from "@pi/shared-types"

export type AppPermissionMode = {
  mode: PermissionMode
}

export const AppPermissionModeDoc = defineDoc({
  kind: "app.permission-mode",
  version: 1,
  scope: "conversation",
  history: "latest",
  fork: "current",
  initial: (): AppPermissionMode => ({ mode: "auto" }),
  checkpointWhen: (_value, _ops, info) => info.deltasSinceBase >= 32,
})
