import { RESOURCE_LIMITS } from "@pi/shared-types"
import type { SubappAppCall, SubappAppCallerIdentity, SubappAppCallerTarget, SubappAppMethodTarget, SubappCapabilityName, SubappServiceMethod } from "@pi/shared-types"
import { HOST_INHERITED_CAPABILITIES } from "./host-permissions.ts"

const methodName = /^[a-z][a-z0-9_]{0,63}$/
const maxDepth = RESOURCE_LIMITS.subapp.serviceSchemaDepth
const maxBytes = RESOURCE_LIMITS.subapp.serviceJsonBytes
export const isServiceObject = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value)
const scalar = (value: unknown): boolean => value === null || typeof value === "string" || typeof value === "boolean" || (typeof value === "number" && Number.isFinite(value))

/** 首版只接受不含引用、正则或自定义执行逻辑的 JSON Schema 子集。 */
export const validateServiceMethods = (methods: readonly SubappServiceMethod[], capabilities: readonly SubappCapabilityName[], publicExposure = false, recordModels: readonly string[] = []): void => {
  if (!Array.isArray(methods) || methods.length > RESOURCE_LIMITS.subapp.serviceMaxMethods) throw new Error("Service 方法声明数量无效。")
  const names = new Set<string>()
  for (const method of methods) {
    if (!isServiceObject(method) || typeof method.name !== "string" || !methodName.test(method.name) || names.has(method.name)) throw new Error("Service 方法名称无效或重复。")
    const callers = method.allowedCallers
    if (!Array.isArray(callers) || callers.length === 0 || new Set(callers).size !== callers.length || callers.some(source => source !== "ui" && source !== "host" && source !== "subapp" && source !== "agent")) throw new Error("Service 方法的调用来源无效。")
    if (!Array.isArray(method.requiredCapabilities) || new Set(method.requiredCapabilities).size !== method.requiredCapabilities.length || method.requiredCapabilities.some(capability => capability !== "network.fetch" && capability !== "network.directFetch" && !capabilities.includes(capability) && !HOST_INHERITED_CAPABILITIES.includes(capability))) throw new Error("Service 方法能力必须在 manifest 中声明。")
    const exposure = method.exposure
    if (callers.includes("host") || callers.includes("subapp") || callers.includes("agent")) {
      if (!publicExposure || !isServiceObject(exposure) || (exposure.effect !== "read" && exposure.effect !== "write") ||
          (exposure.execution !== undefined && exposure.execution !== "job") ||
          typeof exposure.apiVersion !== "number" || !Number.isSafeInteger(exposure.apiVersion) || exposure.apiVersion < 1 ||
          typeof exposure.description !== "string" || exposure.description.trim() === "" || exposure.description.length > 240 ||
          method.requiredCapabilities.some(capability => capability !== "storage.kv" && capability !== "storage.records" && capability !== "storage.blobs"))
        throw new Error("公开调用仅适用于 v5 本地应用的版本化方法，方法只能声明本地存储能力。")
      const writeCollection = exposure.writeCollection
      if (exposure.effect === "write") {
        if (typeof writeCollection !== "string" || !/^[a-z][a-z0-9_]{0,63}$/.test(writeCollection) || !recordModels.includes(writeCollection) ||
            !method.requiredCapabilities.includes("storage.records"))
          throw new Error("公开写方法须声明已建模的记录集合并使用 storage.records 能力。")
      } else if (writeCollection !== undefined) throw new Error("只有公开写方法可以声明写入集合。")
    } else if (exposure !== undefined) throw new Error("公开 Service 方法须允许宿主或其他 SubApp 调用。")
    assertSchema(method.inputSchema, 0)
    assertSchema(method.outputSchema, 0)
    names.add(method.name)
  }
}

export const isAppInstallationId = (value: unknown): value is string =>
  typeof value === "string" && /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,127}$/.test(value)
export const isAppPackageHash = (value: unknown): value is string => typeof value === "string" && /^[a-f0-9]{64}$/.test(value)
export const isAppJobId = (value: unknown): value is string =>
  typeof value === "string" && /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(value)
export const isAppCallerTarget = (value: unknown): value is SubappAppCallerTarget =>
  isServiceObject(value) && isAppInstallationId(value["installationId"]) && isAppPackageHash(value["packageHash"]) &&
  (isAppPackageHash(value["packageActivation"]) || isAppJobId(value["packageActivation"]))
export const isAppCallerIdentity = (value: unknown): value is SubappAppCallerIdentity => value === "agent" || isAppCallerTarget(value)
export const isAppMethodTarget = (value: unknown): value is SubappAppMethodTarget =>
  isServiceObject(value) && isAppInstallationId(value["installationId"]) && isAppPackageHash(value["packageHash"]) &&
  typeof value["method"] === "string" && methodName.test(value["method"]) &&
  typeof value["apiVersion"] === "number" && Number.isSafeInteger(value["apiVersion"]) && value["apiVersion"] > 0
export const isAppCall = (value: unknown): value is SubappAppCall => {
  if (!isAppMethodTarget(value) || !Object.hasOwn(value, "input")) return false
  const { timeoutMs } = value as Partial<SubappAppCall>
  return timeoutMs === undefined || (Number.isSafeInteger(timeoutMs) && timeoutMs >= 1 && timeoutMs <= RESOURCE_LIMITS.subapp.serviceMaxTimeoutMs)
}

