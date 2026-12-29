import { randomUUID } from "node:crypto"
import { RESOURCE_LIMITS } from "@pi/shared-types"
import { isDeepStrictEqual } from "node:util"
import type { SubappDataOperationManifest, SubappDataOperationName, SubappDataOperationTarget, SubappDataQuery, SubappDataResource, SubappEventAccess, SubappEventSource, SubappEventTopic, SubappPackageManifest, SubappSdkRequest } from "@pi/shared-types"

import { isAppCallerTarget, isAppInstallationId, isAppPackageHash, isServiceObject, validateJsonSchema } from "./service-schema.ts"

const namePattern = /^[a-z][a-z0-9_]{0,63}$/
const packagePattern = /^[a-z][a-z0-9-]{0,63}$/
const fieldPattern = /^[a-zA-Z][a-zA-Z0-9_]{0,63}$/
const operationNames: readonly SubappDataOperationName[] = ["query", "get", "write"]
const positiveVersion = (value: unknown): boolean => typeof value === "number" && Number.isSafeInteger(value) && value > 0
const isName = (value: unknown): value is string => typeof value === "string" && namePattern.test(value)
const isOperation = (value: unknown): value is SubappDataOperationName => operationNames.some(name => name === value)
const onlyKeys = (value: Record<string, unknown>, keys: readonly string[]): boolean => Object.keys(value).every(key => keys.includes(key))
const isFields = (value: unknown): value is readonly string[] =>
  Array.isArray(value) && value.length > 0 && value.length <= RESOURCE_LIMITS.subapp.maxDataFields &&
  value.every(field => typeof field === "string" && fieldPattern.test(field)) && new Set(value).size === value.length

export const isDataOperationTarget = (value: unknown): value is SubappDataOperationTarget =>
  isServiceObject(value) && isAppInstallationId(value["installationId"]) && isAppPackageHash(value["packageHash"]) &&
  isName(value["resource"]) && positiveVersion(value["apiVersion"]) && isOperation(value["operation"])

export type DataCall = SubappDataQuery & SubappDataOperationTarget

export const readDataCall = (operation: unknown, value: unknown): DataCall | undefined => {
  if (!isOperation(operation) || !isServiceObject(value) || !Object.hasOwn(value, "input")) return undefined
  const keys = ["installationId", "packageHash", "resource", "apiVersion", "input", "timeoutMs"]
  if (operation !== "write") keys.push("fields")
  if (operation === "query") keys.push("cursor")
  const { timeoutMs, fields, cursor } = value
  if (!onlyKeys(value, keys) ||
      (timeoutMs !== undefined && (typeof timeoutMs !== "number" || !Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > RESOURCE_LIMITS.subapp.serviceMaxTimeoutMs)) ||
      (fields !== undefined && !isFields(fields)) ||
      (cursor !== undefined && (typeof cursor !== "string" || !/^[a-f0-9-]{36}$/.test(cursor)))) return undefined
  const request = { ...value, operation }
  return isDataOperationTarget(request) ? request as DataCall : undefined
}

export const dataGrantKey = ({ resource, apiVersion, operation }: Omit<SubappDataOperationTarget, "installationId" | "packageHash">): string =>
  `data:${resource}:${apiVersion}:${operation}`

const cursorSchema = { type: "string", minLength: 1, maxLength: RESOURCE_LIMITS.subapp.maxDataCursorChars }
const properties = (schema: Record<string, unknown>): Record<string, Record<string, unknown>> =>
  (schema["properties"] ?? {}) as Record<string, Record<string, unknown>>

export const dataServiceInput = (operation: SubappDataOperationManifest): Record<string, unknown> =>
  operation.operation !== "query" ? operation.inputSchema :
    { ...operation.inputSchema, properties: { ...properties(operation.inputSchema), after: cursorSchema } }

