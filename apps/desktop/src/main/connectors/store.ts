import { randomUUID } from "node:crypto"
import { appendFile, mkdir, readFile, rename, unlink, writeFile } from "node:fs/promises"
import path from "node:path"

import type { ConnectorAuditRecord, ConnectorDefinition, ConnectorGrant } from "@pi/shared-types"

import { validateJsonSchema } from "../subapps/service-schema.ts"

const connectorIdPattern = /^[a-z][a-z0-9-]{0,63}$/
const toolNamePattern = /^[a-z][a-z0-9_]{0,63}$/
const placeholderPattern = /\{\{\s*([a-zA-Z0-9_]+)\s*\}\}/g

export class ConnectorError extends Error {
  readonly code: string
  constructor(code: string, message: string) { super(message); this.name = "ConnectorError"; this.code = code }
}

export function validateConnectorDefinition(value: unknown, options: { draftId?: string } = {}): ConnectorDefinition {
  if (typeof value !== "object" || value === null || Array.isArray(value)) throw new ConnectorError("invalid_definition", "连接器定义必须是 JSON 对象。")
  const input = value as Record<string, unknown>
  const id = typeof input["id"] === "string" && input["id"].length > 0 ? input["id"] : options.draftId
  if (typeof id !== "string" || !connectorIdPattern.test(id)) throw new ConnectorError("invalid_definition", "连接器 ID 必须是小写字母开头的短横线标识。")
  const name = typeof input["name"] === "string" ? input["name"].trim() : ""
  if (name.length === 0 || name.length > 80) throw new ConnectorError("invalid_definition", "连接器名称须为 1 到 80 个字符。")
  const description = typeof input["description"] === "string" ? input["description"].trim() : ""
  if (description.length > 500) throw new ConnectorError("invalid_definition", "连接器描述过长。")
  if (input["runtime"] !== "local-cli") throw new ConnectorError("invalid_definition", "第一版仅支持 local-cli 连接器。")
  const executable = typeof input["executable"] === "string" ? input["executable"].trim() : ""
  if (executable.length === 0 || executable.length > 2048 || executable.includes("\0") || executable.includes("\n")) throw new ConnectorError("invalid_definition", "连接器执行入口无效。")
  const icon = input["icon"]
  if (icon !== undefined && (typeof icon !== "string" || icon.length > 70_000 || !/^data:image\/(?:png|jpeg|webp|gif|svg\+xml);base64,/.test(icon))) throw new ConnectorError("invalid_definition", "连接器图标必须是有限的图片 data URL。")
  if (!Array.isArray(input["tools"]) || input["tools"].length === 0 || input["tools"].length > 32) throw new ConnectorError("invalid_definition", "连接器工具须为 1 至 32 个。")
  const seen = new Set<string>()
  const tools = input["tools"].map((raw): ConnectorDefinition["tools"][number] => {
    if (typeof raw !== "object" || raw === null || Array.isArray(raw)) throw new ConnectorError("invalid_definition", "连接器工具定义无效。")
    const tool = raw as Record<string, unknown>
    const toolName = typeof tool["name"] === "string" ? tool["name"] : ""
    if (!toolNamePattern.test(toolName) || seen.has(toolName)) throw new ConnectorError("invalid_definition", "连接器工具名称无效或重复。")
    seen.add(toolName)
    const toolDescription = typeof tool["description"] === "string" ? tool["description"].trim() : ""
    if (toolDescription.length === 0 || toolDescription.length > 1000) throw new ConnectorError("invalid_definition", `工具 ${toolName} 缺少有效描述。`)
    const parameters = tool["parameters"]
    try { validateJsonSchema(parameters) } catch { throw new ConnectorError("invalid_definition", `工具 ${toolName} 的参数 Schema 无效或包含不支持的约束。`) }
    const schema = parameters as Record<string, unknown>
    if (schema["type"] !== "object") throw new ConnectorError("invalid_definition", `工具 ${toolName} 的参数 Schema 必须是 object。`)
    const effect = tool["effect"]
    if (effect !== "read" && effect !== "write") throw new ConnectorError("invalid_definition", `工具 ${toolName} 必须声明 read 或 write 权限。`)
    if (!Array.isArray(tool["args"]) || tool["args"].length > 64 || tool["args"].some(item => typeof item !== "string" || item.length > 4096 || item.includes("\0"))) throw new ConnectorError("invalid_definition", `工具 ${toolName} 的参数模板无效。`)
    const args = tool["args"] as string[]
    const properties = (schema["properties"] ?? {}) as Record<string, unknown>
    for (const arg of args) {
      for (const match of arg.matchAll(placeholderPattern)) {
        if (!Object.hasOwn(properties, match[1]!)) throw new ConnectorError("invalid_definition", `工具 ${toolName} 的参数模板引用了未声明字段 ${match[1]}。`)
      }
    }
    const timeoutMs = tool["timeoutMs"]
    if (timeoutMs !== undefined && (typeof timeoutMs !== "number" || !Number.isInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 60_000)) throw new ConnectorError("invalid_definition", `工具 ${toolName} 超时必须在 1 至 60000 毫秒之间。`)
    const maxResultBytes = tool["maxResultBytes"]
    if (maxResultBytes !== undefined && (typeof maxResultBytes !== "number" || !Number.isInteger(maxResultBytes) || maxResultBytes < 1 || maxResultBytes > 4 * 1024 * 1024)) throw new ConnectorError("invalid_definition", `工具 ${toolName} 结果上限无效。`)
    return { name: toolName, description: toolDescription, parameters: structuredClone(schema), effect, args: [...args], ...(timeoutMs === undefined ? {} : { timeoutMs }), ...(maxResultBytes === undefined ? {} : { maxResultBytes }) }
  })
  const now = Date.now()
  return {
    id, name, description, runtime: "local-cli", executable, ...(typeof icon === "string" ? { icon } : {}), tools,
    status: input["status"] === "active" || input["status"] === "disabled" ? input["status"] : "draft",
    createdAt: typeof input["createdAt"] === "number" ? input["createdAt"] : now,
    updatedAt: typeof input["updatedAt"] === "number" ? input["updatedAt"] : now,
  }
}

