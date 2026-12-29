/** `app.security-policy`：session 级安全中心规则与工具开关。 */
import { defineDoc } from "@earendil-works/pi-durable"

import type { SecurityRule } from "@pi/shared-types"

export type AppSecurityPolicy = {
  rules: SecurityRule[]
  disabledTools: string[]
}

export const AppSecurityPolicyDoc = defineDoc({
  kind: "app.security-policy",
  version: 1,
  scope: "session",
  initial: (): AppSecurityPolicy => ({ rules: [], disabledTools: [] }),
  checkpointWhen: (_value, _ops, info) => info.deltasSinceBase >= 32,
})
