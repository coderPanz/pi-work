import { createHash } from "node:crypto"
import { RESOURCE_LIMITS } from "@pi/shared-types"

import type { Context, JsonValue } from "@earendil-works/chord"
import { defineExtension, defineTool, type Extension, type Registry, type ToolRegistration } from "@earendil-works/pi-durable"
import type { SubappAppCall, SubappAppCallResult, SubappAppJobStatus, SubappAppMethod } from "@pi/shared-types"
import { Type, type TSchema, type TSchemaOptions } from "typebox"

/** 主对话 Agent 唯一允许使用的 App RPC 出口；工具不直接接触 Runtime。 */
export interface SubappAgentToolRpc {
  listMethods(installationId?: string): Promise<readonly SubappAppMethod[]>
  call(request: SubappAppCall, signal?: AbortSignal): Promise<SubappAppCallResult>
  jobStatus(jobId: string): Promise<SubappAppJobStatus | null>
  cancelJob(jobId: string): Promise<boolean>
}

export interface SubappAgentWriteRequest {
  method: SubappAppMethod
  input: unknown
  signal?: AbortSignal
}

const maxResultBytes = RESOURCE_LIMITS.subapp.toolResultBytes
const maxSchemaDepth = 16
const jobPollIntervalMs = 500
const terminalJobStates = new Set<SubappAppJobStatus["state"]>(["succeeded", "failed", "cancelled"])

const resultSize = (value: unknown): number => {
  try { return Buffer.byteLength(JSON.stringify(value), "utf8") } catch { return Number.POSITIVE_INFINITY }
}

const errorResult = (code: string, message: string, requestId?: string) => ({
  isError: true,
  output: [{ type: "text" as const, text: `[${code}] ${message}` }],
  structuredOutput: { ...(requestId === undefined ? {} : { requestId }), ok: false, code, message } as JsonValue,
})

const successResult = (requestId: string, value: JsonValue) => {
  const structuredOutput = { requestId, ok: true, value }
  if (resultSize(structuredOutput) > maxResultBytes) return errorResult("result_too_large", "应用方法返回的结果超过主对话工具上限。", requestId)
  return { output: [{ type: "text" as const, text: JSON.stringify(structuredOutput) }], structuredOutput: structuredOutput as JsonValue }
}

const schemaOptions = (schema: Record<string, unknown>): TSchemaOptions => ({
  ...(typeof schema["title"] === "string" ? { title: schema["title"] } : {}),
  ...(typeof schema["description"] === "string" ? { description: schema["description"] } : {}),
})

const enumSchema = (values: readonly unknown[], options: TSchemaOptions): TSchema | undefined => {
  const members: TSchema[] = []
  for (const value of values) {
    if (value === null) members.push(Type.Null(options))
    else if (typeof value === "string" || typeof value === "number" || typeof value === "boolean") members.push(Type.Literal(value, options))
    else return undefined
  }
  if (members.length === 0) return undefined
  return members.length === 1 ? members[0]! : Type.Union(members)
}

/** 只转换 Service 方法允许的 JSON Schema 子集；无法表达的结构不注册为工具。 */
export const toToolSchema = (schema: unknown, depth = 0): TSchema | undefined => {
  if (typeof schema !== "object" || schema === null || Array.isArray(schema) || depth > maxSchemaDepth) return undefined
  const source = schema as Record<string, unknown>
  const options = schemaOptions(source)
  const values = source["enum"]
  if (values !== undefined) return Array.isArray(values) ? enumSchema(values, options) : undefined
  const range = (key: string): Record<string, number> => typeof source[key] === "number" ? { [key]: source[key] as number } : {}
  switch (source["type"]) {
    case "object": {
      const properties = source["properties"] ?? {}
      if (typeof properties !== "object" || properties === null || Array.isArray(properties)) return undefined
      const required = Array.isArray(source["required"]) ? new Set(source["required"] as unknown[]) : new Set<unknown>()
      const converted: Record<string, TSchema> = {}
      for (const [key, value] of Object.entries(properties)) {
        const child = toToolSchema(value, depth + 1)
        if (child === undefined) return undefined
        converted[key] = required.has(key) ? child : Type.Optional(child)
      }
      const additional = source["additionalProperties"]
      if (additional !== undefined && typeof additional !== "boolean") return undefined
      return Type.Object(converted, { ...options, ...(additional === false ? { additionalProperties: false } : {}) })
    }
    case "array": {
      const items = toToolSchema(source["items"], depth + 1)
      return items === undefined ? undefined : Type.Array(items, { ...options, ...range("minItems"), ...range("maxItems") })
    }
    case "string": return Type.String({ ...options, ...range("minLength"), ...range("maxLength") })
    case "number": return Type.Number({ ...options, ...range("minimum"), ...range("maximum") })
    case "integer": return Type.Integer({ ...options, ...range("minimum"), ...range("maximum") })
    case "boolean": return Type.Boolean(options)
    case "null": return Type.Null(options)
    default: return undefined
  }
}

/** 工具名对同一安装实例稳定，模型可以在多轮对话中复用同一个名字。 */
export const agentToolName = (method: SubappAppMethod): string =>
  `app.${method.packageId}.${createHash("sha256").update(method.installationId).digest("hex").slice(0, 8)}.${method.method}`

