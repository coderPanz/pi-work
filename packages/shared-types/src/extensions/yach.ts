/** 宿主可选扩展能力：知音楼连接与周报草稿保存（保留兼容名称，不属于 SubApp 平台核心类型）。 */

export const YACH_WEEKLY_DRAFT_SAVE = "yach.weeklyDraft.save" as const
export type YachWeeklyDraftSaveCapability = typeof YACH_WEEKLY_DRAFT_SAVE

export const YACH_LIMITS = {
  yachOutputBytes: 2 * 1024 * 1024,
  yachExcerptChars: 20_000,
} as const

export type YachIpcMap = {
  "yach.status": { readonly request: Record<string, never>; readonly response: { readonly enabled: boolean; readonly mode: "user" | "app"; readonly installed: boolean; readonly configured: boolean; readonly executablePath?: string; readonly configuredExecutablePath?: string } }
  "yach.configure": { readonly request: { readonly enabled: boolean; readonly mode: "user" | "app"; readonly executablePath?: string }; readonly response: Record<string, never> }
}
