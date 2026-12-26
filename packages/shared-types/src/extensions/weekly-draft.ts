/** 宿主可选扩展能力：研发周报 / 知音楼周报草稿（保留兼容导出，不属于平台核心类型）。 */

export interface SubappWeeklyDraftSections {
  completed: string
  plan: string
  userThinking: string
  experience: string
  reflection: string
  notes: string
}

export interface SubappWeeklyDraftAttachment {
  name: string
  url: string
}

export type SubappWeeklyDraft = {
  /** 客户端草稿周一的本地日期，防止跨周时误写当前周。 */
  weekStart: string
} & ({
  sections: SubappWeeklyDraftSections
  attachments: readonly SubappWeeklyDraftAttachment[]
} | {
  work: string
  results: string
  next: string
  risks: string
})

export type SubappWeeklyDraftResult = { ok: true } | { ok: false; message: string }

export const WEEKLY_DRAFT_LIMITS = {
  weeklyDraftBytes: 48 * 1024,
  weeklyMaxAttachments: 10,
  weeklyAttachmentNameChars: 255,
  weeklyAttachmentUrlChars: 2_048,
} as const
