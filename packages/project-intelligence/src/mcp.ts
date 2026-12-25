#!/usr/bin/env node
import path from "node:path"
import process from "node:process"
import { createInterface } from "node:readline"
import { assembleTaskContext, searchKnowledge } from "./context.ts"
import { createProposal } from "./proposals.ts"
import { ProjectIntelligenceStore } from "./store.ts"
import { validateProject } from "./validate.ts"

/**
 * Project Intelligence MCP Server（stdio）。
 * 只做协议适配：所有能力都调用 Core API，不在这里写业务逻辑。
 */

const rootArgIndex = process.argv.indexOf("--root")
const ROOT = path.resolve(rootArgIndex > 0 ? process.argv[rootArgIndex + 1] ?? process.cwd() : process.env.PI_PROJECT_ROOT ?? process.cwd())
const SERVER_INFO = { name: "project-intelligence", version: "0.1.0" }
const DEFAULT_PROTOCOL = "2024-11-05"

type JsonRpcRequest = {
  readonly jsonrpc?: string
  readonly id?: string | number | null
  readonly method?: string
  readonly params?: Record<string, unknown>
}

type ToolDef = {
  readonly name: string
  readonly description: string
  readonly inputSchema: Record<string, unknown>
  readonly handler: (args: Record<string, unknown>) => Promise<unknown>
}

const store = () => new ProjectIntelligenceStore(ROOT)

const projectDocs = async (ids: readonly string[]) => {
  const s = store()
  const docs = await s.listKnowledge()
  return docs.filter(doc => ids.includes(doc.meta.id)).map(doc => ({ id: doc.meta.id, title: doc.meta.title, type: doc.meta.type, status: doc.meta.status, path: doc.path, body: doc.body }))
}

const tools: readonly ToolDef[] = [
  {
    name: "get_project_overview",
    description: "获取项目画像与全局认知：项目概述、技术栈、整体架构、目录地图。",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
    async handler() {
      const manifest = await store().readManifest()
      return { project: manifest.project, modules: manifest.modules, documents: await projectDocs(["project-overview", "project-tech-stack", "project-architecture", "project-directory-map"]) }
    },
  },
  {
    name: "get_project_architecture",
    description: "获取项目整体架构、模块依赖与目录地图。",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
    async handler() {
      const manifest = await store().readManifest()
      return { modules: manifest.modules, documents: await projectDocs(["project-architecture", "project-directory-map"]) }
    },
  },
  {
    name: "get_module_context",
    description: "获取指定模块的登记信息与相关项目知识。",
    inputSchema: { type: "object", properties: { module: { type: "string", description: "模块 id，例如 core / desktop / kb。" } }, required: ["module"], additionalProperties: false },
    async handler(args) {
      const moduleId = String(args["module"] ?? "")
      const manifest = await store().readManifest()
      const module = manifest.modules.find(item => item.id === moduleId)
      if (module === undefined) throw new Error(`未找到模块：${moduleId}`)
      const docs = (await store().listKnowledge()).filter(doc => (doc.meta.related_modules ?? []).includes(moduleId))
      return { module, knowledge: docs.map(doc => ({ id: doc.meta.id, title: doc.meta.title, type: doc.meta.type, status: doc.meta.status, path: doc.path, body: doc.body })) }
    },
  },
  {
    name: "search_project_knowledge",
    description: "检索项目知识（项目、模块、规范、经验、ADR、工作流）。",
    inputSchema: {
      type: "object",
      properties: {
        query: { type: "string" },
        type: { type: "string", description: "可选类型：project / module / standard / experience / adr / workflow" },
        module: { type: "string", description: "可选模块 id" },
      },
      required: ["query"],
      additionalProperties: false,
    },
    async handler(args) {
      return await searchKnowledge(ROOT, String(args["query"] ?? ""), {
        ...(typeof args["type"] === "string" ? { type: args["type"] } : {}),
        ...(typeof args["module"] === "string" ? { module: args["module"] } : {}),
      })
    },
  },
  {
    name: "search_experiences",
    description: "检索历史开发经验（Bug、解决方案、技术陷阱）。",
    inputSchema: { type: "object", properties: { query: { type: "string" } }, required: ["query"], additionalProperties: false },
    async handler(args) {
      return await searchKnowledge(ROOT, String(args["query"] ?? ""), { type: "experience" })
    },
  },
  {
    name: "get_related_adrs",
    description: "列出架构决策（ADR）；可传 query 过滤标题/正文。",
    inputSchema: { type: "object", properties: { query: { type: "string" } }, additionalProperties: false },
    async handler(args) {
      const docs = (await store().listKnowledge()).filter(doc => doc.meta.type === "adr")
      const query = typeof args["query"] === "string" ? args["query"].trim().toLowerCase() : ""
      return docs
        .filter(doc => query === "" || `${doc.meta.title}\n${doc.body}`.toLowerCase().includes(query))
        .map(doc => ({ id: doc.meta.id, title: doc.meta.title, adr_status: doc.meta.adr_status ?? doc.meta.status, path: doc.path, body: doc.body }))
    },
  },
  {
    name: "assemble_task_context",
    description: "按任务描述组装上下文：识别模块，加载全局认知、模块知识、规范、ADR 与历史经验。",
    inputSchema: {
      type: "object",
      properties: {
        task: { type: "string" },
        type: { type: "string", description: "任务类型：feature / bugfix / refactor / ui / architecture / review" },
        budget_chars: { type: "integer", minimum: 500, maximum: 60000 },
      },
      required: ["task"],
      additionalProperties: false,
    },
    async handler(args) {
      return await assembleTaskContext(ROOT, String(args["task"] ?? ""), {
        ...(typeof args["type"] === "string" ? { type: args["type"] } : {}),
        ...(typeof args["budget_chars"] === "number" ? { budgetChars: args["budget_chars"] } : {}),
      })
    },
  },
  {
    name: "propose_knowledge_update",
    description: "创建知识变更提案（不直接落盘）。返回提案 id 与 Diff，等待人工确认后应用。",
    inputSchema: {
      type: "object",
      properties: {
        title: { type: "string" },
        summary: { type: "string" },
        changes: {
          type: "array",
          minItems: 1,
          maxItems: 20,
          items: {
            type: "object",
            properties: {
              path: { type: "string" },
              action: { type: "string", enum: ["create", "update", "delete"] },
              content: { type: "string" },
            },
            required: ["path", "action"],
            additionalProperties: false,
          },
        },
      },
      required: ["title", "changes"],
      additionalProperties: false,
    },
    async handler(args) {
      const rawChanges = Array.isArray(args["changes"]) ? args["changes"] : []
      const changes: { readonly path: string; readonly action: "create" | "update" | "delete"; readonly content?: string }[] = rawChanges.map((item, index) => {
        if (typeof item !== "object" || item === null || Array.isArray(item)) throw new Error(`changes[${index}] 无效。`)
        const record = item as Record<string, unknown>
        const action = record["action"]
        if (action !== "create" && action !== "update" && action !== "delete") throw new Error(`changes[${index}].action 无效。`)
        return {
          path: String(record["path"] ?? ""),
          action: action as "create" | "update" | "delete",
          ...(typeof record["content"] === "string" ? { content: record["content"] } : {}),
        }
      })
      return await createProposal(ROOT, {
        title: String(args["title"] ?? ""),
        ...(typeof args["summary"] === "string" ? { summary: args["summary"] } : {}),
        changes,
      })
    },
  },
  {
    name: "validate_project_knowledge",
    description: "校验项目知识：来源与关联文件是否存在、重复知识、模块登记、过期知识与 ADR 状态。",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
    async handler() {
      return await validateProject(ROOT)
    },
  },
]

