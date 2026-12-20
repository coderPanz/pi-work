type Task = { id: string; title: string; labels?: string[]; status: "open" | "completed"; completedAt?: number }
type TaskMutation = { type: "put"; collection: string; key: string; value: unknown } | { type: "delete"; collection: string; key: string }

const saveTaskChanges = async (expected: Task, actions: TaskMutation[]): Promise<{ ok: boolean; jobId?: string }> => {
  const conditions = [{ collection: "tasks", key: expected.id, exists: true, value: expected }]
  if (window.piSubapp.supports("storage.records.transactionAndEmit")) {
    const result = await window.piSubapp.storage.records.transactionAndEmit(actions, { name: "summary_requested", eventId: crypto.randomUUID(), data: {} }, conditions)
    return result.ok ? { ok: true, jobId: result.jobId } : { ok: false }
  }
  const result = await window.piSubapp.storage.records.conditionalBatch(conditions, actions)
  return { ok: result.ok }
}

window.piSubapp.service.handle("create_task", async ({ title, labels = [] }: { title: string; labels?: string[] }) => {
  const normalizedLabels = [...new Set(labels.map(label => label.trim()).filter(Boolean))]
  const task: Task = { id: crypto.randomUUID(), title: title.trim(), status: "open" }
  if (task.title.length === 0) throw new Error("任务名称不能为空。")
  if (normalizedLabels.length > 0) task.labels = normalizedLabels
  if (!window.piSubapp.supports("storage.records.transaction")) throw new Error("当前宿主不支持记录事务，请升级宿主。")
  const actions = [
    { type: "put", collection: "tasks", key: task.id, value: task },
    ...normalizedLabels.map((label, index) => ({ type: "put", collection: "task_labels", key: `${task.id}:${index}`, value: { ...task, label } })),
    { type: "get", collection: "tasks", key: task.id },
  ]
  const conditions = [{ collection: "tasks", key: task.id, exists: false }]
  const result = window.piSubapp.supports("storage.records.transactionAndEmit")
    ? await window.piSubapp.storage.records.transactionAndEmit(actions, { name: "summary_requested", eventId: task.id, data: {} }, conditions)
    : await window.piSubapp.storage.records.transaction(actions, conditions)
  if (!result.ok) throw new Error("任务编号已存在，请重试。")
  const saved = result.results[result.results.length - 1]?.record?.value as Task | undefined
  if (saved === undefined || saved === null) throw new Error("事务没有返回已保存的任务。")
  return { id: saved.id, title: saved.title, ...("jobId" in result ? { jobId: result.jobId } : {}) }
})

window.piSubapp.service.handle("list_tasks", async () => {
  const records = await window.piSubapp.storage.records.list("tasks")
  return records.map((record: { value: Task }) => ({ id: record.value.id, title: record.value.title }))
})

const projectTask = ({ id, title, labels }: Task) => ({ id, title, ...(labels === undefined ? {} : { labels }) })
/** 公开方法返回的投影与存储记录完全一致，调用方可以直接把它作为 expected 条件。 */
const projectTaskState = ({ id, title, labels, status, completedAt }: Task) => ({
  id, title, status, ...(labels === undefined ? {} : { labels }), ...(completedAt === undefined ? {} : { completedAt }),
})
const projectCompletedTask = ({ id, title, labels, completedAt }: Task) => ({
  id, title, completedAt, ...(labels === undefined ? {} : { labels }),
})

const queryTasks = async ({ label, after }: { label?: string; after?: string }) => {
  if (!window.piSubapp.supports("storage.records.query")) throw new Error("当前宿主不支持分页查询，请升级宿主。")
  const selectedLabel = label?.trim()
  const page = await window.piSubapp.storage.records.query(selectedLabel ? "task_labels" : "tasks", {
    limit: 10,
    ...(after ? { after } : {}),
    ...(selectedLabel ? { filters: [{ field: "label", equals: selectedLabel }] } : {}),
  })
  const items = page.records.map((record: { value: Task }) => projectTaskState(record.value))
  return { items, ...(page.nextCursor ? { nextCursor: page.nextCursor } : {}) }
}

window.piSubapp.service.handle("query_tasks", queryTasks)
window.piSubapp.service.handle("query_data_tasks", async ({ label, after }: { label?: string; after?: string }) => {
  const page = await queryTasks({ label, after })
  return { items: page.items.map(projectTask), ...(page.nextCursor === undefined ? {} : { nextCursor: page.nextCursor }) }
})
window.piSubapp.service.handle("get_data_task", async ({ id }: { id: string }) => {
  const record = await window.piSubapp.storage.records.get("tasks", id)
  return record == null ? {} : { item: projectTask(record.value as Task) }
})

/** weekStart 是本地时区的周一日期；查询区间为 [weekStart, +7 天)。 */
const parseWeekStart = (weekStart: string): Date => {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(weekStart)
  if (match === null) throw new Error("weekStart 须为 YYYY-MM-DD 的周一日期。")
  const [year, month, day] = [Number(match[1]), Number(match[2]), Number(match[3])]
  const start = new Date(year, month - 1, day)
  if (start.getFullYear() !== year || start.getMonth() !== month - 1 || start.getDate() !== day || start.getDay() !== 1)
    throw new Error("weekStart 须为周一的日期。")
  return start
}

