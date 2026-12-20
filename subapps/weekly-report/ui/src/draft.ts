import type { EditorDocument } from "@workpi/capability-editor/v1"
import type { SubappWeeklyDraftAttachment, SubappWeeklyDraftSections } from "../../../../packages/shared-types/src/subapps.ts"

export type SectionId = keyof SubappWeeklyDraftSections
const titles: Record<SectionId, string> = {
  completed: "本周完成",
  plan: "下周计划",
  userThinking: "用户心声",
  experience: "心得（好的经验分享给别人）",
  reflection: "反思（觉察到自己的问题）",
  notes: "备注",
}
export const sections = (Object.keys(titles) as SectionId[]).map(id => ({ id, title: titles[id] }))

type Documents<Id extends string> = Partial<Record<Id, EditorDocument>>
type LocalDraft = { documents: Documents<SectionId>; attachments: readonly SubappWeeklyDraftAttachment[]; savedAt?: number }
type LegacyDraft = { documents: Documents<"work" | "results" | "next" | "risks"> }

export function reportPeriod(now = new Date()) {
  const start = new Date(now.getFullYear(), now.getMonth(), now.getDate() - (now.getDay() + 6) % 7)
  const end = new Date(start.getFullYear(), start.getMonth(), start.getDate() + 6)
  const thursday = new Date(Date.UTC(start.getFullYear(), start.getMonth(), start.getDate() + 3))
  const year = thursday.getUTCFullYear()
  const week = Math.floor((thursday.getTime() - Date.UTC(year, 0, 1)) / (7 * 86_400_000)) + 1
  const key = [start.getFullYear(), String(start.getMonth() + 1).padStart(2, "0"), String(start.getDate()).padStart(2, "0")].join("-")
  const format = (date: Date) => `${date.getMonth() + 1}月${date.getDate()}日`
  return { key, range: `${start.getFullYear()}年${format(start)} – ${end.getFullYear() === start.getFullYear() ? "" : `${end.getFullYear()}年`}${format(end)}`, week: `第 ${week} 周` }
}

const storageKey = (week: string): string => `weekly-report/v2/${week}`

function readDraft<T extends { documents: object }>(key: string): T | undefined {
  const contents = localStorage.getItem(key)
  if (contents === null) return undefined
  const draft = JSON.parse(contents) as T
  if (!draft?.documents || typeof draft.documents !== "object" || Array.isArray(draft.documents)) throw new Error("草稿格式错误。")
  return draft
}

export function restoreDraft(week: string): LocalDraft {
  const draft = readDraft<LocalDraft>(storageKey(week))
  if (draft) return draft

  const previous = readDraft<LegacyDraft>(`weekly-report/v1/${week}`)
  if (!previous) return { documents: {}, attachments: [] }
  const { work, results, next, risks } = previous.documents
  const workBlocks = meaningfulBlocks(work)
  const resultBlocks = meaningfulBlocks(results)
  if (workBlocks.length && resultBlocks.length) {
    workBlocks.push({ type: "heading", attrs: { level: 3 }, content: [{ type: "text", text: "工作成果" }] })
  }
  const combined = [...workBlocks, ...resultBlocks]
  return {
    documents: { completed: combined.length ? { type: "doc", content: combined } : undefined, plan: next, notes: risks },
    attachments: [],
  }
}

function meaningfulBlocks(document: EditorDocument | undefined): EditorDocument[] {
  const blocks = document?.content ?? []
  return blocks.some(block => block.type !== "paragraph" || (block.content?.length ?? 0) > 0) ? [...blocks] : []
}

export function keepDraft(week: string, draft: LocalDraft): void {
  localStorage.setItem(storageKey(week), JSON.stringify(draft))
}