const rowSchema = (operation: SubappDataOperationManifest): Record<string, unknown> | undefined => {
  const output = properties(operation.outputSchema)
  return operation.operation === "query" ? output["items"]?.["items"] as Record<string, unknown> | undefined :
    operation.operation === "get" ? output["item"] : undefined
}

export const dataFields = (operation: SubappDataOperationManifest): readonly string[] | undefined => {
  const row = rowSchema(operation)
  return row === undefined ? undefined : Object.keys(properties(row))
}

const closedSchema = (schema: Record<string, unknown>): boolean => {
  if (schema["type"] === "array") return closedSchema(schema["items"] as Record<string, unknown>)
  return schema["type"] !== "object" || schema["additionalProperties"] === false && Object.values(properties(schema)).every(closedSchema)
}

export const isEventTopic = (value: unknown): value is SubappEventTopic =>
  isServiceObject(value) && isName(value["name"]) && positiveVersion(value["apiVersion"])

const isEventPublisher = (value: unknown): boolean => {
  if (!isAppCallerTarget(value)) return false
  const packageId = Reflect.get(value, "packageId")
  return typeof packageId === "string" && packagePattern.test(packageId)
}

export const isEventSource = (value: unknown): value is SubappEventSource =>
  isServiceObject(value) && isEventTopic(value) && isEventPublisher(value["publisher"])

export const isEventAccess = (value: unknown): value is SubappEventAccess =>
  isServiceObject(value) && isEventSource(value) &&
  (value["subscriber"] === undefined || value["subscriber"] === "host" || isAppCallerTarget(value["subscriber"]))

