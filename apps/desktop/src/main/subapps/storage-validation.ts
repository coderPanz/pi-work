import type { JsonValue } from "@earendil-works/chord"
import type { SubappRecordCondition, SubappRecordFilter, SubappRecordMutation, SubappRecordQuery, SubappStorageTransactionAction, SubappStorageTransactionCondition } from "@pi/shared-types"
import { RESOURCE_LIMITS } from "@pi/shared-types"
import { isServiceJson } from "./service-schema.ts"
import { StorageDeniedError } from "./storage-policy.ts"

const installationIdPattern = /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,127}$/

export const assertInstallationId = (value: string): void => {
  if (!installationIdPattern.test(value)) throw new StorageDeniedError("无效 installationId。")
}

export const assertScopeId = (value: string): void => {
  if (typeof value !== "string" || value.includes("\u0000") || Buffer.from(value, "utf8").toString("utf8") !== value)
    throw new StorageDeniedError("Storage scope ID 无效。")
}

export const assertKey = (value: string): void => {
  if (value.length === 0 || value.length > 256 || value.includes("\u0000"))
    throw new StorageDeniedError("Storage key 无效。")
}

export const assertBlobId = (value: string): void => {
  if (!/^[0-9a-f-]{36}$/i.test(value)) throw new StorageDeniedError("Blob ID 无效。")
}

export const parseValue = (value: string): JsonValue => JSON.parse(value) as JsonValue

export const parseRecordConditions = (input: unknown): readonly SubappRecordCondition[] => {
  if (!Array.isArray(input) || input.length === 0 || input.length > RESOURCE_LIMITS.subapp.maxStorageOperations) throw new StorageDeniedError("Records 条件须为 1 至 1000 项。")
  for (const item of input) {
    if (typeof item !== "object" || item === null || Array.isArray(item)) throw new StorageDeniedError("Records 条件无效。")
    const { collection, key, exists } = item as Record<string, unknown>
    if (typeof collection !== "string" || typeof key !== "string" || typeof exists !== "boolean") throw new StorageDeniedError("Records 条件无效。")
    const fields = exists ? ["collection", "key", "exists", "value"] : ["collection", "key", "exists"]
    if (Object.keys(item).some(field => !fields.includes(field)) || (exists && !Object.hasOwn(item, "value"))) throw new StorageDeniedError("Records 条件字段无效。")
    assertKey(collection)
    assertKey(key)
  }
  return input as SubappRecordCondition[]
}

export const parseRecordMutations = (input: unknown): readonly SubappRecordMutation[] => {
  if (!Array.isArray(input) || input.length === 0 || input.length > RESOURCE_LIMITS.subapp.maxStorageOperations || !isServiceJson(input)) throw new StorageDeniedError("Records 批量操作须为 1 至 1000 项，总大小不超过服务 JSON 限额。")
  for (const item of input) {
    if (typeof item !== "object" || item === null || Array.isArray(item)) throw new StorageDeniedError("Records 批量操作无效。")
    const { type, collection, key } = item as Record<string, unknown>
    if ((type !== "put" && type !== "delete") || typeof collection !== "string" || typeof key !== "string") throw new StorageDeniedError("Records 批量操作无效。")
    const fields = type === "put" ? ["type", "collection", "key", "value"] : ["type", "collection", "key"]
    if (Object.keys(item).some(field => !fields.includes(field)) || (type === "put" && !Object.hasOwn(item, "value"))) throw new StorageDeniedError("Records 批量操作字段无效。")
    assertKey(collection)
    assertKey(key)
  }
  return input as SubappRecordMutation[]
}

export const parseTransactionConditions = (input: unknown, allowKv: boolean): readonly SubappStorageTransactionCondition[] => {
  if (!Array.isArray(input) || input.length > RESOURCE_LIMITS.subapp.maxStorageOperations) throw new StorageDeniedError("存储事务条件须为 0 至 1000 项。")
  for (const item of input as unknown[]) {
    if (allowKv && typeof item === "object" && item !== null && !Array.isArray(item) && (item as Record<string, unknown>)["type"] === "kv") {
      const condition = item as Record<string, unknown>
      const { key, exists } = condition
      if (typeof key !== "string" || typeof exists !== "boolean") throw new StorageDeniedError("KV 事务条件无效。")
      const fields = exists ? ["type", "key", "exists", "value"] : ["type", "key", "exists"]
      if (Object.keys(condition).some(field => !fields.includes(field)) || (exists && !Object.hasOwn(condition, "value"))) throw new StorageDeniedError("KV 事务条件字段无效。")
      assertKey(key)
    } else parseRecordConditions([item])
  }
  return input as SubappStorageTransactionCondition[]
}

export const parseCallbackTransaction = (revision: unknown, actions: unknown): { revision: number; actions: readonly SubappStorageTransactionAction[] } => {
  if (typeof revision !== "number" || !Number.isSafeInteger(revision) || revision < 0) throw new StorageDeniedError("存储事务版本无效。")
  if (!Array.isArray(actions) || actions.length > RESOURCE_LIMITS.subapp.maxStorageOperations || actions.some(item => typeof item !== "object" || item === null || Array.isArray(item) || !["kv.set", "kv.delete", "put", "delete"].includes((item as Record<string, unknown>)["type"] as string))) throw new StorageDeniedError("回调事务仅支持 KV 和记录写入操作。")
  return { revision, actions: actions as SubappStorageTransactionAction[] }
}

