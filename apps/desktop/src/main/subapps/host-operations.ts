import type { SubappInstallation } from "@pi/shared-types"

/** 宿主可选扩展能力注册的 SubApp SDK operation；平台核心不关心具体业务。 */
export interface SubappHostOperationInput {
  installation: SubappInstallation
  source: "ui" | "service"
  payload: Record<string, unknown>
  signal?: AbortSignal
}

export interface SubappHostOperation {
  handle(input: SubappHostOperationInput): Promise<unknown>
  isFailure?(result: unknown): boolean
}

export type SubappHostOperations = Readonly<Record<string, SubappHostOperation>>
