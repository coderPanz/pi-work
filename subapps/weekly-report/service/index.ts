import type { SubappRecordCondition, SubappRecordMutation, SubappConditionalBatchResult, SubappEventTransactionResult, SubappWeeklyDraftSections } from "../../../packages/shared-types/src/subapps.ts"

declare const piSubapp: {
  supports(feature: string): boolean
  service: { handle<T>(method: string, handler: (input: T) => Promise<unknown>): void }
  events?: {
    transactionRecords(actions: readonly SubappRecordMutation[], topic: { name: string; apiVersion: number }, payload: unknown, conditions?: readonly SubappRecordCondition[], options?: { whenAuthorized?: boolean }): Promise<SubappEventTransactionResult>
  }
  storage: { records: {
    get(collection: string, key: string): Promise<{ value: unknown } | null>
    conditionalBatch(conditions: readonly SubappRecordCondition[], operations: readonly SubappRecordMutation[]): Promise<SubappConditionalBatchResult>
  } }
}

type Draft = { draftId: string; weekStart: string; sections: SubappWeeklyDraftSections }
type Receipt = Omit<Draft, "sections">
const collection = "managed_drafts"
const draftKey = (draftId: string): string => `draft:${draftId}`
const weekKey = (weekStart: string): string => `week:${weekStart}`

function checkWeek(weekStart: string): void {
  const start = new Date(`${weekStart}T00:00:00.000Z`)
  if (!/^\d{4}-\d{2}-\d{2}$/.test(weekStart) || start.getUTCDay() !== 1 || start.toISOString().slice(0, 10) !== weekStart)
    throw new Error("weekStart 须为周一的日期。")
}

async function readDraft({ weekStart }: { weekStart: string }): Promise<{ item?: Draft }> {
  checkWeek(weekStart)
  const current = await piSubapp.storage.records.get(collection, weekKey(weekStart))
  if (current == null) return {}
  const { draftId } = current.value as Receipt
  const draft = await piSubapp.storage.records.get(collection, draftKey(draftId))
  if (draft == null) throw new Error("托管草稿版本不存在。")
  return { item: draft.value as Draft }
}

piSubapp.service.handle("read_managed_draft", readDraft)
piSubapp.service.handle("get_draft", readDraft)
const saveDraft = async ({ draftId, weekStart, sections }: Draft) => {
  checkWeek(weekStart)
  if (!/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(draftId) || !Object.values(sections).some(text => text.trim() !== ""))
    throw new Error("请提供草稿 UUID 和至少一个有内容的段落。")

  const key = draftKey(draftId)
  const receipt = { draftId, weekStart }
  const conditions: SubappRecordCondition[] = [{ collection, key, exists: false }]
  const actions: SubappRecordMutation[] = [
    { type: "put", collection, key, value: { ...receipt, sections } },
    { type: "put", collection, key: weekKey(weekStart), value: receipt },
  ]
  const result = piSubapp.supports("events.transactionRecords") && piSubapp.events !== undefined
    ? await piSubapp.events.transactionRecords(actions, { name: "managed_draft_saved", apiVersion: 1 }, receipt, conditions, { whenAuthorized: true })
    : await piSubapp.storage.records.conditionalBatch(conditions, actions)
  if (result.ok) return { ...receipt, status: "saved" }

  const existing = (await piSubapp.storage.records.get(collection, key))?.value as Draft | undefined
  const sameDraft = existing?.weekStart === weekStart &&
    Object.entries(sections).every(([section, text]) => existing.sections?.[section as keyof SubappWeeklyDraftSections] === text)
  return { ...receipt, status: sameDraft ? "saved" : "conflict" }
}

// 数据资源写入使用独立 handler 名称；主对话 Agent 通过公开的 save_draft 调用同一实现。
piSubapp.service.handle("save_draft", saveDraft)
piSubapp.service.handle("write_managed_draft", saveDraft)