window.piSubapp.service.handle("query_completed_tasks", async ({ weekStart, after }: { weekStart: string; after?: string }) => {
  if (!window.piSubapp.supports("storage.records.query")) throw new Error("当前宿主不支持分页查询，请升级宿主。")
  const start = parseWeekStart(weekStart)
  const end = new Date(start)
  end.setDate(end.getDate() + 7)
  const page = await window.piSubapp.storage.records.query("tasks", {
    limit: 10,
    ...(after ? { after } : {}),
    filters: [
      { field: "status", equals: "completed" },
      { field: "completedAt", gte: start.getTime() },
      { field: "completedAt", lt: end.getTime() },
    ],
  })
  const items = page.records.map((record: { value: Task }) => projectCompletedTask(record.value))
  return { items, ...(page.nextCursor ? { nextCursor: page.nextCursor } : {}) }
})

window.piSubapp.service.handle("update_task", async ({ expected, title, labels }: { expected: Task; title: string; labels: string[] }) => {
  if (!window.piSubapp.supports("storage.records.conditionalBatch")) throw new Error("当前宿主不支持条件批量写入。")
  const normalizedLabels = [...new Set(labels.map(label => label.trim()).filter(Boolean))]
  const task: Task = { ...expected, title: title.trim() }
  if (!task.title) throw new Error("任务名称不能为空。")
  if (normalizedLabels.length) task.labels = normalizedLabels
  else delete task.labels
  const oldRelations: TaskMutation[] = (expected.labels ?? []).map((_label, index) => ({ type: "delete", collection: "task_labels", key: `${task.id}:${index}` }))
  const newRelations: TaskMutation[] = normalizedLabels.map((label, index) => ({ type: "put", collection: "task_labels", key: `${task.id}:${index}`, value: { ...task, label } }))
  return await saveTaskChanges(expected, [...oldRelations, { type: "put", collection: "tasks", key: task.id, value: task }, ...newRelations])
})

window.piSubapp.service.handle("delete_task", async ({ expected }: { expected: Task }) => {
  if (!window.piSubapp.supports("storage.records.conditionalBatch")) throw new Error("当前宿主不支持条件批量写入。")
  return await saveTaskChanges(expected, [
    ...((expected.labels ?? []).map((_label, index): TaskMutation => ({ type: "delete", collection: "task_labels", key: `${expected.id}:${index}` }))),
    { type: "delete", collection: "tasks", key: expected.id },
  ])
})

window.piSubapp.service.handle("set_task_completed", async ({ expected, completed }: { expected: Task; completed: boolean }) => {
  if (!window.piSubapp.supports("storage.records.conditionalBatch")) throw new Error("当前宿主不支持条件批量写入。")
  const task: Task = { ...expected, status: completed ? "completed" : "open" }
  if (completed) task.completedAt = Date.now()
  else delete task.completedAt
  const labels = expected.labels ?? []
  const result = await window.piSubapp.storage.records.conditionalBatch(
    [{ collection: "tasks", key: expected.id, exists: true, value: expected }],
    [
      ...labels.map((_label, index): TaskMutation => ({ type: "delete", collection: "task_labels", key: `${task.id}:${index}` })),
      { type: "put", collection: "tasks", key: task.id, value: task },
      ...labels.map((label, index): TaskMutation => ({ type: "put", collection: "task_labels", key: `${task.id}:${index}`, value: { ...task, label } })),
    ],
  )
  return { ok: result.ok }
})

window.piSubapp.service.handle("handle_managed_draft_saved", async (message: { eventId: string; publishedAt: number; payload: { draftId: string; weekStart: string } }) => {
  const record = {
    eventId: message.eventId,
    draftId: message.payload.draftId,
    weekStart: message.payload.weekStart,
    publishedAt: message.publishedAt,
  }
  const result = await window.piSubapp.storage.records.conditionalBatch(
    [{ collection: "draft_events", key: message.eventId, exists: false }],
    [{ type: "put", collection: "draft_events", key: message.eventId, value: record }],
  )
  if (!result.ok) {
    const existing = await window.piSubapp.storage.records.get("draft_events", message.eventId)
    if (existing === undefined) throw new Error("事件记录写入冲突。")
  }
  return null
})

window.piSubapp.jobs.handle(async (input: Record<string, unknown>, job: { id: string; reportProgress: (progress: { current: number; total?: number }) => Promise<void>; isCancelled: () => boolean }) => {
  const event = input["event"] as { name?: unknown } | undefined
  if (input["action"] !== "summarize" && event?.name !== "summary_requested") throw new Error("不支持的后台任务。")
  const records = await window.piSubapp.storage.records.list("tasks")
  if (job.isCancelled()) return
  await job.reportProgress({ current: 0, total: 1 })
  // 使用同一记录键，重复投递只会更新统计结果。
  await window.piSubapp.storage.records.put("summary", "latest", { count: records.length, jobId: job.id })
  if (!job.isCancelled()) await job.reportProgress({ current: 1, total: 1 })
})