const assertSchema = (schema: unknown, depth: number): void => {
  if (!isServiceObject(schema) || depth > maxDepth || typeof schema["type"] !== "string") throw new Error("Service 方法 JSON Schema 无效。")
  const type = schema["type"]
  const keys: Record<string, readonly string[]> = {
    object: ["properties", "required", "additionalProperties"], array: ["items", "minItems", "maxItems"],
    string: ["minLength", "maxLength"], number: ["minimum", "maximum"], integer: ["minimum", "maximum"], boolean: [], null: [],
  }
  const allowed = keys[type]
  if (!Object.hasOwn(keys, type) || allowed === undefined || Object.keys(schema).some(key => !["type", "enum", "title", "description", ...allowed].includes(key))) throw new Error("Service 方法使用了不支持的 JSON Schema。")
  for (const key of ["title", "description"]) if (schema[key] !== undefined && (typeof schema[key] !== "string" || schema[key].length > 1024)) throw new Error("Service 方法 JSON Schema 描述无效。")
  const values = schema["enum"]
  if (values !== undefined && (!Array.isArray(values) || values.length === 0 || values.length > 100 || !values.every(scalar))) throw new Error("Service 方法 JSON Schema enum 无效。")
  if (type === "object") {
    const properties = schema["properties"] ?? {}
    if (!isServiceObject(properties) || Object.keys(properties).length > RESOURCE_LIMITS.subapp.serviceMaxProperties) throw new Error("Service 方法 JSON Schema properties 无效。")
    for (const child of Object.values(properties)) assertSchema(child, depth + 1)
    const required = schema["required"] ?? []
    if (!Array.isArray(required) || required.some(key => typeof key !== "string" || !Object.hasOwn(properties, key)) || new Set(required).size !== required.length) throw new Error("Service 方法 JSON Schema required 无效。")
    if (schema["additionalProperties"] !== undefined && typeof schema["additionalProperties"] !== "boolean") throw new Error("Service 方法 JSON Schema additionalProperties 无效。")
  }
  if (type === "array") {
    assertSchema(schema["items"], depth + 1)
    checkRange(schema, "minItems", "maxItems", true)
  }
  if (type === "string") checkRange(schema, "minLength", "maxLength", true)
  if (type === "number" || type === "integer") checkRange(schema, "minimum", "maximum", false)
}

export const validateJsonSchema = (schema: unknown): void => { assertSchema(schema, 0) }

const checkRange = (schema: Record<string, unknown>, min: string, max: string, nonnegative: boolean): void => {
  for (const key of [min, max]) {
    const value = schema[key]
    if (value !== undefined && (typeof value !== "number" || !Number.isFinite(value) || (nonnegative && (!Number.isSafeInteger(value) || value < 0 || value > maxBytes)))) throw new Error("Service 方法 JSON Schema 范围无效。")
  }
  if (typeof schema[min] === "number" && typeof schema[max] === "number" && schema[min] > schema[max]) throw new Error("Service 方法 JSON Schema 范围无效。")
}

/** 验证结构、深度和体积，避免非 JSON 值或递归对象跨应用接口。 */
export const isServiceJson = (value: unknown): boolean => {
  const seen = new Set<object>()
  const visit = (item: unknown, depth: number): boolean => {
    if (scalar(item)) return true
    if (depth > maxDepth || typeof item !== "object" || item === null || seen.has(item)) return false
    if (!Array.isArray(item) && Object.getPrototypeOf(item) !== Object.prototype && Object.getPrototypeOf(item) !== null) return false
    seen.add(item)
    const values = Array.isArray(item) ? Array.from(item) : Object.values(item)
    const valid = values.length <= 4096 && values.every(child => visit(child, depth + 1))
    seen.delete(item)
    return valid
  }
  if (!visit(value, 0)) return false
  try { return Buffer.byteLength(JSON.stringify(value), "utf8") <= maxBytes } catch { return false }
}

export const matchesServiceSchema = (value: unknown, schema: Record<string, unknown>): boolean => {
  const type = schema["type"]
  const values = schema["enum"]
  if (Array.isArray(values) && !values.some(candidate => Object.is(value, candidate))) return false
  if (type === "null") return value === null
  if (type === "boolean") return typeof value === "boolean"
  if (type === "number" || type === "integer") {
    if (typeof value !== "number" || !Number.isFinite(value) || (type === "integer" && !Number.isInteger(value))) return false
    return (typeof schema["minimum"] !== "number" || value >= schema["minimum"]) && (typeof schema["maximum"] !== "number" || value <= schema["maximum"])
  }
  if (type === "string") {
    if (typeof value !== "string") return false
    const length = [...value].length
    return (typeof schema["minLength"] !== "number" || length >= schema["minLength"]) && (typeof schema["maxLength"] !== "number" || length <= schema["maxLength"])
  }
  if (type === "array") {
    if (!Array.isArray(value) || (typeof schema["minItems"] === "number" && value.length < schema["minItems"]) || (typeof schema["maxItems"] === "number" && value.length > schema["maxItems"])) return false
    return value.every(item => matchesServiceSchema(item, schema["items"] as Record<string, unknown>))
  }
  if (type === "object") {
    if (!isServiceObject(value)) return false
    const properties = (schema["properties"] ?? {}) as Record<string, Record<string, unknown>>
    const required = (schema["required"] ?? []) as string[]
    if (required.some(key => !Object.hasOwn(value, key))) return false
    return Object.entries(value).every(([key, item]) => !Object.hasOwn(properties, key) ? schema["additionalProperties"] !== false : matchesServiceSchema(item, properties[key]!))
  }
  return false
}
