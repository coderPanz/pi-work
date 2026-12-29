/**
 * `app.workspace-config`：会话级工作区配置。
 *
 * root 为空字符串表示使用当前会话的独立任务工作区；
 * 非空表示绑定到用户选择的项目文件夹。
 */
import { defineDoc } from "@earendil-works/pi-durable"

import type { WorkspaceGrant, WorkspaceTrust } from "@pi/shared-types"

export type AppWorkspaceConfig = {
  root: string
  trust: WorkspaceTrust
  grants: WorkspaceGrant[]
}

export const AppWorkspaceConfigDoc = defineDoc({
  kind: "app.workspace-config",
  version: 1,
  scope: "conversation",
  history: "latest",
  fork: "current",
  initial: (): AppWorkspaceConfig => ({ root: "", trust: "trusted", grants: [] }),
  checkpointWhen: (_value, _ops, info) => info.deltasSinceBase >= 32,
})