const describe = (method: SubappAppMethod): string => {
  const effect = method.effect === "write" ? `写入${method.writeCollection === undefined ? "" : `集合 ${method.writeCollection}`}` : "只读"
  const job = method.execution === "job" ? "以应用后台任务执行。" : ""
  return `${method.displayName}（${method.packageId} · ${method.installationId} · API v${method.apiVersion}）的${effect}方法：${method.description}${job}`
}

const wait = (ms: number, signal?: AbortSignal): Promise<void> => new Promise(resolve => {
  if (aborted(signal)) { resolve(); return }
  const done = (): void => { clearTimeout(timer); signal?.removeEventListener("abort", done); resolve() }
  const timer = setTimeout(done, ms)
  signal?.addEventListener("abort", done, { once: true })
})

/** 读取取消状态；直接比较会被控制流收窄成 false。 */
const aborted = (signal?: AbortSignal): boolean => signal?.aborted === true

const createAgentTool = (method: SubappAppMethod, parameters: TSchema, deps: {
  rpc: SubappAgentToolRpc
  confirm: (request: SubappAgentWriteRequest) => Promise<boolean>
}): ToolRegistration => {
  const write = method.effect === "write"
  const queued = method.execution === "job"
  const target = { installationId: method.installationId, packageHash: method.packageHash, method: method.method, apiVersion: method.apiVersion }
  return defineTool({
    name: agentToolName(method),
    description: describe(method),
    parameters,
    structuredOutputSchema: Type.Any(),
    replay: write || queued ? "unsafe" : "safe",
    executionMode: write || queued ? "sequential" : "parallel",
    async execute(args: unknown, _api: unknown, context: Context) {
      const signal = context.abortSignal
      if (write) {
        // 逐次确认前重新核对授权；撤权后已进入上下文的工具调用同样会被拒绝。
        const current = (await deps.rpc.listMethods(method.installationId)).find(item =>
          item.method === method.method && item.apiVersion === method.apiVersion && item.packageHash === method.packageHash)
        if (current === undefined) return errorResult("denied", "主对话 Agent 未获该应用方法的授权。")
        if (!await deps.confirm({ method: current, input: args, ...(signal === undefined ? {} : { signal }) }))
          return errorResult("denied", "用户拒绝了本次写入。")
      }
      if (aborted(signal)) return errorResult("cancelled", "应用调用已取消。")
      const result = await deps.rpc.call({ ...target, input: args }, signal)
      if (!result.ok) return errorResult(result.code, result.message, result.requestId)
      const jobId = "jobId" in result ? result.jobId : undefined
      if (jobId === undefined) return successResult(result.requestId, result.value as JsonValue)
      let status = await deps.rpc.jobStatus(jobId)
      while (status !== null && !terminalJobStates.has(status.state) && !aborted(signal)) {
        await wait(jobPollIntervalMs, signal)
        status = await deps.rpc.jobStatus(jobId)
      }
      if (aborted(signal)) {
        await deps.rpc.cancelJob(jobId).catch(() => {})
        return errorResult("cancelled", "应用任务已取消。", result.requestId)
      }
      if (status === null || status.result === undefined) return errorResult("runtime_unavailable", "应用任务状态不可用。", result.requestId)
      if (!status.result.ok) return errorResult(status.result.code, status.result.message, result.requestId)
      return successResult(result.requestId, status.result.value as JsonValue)
    },
  })
}

/** 把当前已授权的公开方法转换为主对话工具；无法转换 Schema 的方法不会出现在工具列表中。 */
export const createAgentExtension = (installationId: string, methods: readonly SubappAppMethod[], deps: {
  rpc: SubappAgentToolRpc
  confirm: (request: SubappAgentWriteRequest) => Promise<boolean>
}): Extension<ToolRegistration> | undefined => {
  const tools = methods.flatMap(method => {
    const parameters = toToolSchema(method.inputSchema)
    return parameters === undefined ? [] : [createAgentTool(method, parameters, deps)]
  })
  return tools.length === 0 ? undefined : defineExtension({ name: `subapp-agent-${installationId}`, tools })
}

/** 主对话工具与授权保持同步：刷新串行执行，并以 App RPC 的当前授权为唯一来源。 */
export class SubappAgentTools {
  readonly #installed = new Map<string, Extension<ToolRegistration>>()
  #queue: Promise<void> = Promise.resolve()

  constructor(private readonly deps: {
    registry: Registry<ToolRegistration>
    rpc: SubappAgentToolRpc
    confirm: (request: SubappAgentWriteRequest) => Promise<boolean>
  }) {}

  refresh(): Promise<void> {
    const next = this.#queue.then(async () => {
      const methods = await this.deps.rpc.listMethods()
      const grouped = new Map<string, SubappAppMethod[]>()
      for (const method of methods) grouped.set(method.installationId, [...(grouped.get(method.installationId) ?? []), method])
      for (const installationId of [...this.#installed.keys()]) if (!grouped.has(installationId)) this.uninstall(installationId)
      for (const [installationId, list] of grouped) {
        const extension = createAgentExtension(installationId, list, this.deps)
        if (extension === undefined) { this.uninstall(installationId); continue }
        this.deps.registry.install(extension)
        this.#installed.set(installationId, extension)
      }
    })
    this.#queue = next.catch(error => { console.error("[subapp] 刷新主对话工具失败", error) })
    return next
  }

  uninstall(installationId: string): void {
    const extension = this.#installed.get(installationId)
    if (extension === undefined) return
    this.deps.registry.uninstall(extension)
    this.#installed.delete(installationId)
  }

  close(): void {
    for (const installationId of [...this.#installed.keys()]) this.uninstall(installationId)
  }
}