const send = (payload: unknown): void => { process.stdout.write(`${JSON.stringify(payload)}\n`) }
const reply = (id: JsonRpcRequest["id"], result: unknown): void => { send({ jsonrpc: "2.0", id, result }) }
const replyError = (id: JsonRpcRequest["id"], code: number, message: string): void => { send({ jsonrpc: "2.0", id, error: { code, message } }) }

const handle = async (request: JsonRpcRequest): Promise<void> => {
  const id = request.id
  const method = request.method ?? ""
  if (id === undefined) return // notification，无需回复
  try {
    if (method === "initialize") {
      const requested = typeof request.params?.["protocolVersion"] === "string" ? request.params["protocolVersion"] : DEFAULT_PROTOCOL
      reply(id, { protocolVersion: requested, capabilities: { tools: { listChanged: false } }, serverInfo: SERVER_INFO })
      return
    }
    if (method === "ping") { reply(id, {}); return }
    if (method === "tools/list") {
      reply(id, { tools: tools.map(tool => ({ name: tool.name, description: tool.description, inputSchema: tool.inputSchema })) })
      return
    }
    if (method === "tools/call") {
      const params = request.params ?? {}
      const name = String(params["name"] ?? "")
      const tool = tools.find(item => item.name === name)
      if (tool === undefined) { replyError(id, -32602, `未知工具：${name}`); return }
      const args = typeof params["arguments"] === "object" && params["arguments"] !== null && !Array.isArray(params["arguments"])
        ? params["arguments"] as Record<string, unknown>
        : {}
      try {
        const value = await tool.handler(args)
        reply(id, { content: [{ type: "text", text: JSON.stringify(value, null, 2) }] })
      } catch (error) {
        reply(id, { content: [{ type: "text", text: error instanceof Error ? error.message : String(error) }], isError: true })
      }
      return
    }
    replyError(id, -32601, `不支持的方法：${method}`)
  } catch (error) {
    replyError(id, -32603, error instanceof Error ? error.message : String(error))
  }
}

const rl = createInterface({ input: process.stdin, crlfDelay: Infinity })
rl.on("line", line => {
  const trimmed = line.trim()
  if (trimmed === "") return
  let request: JsonRpcRequest
  try {
    request = JSON.parse(trimmed) as JsonRpcRequest
  } catch {
    replyError(null, -32700, "JSON 解析失败")
    return
  }
  void handle(request)
})
