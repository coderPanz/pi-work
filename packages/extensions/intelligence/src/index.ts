import { defineExtension, defineTool, type Extension, type ToolExecutionResult, type ToolRegistration } from "@earendil-works/pi-durable"
import { Type } from "typebox"
import {
  applyProposal,
  assembleTaskContext,
  createProposal,
  getProposal,
  ProjectIntelligenceStore,
  proposalDiff,
  rejectProposal,
  searchKnowledge,
  validateProject,
} from "@pi/project-intelligence"

const result = (data: unknown): ToolExecutionResult => ({ output: [{ type: "text", text: JSON.stringify(data) }] })
const failure = (error: unknown): ToolExecutionResult => ({ isError: true, output: [{ type: "text", text: error instanceof Error ? error.message : "Project Intelligence 操作失败。" }] })

export type IntelligenceExtensionOptions = {
  /** 目标项目根目录（包含 .project-intelligence 的目录）。 */
  readonly root: string
}

/** 项目智能扩展：只通过 Core API 读写项目知识，不直接操作文件。 */
export function createIntelligenceExtension(options: IntelligenceExtensionOptions): Extension<ToolRegistration> {
  const root = options.root
  const store = new ProjectIntelligenceStore(root)
  return defineExtension({
    name: "intelligence",
    sections: [{
      key: "project_intelligence",
      async render() {
        try {
          const manifest = await store.readManifest()
          return [
            `Project Intelligence 可用（项目：${manifest.project.name}）。`,
            "项目知识在 .project-intelligence/，状态 verified 才能当作事实，proposed 只是待确认推断。",
            "开发前优先调用 pi_context 组装任务上下文；检索用 pi_search / pi_module / pi_adr / pi_experience；校验用 pi_validate。",
            "发现知识缺失、过时或冲突时，用 pi_propose 生成知识变更提案（默认不直接落盘），经人工确认后再应用。",
          ].join("\n")
        } catch {
          return undefined
        }
      },
    }],
    tools: [
      defineTool({
        name: "pi_context",
        description: "按当前任务组装项目上下文：识别相关模块，加载全局认知、模块知识、规范、ADR 与历史经验。开发前优先调用。",
        parameters: Type.Object({
          task: Type.String({ description: "任务或需求描述。" }),
          type: Type.Optional(Type.String({ description: "任务类型：feature / bugfix / refactor / ui / architecture / review。" })),
          budget_chars: Type.Optional(Type.Integer({ minimum: 500, maximum: 60000 })),
        }),
        replay: "safe",
        async execute(args) {
          try {
            return result(await assembleTaskContext(root, args.task, {
              ...(args.type === undefined ? {} : { type: args.type }),
              ...(args.budget_chars === undefined ? {} : { budgetChars: args.budget_chars }),
            }))
          } catch (error) { return failure(error) }
        },
      }),
      defineTool({
        name: "pi_search",
        description: "检索项目知识（项目/模块/规范/经验/ADR）。返回 id、标题、状态、路径与摘要。",
        parameters: Type.Object({
          query: Type.String(),
          type: Type.Optional(Type.String({ description: "可选类型过滤：project / module / standard / experience / adr / workflow。" })),
          module: Type.Optional(Type.String({ description: "可选模块 id 过滤。" })),
        }),
        replay: "safe",
        async execute(args) {
          try {
            return result(await searchKnowledge(root, args.query, {
              ...(args.type === undefined ? {} : { type: args.type }),
              ...(args.module === undefined ? {} : { module: args.module }),
            }))
          } catch (error) { return failure(error) }
        },
      }),
      defineTool({
        name: "pi_module",
        description: "查看模块登记信息与相关项目知识。",
        parameters: Type.Object({ id: Type.String({ description: "模块 id，例如 core / desktop / kb。" }) }),
        replay: "safe",
        async execute(args) {
          try {
            const manifest = await store.readManifest()
            const module = manifest.modules.find(item => item.id === args.id)
            if (module === undefined) return failure(new Error(`未找到模块：${args.id}`))
            const docs = (await store.listKnowledge()).filter(doc => (doc.meta.related_modules ?? []).includes(module.id))
            return result({ module, knowledge: docs.map(doc => ({ id: doc.meta.id, title: doc.meta.title, type: doc.meta.type, status: doc.meta.status, path: doc.path, body: doc.body })) })
          } catch (error) { return failure(error) }
        },
      }),
      defineTool({
        name: "pi_adr",
        description: "列出或查看架构决策（ADR）。调整架构前先查看相关 ADR，理解当初的决策原因。",
        parameters: Type.Object({ id: Type.Optional(Type.String({ description: "可选 ADR id；不传则列出全部。" })) }),
        replay: "safe",
        async execute(args) {
          try {
            const docs = (await store.listKnowledge()).filter(doc => doc.meta.type === "adr")
            if (args.id === undefined) return result(docs.map(doc => ({ id: doc.meta.id, title: doc.meta.title, adr_status: doc.meta.adr_status ?? doc.meta.status, path: doc.path })))
            const doc = docs.find(item => item.meta.id === args.id || item.meta.title === args.id)
            if (doc === undefined) return failure(new Error(`未找到 ADR：${args.id}`))
            return result(doc)
          } catch (error) { return failure(error) }
        },
      }),
      defineTool({
        name: "pi_experience",
        description: "检索历史开发经验（Bug、解决方案、技术陷阱）。修复问题前先查是否已有已验证结论。",
        parameters: Type.Object({ query: Type.String() }),
        replay: "safe",
        async execute(args) {
          try { return result(await searchKnowledge(root, args.query, { type: "experience" })) } catch (error) { return failure(error) }
        },
      }),
      defineTool({
        name: "pi_validate",
        description: "校验项目知识一致性：来源与关联文件是否存在、重复知识、模块登记、过期知识与 ADR 状态。",
        parameters: Type.Object({}),
        replay: "safe",
        async execute() {
          try { return result(await validateProject(root)) } catch (error) { return failure(error) }
        },
      }),
      defineTool({
        name: "pi_propose",
        description: "创建知识变更提案（不直接写入知识库）。先生成提案，用户查看 Diff 并确认后再应用。",
        parameters: Type.Object({
          title: Type.String(),
          summary: Type.Optional(Type.String()),
          changes: Type.Array(Type.Object({
            path: Type.String({ description: "相对于项目根目录的 .project-intelligence/...md 路径。" }),
            action: Type.Union([Type.Literal("create"), Type.Literal("update"), Type.Literal("delete")]),
            content: Type.Optional(Type.String({ description: "create/update 时的完整新文档内容（含 YAML frontmatter）。" })),
          }), { minItems: 1, maxItems: 20 }),
        }),
        replay: "unsafe",
        executionMode: "sequential",
        async execute(args) {
          try {
            const proposal = await createProposal(root, {
              title: args.title,
              ...(args.summary === undefined ? {} : { summary: args.summary }),
              changes: args.changes.map(change => ({
                path: change.path,
                action: change.action,
                ...(change.content === undefined ? {} : { content: change.content }),
              })),
            })
            return result({ proposal, diff: proposalDiff(proposal), next: `用户确认后执行 pii apply ${proposal.id} --yes` })
          } catch (error) { return failure(error) }
        },
      }),
      defineTool({
        name: "pi_proposal",
        description: "查看知识提案详情与 Diff，或应用/拒绝已生成提案。应用前必须确认用户已审阅。",
        parameters: Type.Object({
          id: Type.String(),
          action: Type.Union([Type.Literal("show"), Type.Literal("apply"), Type.Literal("reject")]),
        }),
        replay: "unsafe",
        executionMode: "sequential",
        async execute(args) {
          try {
            if (args.action === "show") {
              const proposal = await getProposal(root, args.id)
              return result({ proposal, diff: proposalDiff(proposal) })
            }
            if (args.action === "apply") return result(await applyProposal(root, args.id))
            return result(await rejectProposal(root, args.id))
          } catch (error) { return failure(error) }
        },
      }),
    ],
  })
}
