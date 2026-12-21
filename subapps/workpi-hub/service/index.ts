import { architectures, features, project, roadmap, sourceCheckedAt } from "./seed.ts"

const records = window.piSubapp.storage.records
const seedVersion = "1"
const markerKey = `seed-v${seedVersion}`

const object = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value)
const allowedStages = new Set(["近期计划", "中期计划", "长期方向"])
const allowedPriorities = new Set(["P0", "P1", "P2", "P3"])
const allowedStatuses = new Set(["未开始", "进行中", "已完成", "待核实", "待规划", "暂缓"])
const cleanPaths = (value: unknown, prefix?: string): string[] => {
  if (!Array.isArray(value) || value.length > 20 || value.some(item => typeof item !== "string" || item.length > 256))
    throw new Error("文档或代码路径无效。")
  const paths = value.map(item => item.trim()).filter(Boolean)
  for (const path of paths) {
    if (path.startsWith("/") || path.includes("\\") || path.includes(":") || path.includes("\0") || path.split("/").includes("..") || (prefix !== undefined && !path.startsWith(prefix)))
      throw new Error("路径必须是工作区内的相对路径。")
  }
  return [...new Set(paths)]
}

window.piSubapp.service.handle("initialize_hub", async () => {
  const marker = await records.get("hub_meta", markerKey)
  if (marker !== undefined) return { seeded: false }

  const now = Date.now()
  const roadmapRecords = roadmap.map(item => ({ ...item, createdAt: now, updatedAt: now }))
  const operations = [
    { type: "put", collection: "projects", key: project.id, value: { ...project, sourceCheckedAt, updatedAt: now } },
    ...features.map(item => ({ type: "put", collection: "features", key: item.id, value: item })),
    ...architectures.map(item => ({ type: "put", collection: "architectures", key: item.id, value: item })),
    ...roadmapRecords.map(item => ({ type: "put", collection: "roadmap", key: item.id, value: item })),
    { type: "put", collection: "hub_meta", key: markerKey, value: { id: markerKey, seedVersion, initializedAt: now } },
  ]
  const result = await records.conditionalBatch(
    [{ collection: "hub_meta", key: markerKey, exists: false }],
    operations,
  )
  return { seeded: result.ok }
})

window.piSubapp.service.handle("save_roadmap", async input => {
  if (!object(input) || !object(input["item"])) throw new Error("规划内容无效。")
  const item = input["item"]
  const id = item["id"]
  const title = item["title"]
  const stage = item["stage"]
  const goal = item["goal"]
  const details = item["details"]
  const priority = item["priority"]
  const status = item["status"]
  const module = item["module"]
  const architectureId = item["architectureId"]
  const notes = item["notes"]
  if (typeof id !== "string" || !/^[a-z0-9][a-z0-9-]{0,63}$/.test(id)) throw new Error("规划 ID 无效。")
  if (typeof title !== "string" || title.trim().length === 0 || typeof goal !== "string" || goal.trim().length === 0 || typeof details !== "string" || details.trim().length === 0)
    throw new Error("规划名称、目标和内容不能为空。")
  if (typeof stage !== "string" || !allowedStages.has(stage) || typeof priority !== "string" || !allowedPriorities.has(priority) || typeof status !== "string" || !allowedStatuses.has(status))
    throw new Error("规划阶段、优先级或状态无效。")
  if (typeof module !== "string" || module.trim().length === 0 || typeof architectureId !== "string" || typeof notes !== "string")
    throw new Error("规划模块、架构关联或备注无效。")

  const docsPaths = cleanPaths(item["docsPaths"], "docs/")
  const codePaths = cleanPaths(item["codePaths"])
  if (architectureId !== "" && await records.get("architectures", architectureId) === undefined)
    throw new Error("关联架构不存在，请刷新后重新选择。")

  const current = await records.get("roadmap", id)
  const expectedUpdatedAt = input["expectedUpdatedAt"]
  if (current === undefined ? expectedUpdatedAt !== undefined : current.value["updatedAt"] !== expectedUpdatedAt)
    return { ok: false }

  const now = Date.now()
  const previousUpdatedAt = current?.value["updatedAt"]
  const updatedAt = Math.max(now, typeof previousUpdatedAt === "number" ? previousUpdatedAt + 1 : now)
  const value = {
    id,
    title: title.trim(),
    stage,
    goal: goal.trim(),
    details: details.trim(),
    priority,
    status,
    module: module.trim(),
    architectureId,
    docsPaths,
    codePaths,
    notes: notes.trim(),
    createdAt: current?.value["createdAt"] ?? now,
    updatedAt,
  }
  const result = await records.conditionalBatch(
    [current === undefined
      ? { collection: "roadmap", key: id, exists: false }
      : { collection: "roadmap", key: id, exists: true, value: current.value }],
    [{ type: "put", collection: "roadmap", key: id, value }],
  )
  return { ok: result.ok }
})

window.piSubapp.service.handle("delete_roadmap", async input => {
  if (!object(input) || typeof input["id"] !== "string" || !Number.isSafeInteger(input["expectedUpdatedAt"]))
    throw new Error("删除规划时需要最新版本信息。")
  const current = await records.get("roadmap", input["id"])
  if (current === undefined || current.value["updatedAt"] !== input["expectedUpdatedAt"])
    return { ok: false }
  const result = await records.conditionalBatch(
    [{ collection: "roadmap", key: input["id"], exists: true, value: current.value }],
    [{ type: "delete", collection: "roadmap", key: input["id"] }],
  )
  return { ok: result.ok }
})
