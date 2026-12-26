import type { SubappSdkOperation } from "@pi/shared-types"

export type PreloadExtensionInvoke = <T>(operation: SubappSdkOperation, payload: Record<string, unknown>) => Promise<T>

export interface PreloadExtension {
  features: readonly string[]
  api: Record<string, unknown>
}
