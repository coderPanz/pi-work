import type { SubappSdkOperation, SubappWeeklyDraft, SubappWeeklyDraftResult } from "@pi/shared-types"

import type { PreloadExtensionInvoke } from "./types.ts"

/** 兼容已有周报 SubApp 的可选扩展 API；核心 preload 只通过注册表挂载。 */
export function createYachPreloadExtension(invoke: PreloadExtensionInvoke) {
  return {
    features: ["yach.weeklyDraft.save"] as const,
    api: {
      yach: Object.freeze({
        saveWeeklyDraft: async (draft: SubappWeeklyDraft): Promise<SubappWeeklyDraftResult> => {
          if (!navigator.userActivation.isActive) return { ok: false, message: "请使用周报页面的保存草稿按钮。" }
          return await invoke<SubappWeeklyDraftResult>("yach.weeklyDraft.save" as SubappSdkOperation, { draft })
        },
      }),
    },
  }
}
