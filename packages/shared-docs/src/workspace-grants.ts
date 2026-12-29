/** `app.workspace-grants`：按工作区根目录保存的目录授权（session 作用域）。 */
import { defineDoc } from "@earendil-works/pi-durable"

import type { WorkspaceGrant } from "@pi/shared-types"

export type AppWorkspaceGrants = {
  byRoot: Record<string, WorkspaceGrant[]>
}

export const AppWorkspaceGrantsDoc = defineDoc({
  kind: "app.workspace-grants",
  version: 1,
  scope: "session",
  initial: (): AppWorkspaceGrants => ({ byRoot: {} }),
  checkpointWhen: (_value, _ops, info) => info.deltasSinceBase >= 32,
})
