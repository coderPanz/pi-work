import type { SubappCapabilityName, SubappPackageManifest } from "@pi/shared-types"
import { YACH_WEEKLY_DRAFT_SAVE } from "@pi/shared-types"

import { createYachHostOperations, createYachExtension, YachConnector, type YachStatus } from "./yach/index.ts"

export { YachConnector, createYachExtension, type YachStatus }
export { createYachHostOperations }

/** 宿主可选扩展能力集合；不在 SubApp 平台核心中硬编码具体业务。 */
export const HOST_EXTENSION_CAPABILITIES: readonly SubappCapabilityName[] = [YACH_WEEKLY_DRAFT_SAVE]

/** 只允许本地 UI 主 frame 调用的宿主扩展 SDK operation。 */
export const HOST_UI_MAIN_FRAME_ONLY_OPERATIONS: ReadonlySet<string> = new Set([YACH_WEEKLY_DRAFT_SAVE])

/** 宿主扩展能力的 manifest 声明约束；返回错误文案，由平台统一抛错。 */
export function validateHostManifestCapabilities(manifest: SubappPackageManifest): string | undefined {
  const yachDraft = manifest.capabilities.find(capability => capability.name === YACH_WEEKLY_DRAFT_SAVE)
  if (yachDraft !== undefined && (manifest.formatVersion < 4 || manifest.externalUi !== undefined || (yachDraft.scopes?.length ?? 0) !== 0))
    return `${YACH_WEEKLY_DRAFT_SAVE} 仅适用于 v4 起的本地 Subapp UI，不能声明 scope。`
  return undefined
}