export const parseTransactionActions = (input: unknown, allowKv: boolean, allowEmpty = false): readonly SubappStorageTransactionAction[] => {
  if (!Array.isArray(input) || (!allowEmpty && input.length === 0) || input.length > RESOURCE_LIMITS.subapp.maxStorageOperations) throw new StorageDeniedError("Records 事务操作数量无效。")
  for (const item of input as unknown[]) {
    if (typeof item !== "object" || item === null || Array.isArray(item)) throw new StorageDeniedError("Records 事务操作无效。")
    const action = item as Record<string, unknown>
    if (allowKv && (action["type"] === "kv.get" || action["type"] === "kv.set" || action["type"] === "kv.delete")) {
      const fields = action["type"] === "kv.set" ? ["type", "key", "value"] : ["type", "key"]
      if (typeof action["key"] !== "string" || Object.keys(action).some(key => !fields.includes(key)) || (action["type"] === "kv.set" && !Object.hasOwn(action, "value"))) throw new StorageDeniedError("KV 事务操作无效。")
      assertKey(action["key"])
      continue
    }
    if (action["type"] === "put" || action["type"] === "delete") { parseRecordMutations([item]); continue }
    const allowed = action["type"] === "get" ? ["type", "collection", "key"] : action["type"] === "query" ? ["type", "collection", "options"] : []
    if (allowed.length === 0 || Object.keys(action).some(key => !allowed.includes(key)) || typeof action["collection"] !== "string") throw new StorageDeniedError("Records 事务读取操作无效。")
    assertKey(action["collection"])
    if (action["type"] === "get") {
      if (typeof action["key"] !== "string") throw new StorageDeniedError("Records 事务记录键无效。")
      assertKey(action["key"])
    } else parseRecordQuery(action["options"])
  }
  return input as SubappStorageTransactionAction[]
}

export const parseRecordQuery = (input: unknown): SubappRecordQuery => {
  if (input === undefined) return {}
  if (typeof input !== "object" || input === null || Array.isArray(input) || Object.keys(input).some(key => !["limit", "after", "filters"].includes(key)))
    throw new StorageDeniedError("Records 查询参数无效。")
  const { limit, after, filters } = input as Record<string, unknown>
  if (limit !== undefined && (typeof limit !== "number" || !Number.isInteger(limit) || limit < 1 || limit > 100)) throw new StorageDeniedError("Records 查询 limit 必须为 1 至 100。")
  if (after !== undefined) {
    if (typeof after !== "string") throw new StorageDeniedError("Records 查询游标无效。")
    assertKey(after)
    if (Buffer.from(after, "utf8").toString("utf8") !== after) throw new StorageDeniedError("Records 查询游标无效。")
  }
  if (filters !== undefined) {
    if (!Array.isArray(filters) || filters.length > RESOURCE_LIMITS.subapp.maxStorageFilters) throw new StorageDeniedError("Records 查询最多支持 8 个过滤条件。")
    for (const filter of filters) {
      if (typeof filter !== "object" || filter === null || Array.isArray(filter)) throw new StorageDeniedError("Records 查询过滤条件无效。")
      const keys = Object.keys(filter)
      const operators = keys.filter(key => key !== "field")
      if (!Object.hasOwn(filter, "field") || keys.length !== 2 || operators.length !== 1 || !["equals", "gt", "gte", "lt", "lte"].includes(operators[0]!)) throw new StorageDeniedError("Records 查询过滤条件无效。")
      const { field } = filter as Record<string, unknown>
      const operator = operators[0]!
      const operand = (filter as Record<string, unknown>)[operator]
      if (typeof field !== "string") throw new StorageDeniedError("Records 查询字段无效。")
      assertKey(field)
      if (Buffer.from(field, "utf8").toString("utf8") !== field) throw new StorageDeniedError("Records 查询字段无效。")
      if (operator !== "equals" && (typeof operand !== "number" || !Number.isFinite(operand))) throw new StorageDeniedError("Records 查询范围值必须是有限数字。")
      if (operator === "equals" && operand !== null && typeof operand !== "string" && typeof operand !== "boolean" && (typeof operand !== "number" || !Number.isFinite(operand))) throw new StorageDeniedError("Records 查询仅支持标量等值条件。")
      if (typeof operand === "string" && (Buffer.byteLength(operand, "utf8") > RESOURCE_LIMITS.subapp.maxStorageStringChars || Buffer.from(operand, "utf8").toString("utf8") !== operand)) throw new StorageDeniedError("Records 查询字符串无效或过长。")
    }
  }
  return input as SubappRecordQuery
}

export const matchesRecordFilters = (value: JsonValue, filters: NonNullable<SubappRecordQuery["filters"]>): boolean => {
  if (filters.length === 0) return true
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false
  return filters.every(filter => {
    if (!Object.hasOwn(value, filter.field)) return false
    const item = value[filter.field]
    if ("equals" in filter) return item === filter.equals
    if (typeof item !== "number") return false
    const range = numericRange(filter)
    if (range.operator === ">") return item > range.value
    if (range.operator === ">=") return item >= range.value
    if (range.operator === "<") return item < range.value
    return item <= range.value
  })
}

export const numericRange = (filter: Exclude<SubappRecordFilter, { equals: unknown }>): { operator: ">" | ">=" | "<" | "<="; value: number } => {
  if ("gt" in filter) return { operator: ">", value: filter.gt }
  if ("gte" in filter) return { operator: ">=", value: filter.gte }
  if ("lt" in filter) return { operator: "<", value: filter.lt }
  return { operator: "<=", value: filter.lte }
}