export class ConnectorStore {
  readonly #root: string
  readonly #file: string
  readonly #grantsFile: string
  readonly #auditFile: string

  constructor(dataRoot: string) {
    this.#root = path.join(path.resolve(dataRoot), "connectors")
    this.#file = path.join(this.#root, "connectors.json")
    this.#grantsFile = path.join(this.#root, "grants.json")
    this.#auditFile = path.join(this.#root, "audit.jsonl")
  }

  async list(): Promise<readonly ConnectorDefinition[]> {
    const raw = await readFile(this.#file, "utf8").then(value => JSON.parse(value) as unknown).catch((error: NodeJS.ErrnoException) => {
      if (error.code === "ENOENT") return []
      throw error
    })
    if (!Array.isArray(raw)) throw new ConnectorError("store_corrupted", "连接器定义存储损坏。")
    return raw.flatMap(item => {
      try { return [validateConnectorDefinition(item)] } catch { return [] }
    })
  }

  async saveAll(connectors: readonly ConnectorDefinition[]): Promise<void> {
    await this.#writeAtomically(this.#file, connectors)
  }

  async get(id: string): Promise<ConnectorDefinition | undefined> {
    return (await this.list()).find(connector => connector.id === id)
  }

  async listGrants(): Promise<readonly ConnectorGrant[]> {
    const raw = await readFile(this.#grantsFile, "utf8").then(value => JSON.parse(value) as unknown).catch((error: NodeJS.ErrnoException) => {
      if (error.code === "ENOENT") return []
      throw error
    })
    if (!Array.isArray(raw)) return []
    return raw.filter((item): item is ConnectorGrant => typeof item === "object" && item !== null && !Array.isArray(item) && typeof (item as ConnectorGrant).installationId === "string" && typeof (item as ConnectorGrant).connectorId === "string" && Array.isArray((item as ConnectorGrant).tools))
  }

  async saveGrants(grants: readonly ConnectorGrant[]): Promise<void> {
    await this.#writeAtomically(this.#grantsFile, grants)
  }

  async #writeAtomically(file: string, value: unknown): Promise<void> {
    await mkdir(this.#root, { recursive: true })
    const temporary = `${file}.${randomUUID()}.tmp`
    try {
      await writeFile(temporary, `${JSON.stringify(value, null, 2)}\n`, { encoding: "utf8", mode: 0o600, flag: "wx" })
      await rename(temporary, file)
    } finally {
      await unlink(temporary).catch(() => {})
    }
  }

  async appendAudit(record: ConnectorAuditRecord): Promise<void> {
    await mkdir(this.#root, { recursive: true })
    await appendFile(this.#auditFile, `${JSON.stringify(record)}\n`, "utf8")
  }

  async audit(limit = 100): Promise<readonly ConnectorAuditRecord[]> {
    const raw = await readFile(this.#auditFile, "utf8").catch((error: NodeJS.ErrnoException) => {
      if (error.code === "ENOENT") return ""
      throw error
    })
    return raw.split(/\r?\n/).filter(Boolean).slice(-Math.min(Math.max(limit, 1), 500)).reverse().flatMap(line => {
      try { return [JSON.parse(line) as ConnectorAuditRecord] } catch { return [] }
    })
  }
}