export const validateInterop = (manifest: SubappPackageManifest): void => {
  const interop = manifest.interop
  if (interop === undefined) return
  if (manifest.formatVersion < 5 || manifest.externalUi !== undefined || !isServiceObject(interop) || !onlyKeys(interop, ["requests", "resources", "events"]))
    throw new Error("互联声明仅适用于 v5 本地应用。")
  const { requests = [], resources = [] } = interop
  if (!Array.isArray(requests) || requests.length > RESOURCE_LIMITS.subapp.maxDataRequests || !Array.isArray(resources) || resources.length > RESOURCE_LIMITS.subapp.maxDataResources || (requests.length + resources.length === 0 && interop.events === undefined))
    throw new Error("互联请求或资源声明数量无效。")
  const requestKeys = new Set<string>()
  for (const request of requests) {
    if (!isServiceObject(request) || typeof request["packageId"] !== "string" || !packagePattern.test(request["packageId"]) || !positiveVersion(request["apiVersion"]))
      throw new Error("互联请求须声明目标 packageId 和 API 版本。")
    const data = Object.hasOwn(request, "resource")
    if (data ? !onlyKeys(request, ["packageId", "resource", "operation", "apiVersion", "fields"]) || !isName(request["resource"]) || !isOperation(request["operation"]) ||
        (request["operation"] === "write" ? request["fields"] !== undefined : !isFields(request["fields"])) :
        !onlyKeys(request, ["packageId", "method", "apiVersion"]) || !isName(request["method"]))
      throw new Error("互联请求的方法或资源、操作和字段范围无效。")
    const key = `${request["packageId"]}:${request["apiVersion"]}:${data ? `${request["resource"]}:${request["operation"]}` : request["method"]}`
    if (requestKeys.has(key)) throw new Error("互联请求声明重复。")
    requestKeys.add(key)
  }
  const resourceKeys = new Set<string>()
  const handlers = new Set((manifest.service.methods ?? []).map(method => method.name))
  const capabilities = new Set(manifest.capabilities.map(capability => capability.name))
  for (const resource of resources as readonly SubappDataResource[]) {
    if (!isServiceObject(resource) || !onlyKeys(resource, ["name", "apiVersion", "operations"]) || !isName(resource.name) || !positiveVersion(resource.apiVersion) ||
        !Array.isArray(resource.operations) || resource.operations.length === 0 || resource.operations.length > operationNames.length)
      throw new Error("数据资源须声明资源名、API 版本和操作。")
    const resourceKey = `${resource.name}:${resource.apiVersion}`
    if (resourceKeys.has(resourceKey)) throw new Error("数据资源和 API 版本重复。")
    resourceKeys.add(resourceKey)
    const names = new Set<SubappDataOperationName>()
    for (const operation of resource.operations as readonly SubappDataOperationManifest[]) {
      if (!isServiceObject(operation) || !onlyKeys(operation, ["operation", "handler", "description", "allowedCallers", "requiredCapabilities", "inputSchema", "outputSchema", "writeCollection"]) ||
          !isOperation(operation.operation) || names.has(operation.operation) || !isName(operation.handler) || handlers.has(operation.handler) ||
          typeof operation.description !== "string" || operation.description.trim() === "" || operation.description.length > 240 ||
          !Array.isArray(operation.allowedCallers) || operation.allowedCallers.length === 0 || new Set(operation.allowedCallers).size !== operation.allowedCallers.length ||
          operation.allowedCallers.some(caller => caller !== "host" && caller !== "subapp"))
        throw new Error("数据操作名称、handler 或调用方无效。")
      const storage = operation.requiredCapabilities as SubappDataOperationManifest["requiredCapabilities"]
      if (!Array.isArray(storage) || new Set(storage).size !== storage.length || storage.some(capability =>
        !capabilities.has(capability) || (capability !== "storage.records" && capability !== "storage.kv")))
        throw new Error("数据操作只能使用已声明的记录和 KV 能力。")
      if (operation.operation === "write" ? !storage.includes("storage.records") ||
          !manifest.recordModels?.some(model => model.collection === operation.writeCollection) : operation.writeCollection !== undefined)
        throw new Error("数据写操作须绑定已声明的记录集合。")
      validateJsonSchema(operation.inputSchema)
      validateJsonSchema(operation.outputSchema)
      if (operation.inputSchema["type"] !== "object" || operation.outputSchema["type"] !== "object" ||
          !closedSchema(operation.inputSchema) || !closedSchema(operation.outputSchema))
        throw new Error("数据操作须声明封闭的输入和输出对象 Schema。")
      const output = properties(operation.outputSchema)
      const required = operation.outputSchema["required"] ?? []
      const cursor = output["nextCursor"]
      if (operation.operation === "query" && (Object.hasOwn(properties(operation.inputSchema), "after") ||
          !onlyKeys(output, ["items", "nextCursor"]) || !isDeepStrictEqual(required, ["items"]) ||
          output["items"]?.["type"] !== "array" || typeof output["items"]["maxItems"] !== "number" || output["items"]["maxItems"] > RESOURCE_LIMITS.subapp.maxDataPageSize ||
          cursor?.["type"] !== "string" || typeof cursor["minLength"] !== "number" || cursor["minLength"] < 1 ||
          typeof cursor["maxLength"] !== "number" || cursor["maxLength"] > cursorSchema.maxLength))
        throw new Error("查询输出须包含有上限的 items 和可选 nextCursor；输入的 after 由宿主管理。")
      if (operation.operation === "get" && (!onlyKeys(output, ["item"]) || !isDeepStrictEqual(required, [])))
        throw new Error("单条读取输出须声明可选的 item。")
      const row = rowSchema(operation as SubappDataOperationManifest)
      if (operation.operation !== "write" && (row?.["type"] !== "object" || !isFields(Object.keys(properties(row)))))
        throw new Error("读操作须声明可投影的记录字段。")
      names.add(operation.operation)
      handlers.add(operation.handler)
    }
  }
  const events = interop.events
  if (events === undefined) return
  if (!isServiceObject(events) || !onlyKeys(events, ["publishes", "subscriptions"])) throw new Error("互联事件声明无效。")
  const { publishes = [], subscriptions = [] } = events
  if (!Array.isArray(publishes) || !Array.isArray(subscriptions) || publishes.length > RESOURCE_LIMITS.subapp.maxEventPublishes || subscriptions.length > RESOURCE_LIMITS.subapp.maxEventSubscriptions || publishes.length + subscriptions.length === 0)
    throw new Error("互联事件声明数量无效。")
  const topics = new Set<string>()
  for (const topic of publishes as readonly Record<string, unknown>[]) {
    if (!isServiceObject(topic) || !isEventTopic(topic) || !onlyKeys(topic, ["name", "apiVersion", "payloadSchema"])) throw new Error("发布事件须声明事件名、API 版本和 payload Schema。")
    const schema = topic["payloadSchema"] as Record<string, unknown>
    validateJsonSchema(schema)
    if (!closedSchema(schema)) throw new Error("事件 payload Schema 须明确声明可传递的对象字段。")
    const key = `${topic.name}:${topic.apiVersion}`
    if (topics.has(key)) throw new Error("发布事件声明重复。")
    topics.add(key)
  }
  topics.clear()
  for (const subscription of subscriptions) {
    if (!isServiceObject(subscription) || !isEventTopic(subscription) || !onlyKeys(subscription, ["packageId", "name", "apiVersion", "background"]) ||
        typeof subscription.packageId !== "string" || !packagePattern.test(subscription.packageId)) throw new Error("订阅须声明来源包、事件名和 API 版本。")
    const key = `${subscription.packageId}:${subscription.name}:${subscription.apiVersion}`
    if (topics.has(key)) throw new Error("订阅事件声明重复。")
    topics.add(key)
    const { background } = subscription
    if (background === undefined) continue
    if (!isServiceObject(background) || !onlyKeys(background, ["handler", "collection"]) || !isName(background.handler) ||
        !isName(background.collection) || handlers.has(background.handler) || !capabilities.has("storage.records"))
      throw new Error("后台事件须声明独立 handler、记录集合和 storage.records 能力。")
    handlers.add(background.handler)
  }
}

