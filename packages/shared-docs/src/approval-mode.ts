/**
 * `app.approval-mode`：会话级审批模式。
 *
 * - `auto`（缺省）：自动批准，写文件与命令直接执行，灾难性命令拒绝；
 * - `ask`：需要审批的操作每次先问（只读工具与只读命令直接放行）。
 *
 * conversation 作用域 + latest：跟着会话走，分叉携带当前值；旧会话没有这份文档时按 `auto` 处理。
 */
import { defineDoc } from "@earendil-works/pi-durable"

import type { ApprovalMode } from "@pi/shared-types"

export type AppApprovalMode = {
  mode: ApprovalMode
}

export const AppApprovalModeDoc = defineDoc({
  kind: "app.approval-mode",
  version: 1,
  scope: "conversation",
  history: "latest",
  fork: "current",
  initial: (): AppApprovalMode => ({ mode: "auto" }),
  checkpointWhen: (_value, _ops, info) => info.deltasSinceBase >= 32,
})
