import type { EditorDocument } from "@workpi/capability-editor/v1"
import type { SubappWeeklyDraft, SubappWeeklyDraftAttachment, SubappWeeklyDraftSections } from "../../../../packages/shared-types/src/subapps.ts"

export type WeeklyReportSections = Pick<Extract<SubappWeeklyDraft, { work: string }>, "work" | "results" | "next" | "risks">
export type SectionId = keyof WeeklyReportSections
const titles: Record<SectionId, string> = {
  work: "本周工作内容",
  results: "工作成果",
  next: "下周计划",
  risks: "风险与阻塞",
}
export const sections = (Object.keys(titles) as SectionId[]).map(id => ({ id, title: titles[id] }))

type Documents<Id extends string> = Partial<Record<Id, EditorDocument>>
type LocalDraft = { documents: Documents<SectionId>; attachments: readonly SubappWeeklyDraftAttachment[]; savedAt?: number }
type PreviousOkrDraft = { documents: Documents<keyof SubappWeeklyDraftSections>; attachments?: readonly SubappWeeklyDraftAttachment[]; savedAt?: number }
type LegacyDraft = { documents: Documents<SectionId> }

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

const storageKey = (week: string): string => `weekly-report/v3/${week}`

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

  const previousOkr = readDraft<PreviousOkrDraft>(`weekly-report/v2/${week}`)
  if (previousOkr) {
    const { completed, plan, userThinking, experience, reflection, notes } = previousOkr.documents
    const work = combineDocuments(
      labeledBlocks("本周完成", completed),
      labeledBlocks("用户心声", userThinking),
      labeledBlocks("心得", experience),
      labeledBlocks("反思", reflection),
    )
    return {
      documents: { work, results: undefined, next: plan, risks: notes },
      attachments: previousOkr.attachments ?? [],
      savedAt: previousOkr.savedAt,
    }
  }

  const previous = readDraft<LegacyDraft>(`weekly-report/v1/${week}`)
  if (!previous) return { documents: {}, attachments: [] }
  return { documents: previous.documents, attachments: [] }
}

function meaningfulBlocks(document: EditorDocument | undefined): EditorDocument[] {
  const blocks = document?.content ?? []
  return blocks.some(block => block.type !== "paragraph" || (block.content?.length ?? 0) > 0) ? [...blocks] : []
}

function labeledBlocks(title: string, document: EditorDocument | undefined): EditorDocument[] {
  const blocks = meaningfulBlocks(document)
  return blocks.length === 0 ? [] : [{ type: "heading", attrs: { level: 3 }, content: [{ type: "text", text: title }] }, ...blocks]
}

function combineDocuments(...parts: readonly EditorDocument[][]): EditorDocument | undefined {
  const content = parts.flat()
  return content.length === 0 ? undefined : { type: "doc", content }
}

export function keepDraft(week: string, draft: LocalDraft): void {
  localStorage.setItem(storageKey(week), JSON.stringify(draft))
}