export const isDataRecordWrite = (request: SubappSdkRequest, collection: string | undefined): boolean => {
  if (collection === undefined || (request.operation !== "storage.records.conditionalBatch" && request.operation !== "events.transactionRecords")) return false
  const { conditions } = request.payload
  const operations = request.operation === "events.transactionRecords" ? request.payload["actions"] : request.payload["operations"]
  return Array.isArray(operations) && operations.length > 0 &&
    operations.every(operation => isServiceObject(operation) && operation["type"] === "put" && operation["collection"] === collection) &&
    Array.isArray(conditions) && conditions.length > 0 &&
    conditions.every(condition => isServiceObject(condition) && condition["collection"] === collection)
}

type CursorScope = { installationId: string; grantId: string; key: string; fields: readonly string[]; input: unknown }

/** Continuations are opaque and expire with the host session or their authorization. */
export class DataCursors {
  readonly #entries = new Map<string, { scope: CursorScope; after: string; expiresAt: number }>()

  issue(scope: CursorScope, after: string): string {
    const cursor = randomUUID()
    if (this.#entries.size >= 1024) this.#entries.delete(this.#entries.keys().next().value!)
    this.#entries.set(cursor, { scope, after, expiresAt: Date.now() + 10 * 60_000 })
    return cursor
  }

  read(cursor: string, scope: CursorScope): string | undefined {
    const entry = this.#entries.get(cursor)
    if (entry === undefined) return undefined
    if (entry.expiresAt <= Date.now()) { this.#entries.delete(cursor); return undefined }
    return isDeepStrictEqual(entry.scope, scope) ? entry.after : undefined
  }
}

export const pickDataFields = (row: Record<string, unknown>, fields: readonly string[]): Record<string, unknown> =>
  Object.fromEntries(fields.filter(field => Object.hasOwn(row, field)).map(field => [field, row[field]]))
