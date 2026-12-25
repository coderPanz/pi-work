import { randomBytes } from "node:crypto"
import { parseKnowledgeDocument } from "./frontmatter.ts"
import { PI_DIR, ProjectIntelligenceStore } from "./store.ts"
import type { KnowledgeProposal } from "./types.ts"

export type ProposalInput = {
  readonly title: string
  readonly summary?: string
  readonly changes: readonly {
    readonly path: string
    readonly action: "create" | "update" | "delete"
    readonly content?: string
  }[]
}

const KNOWLEDGE_ROOTS = ["project/", "standards/", "modules/", "decisions/", "experiences/", "workflows/"]

const assertProposalPath = (relative: string): string => {
  const normalized = relative.replaceAll("\\", "/").replace(/^\.\//, "")
  if (!normalized.startsWith(`${PI_DIR}/`)) throw new Error(`提案只能修改 ${PI_DIR}/ 下的知识文件：${relative}`)
  const inside = normalized.slice(PI_DIR.length + 1)
  if (inside.startsWith("proposals/") || inside === "manifest.yaml" || inside === "README.md") {
    throw new Error(`该路径不允许通过知识提案修改：${relative}`)
  }
  if (!inside.endsWith(".md") || !KNOWLEDGE_ROOTS.some(root => inside.startsWith(root))) {
    throw new Error(`提案路径必须是知识目录下的 Markdown 文件：${relative}`)
  }
  if (normalized.includes("..")) throw new Error(`提案路径不能包含 ..：${relative}`)
  return normalized
}

const proposalId = (): string => {
  const now = new Date()
  const stamp = now.toISOString().replace(/[-:TZ.]/g, "").slice(0, 14)
  return `PROP-${stamp}-${randomBytes(2).toString("hex")}`
}

export async function createProposal(root: string, input: ProposalInput): Promise<KnowledgeProposal> {
  const store = new ProjectIntelligenceStore(root)
  if (input.title.trim() === "") throw new Error("提案标题不能为空。")
  if (input.changes.length === 0) throw new Error("提案至少包含一项知识变更。")
  const seen = new Set<string>()
  const changes: KnowledgeProposal["changes"][number][] = []
  for (const change of input.changes) {
    const relative = assertProposalPath(change.path)
    if (seen.has(relative)) throw new Error(`提案中重复修改同一文件：${relative}`)
    seen.add(relative)
    const exists = await store.exists(relative)
    if (change.action === "create") {
      if (exists) throw new Error(`create 目标已存在：${relative}`)
      if (change.content === undefined) throw new Error(`create 变更缺少 content：${relative}`)
      parseKnowledgeDocument(change.content, relative)
      changes.push({ path: relative, action: "create", after: change.content })
      continue
    }
    if (!exists) throw new Error(`${change.action} 目标不存在：${relative}`)
    const before = await store.readText(relative)
    if (change.action === "delete") {
      changes.push({ path: relative, action: "delete", before })
      continue
    }
    if (change.content === undefined) throw new Error(`update 变更缺少 content：${relative}`)
    parseKnowledgeDocument(change.content, relative)
    if (before === change.content) throw new Error(`update 内容与原文件相同：${relative}`)
    changes.push({ path: relative, action: "update", before, after: change.content })
  }
  const proposal: KnowledgeProposal = {
    id: proposalId(),
    title: input.title.trim(),
    createdAt: new Date().toISOString(),
    status: "pending",
    summary: input.summary?.trim() ?? "",
    changes,
  }
  await store.writeText(`${PI_DIR}/proposals/${proposal.id}.json`, `${JSON.stringify(proposal, null, 2)}\n`)
  return proposal
}

export async function getProposal(root: string, id: string): Promise<KnowledgeProposal> {
  const store = new ProjectIntelligenceStore(root)
  const file = `${PI_DIR}/proposals/${id}.json`
  if (!(await store.exists(file))) throw new Error(`未找到知识提案：${id}`)
  const parsed = JSON.parse(await store.readText(file)) as KnowledgeProposal
  if (parsed.id !== id || !Array.isArray(parsed.changes)) throw new Error(`知识提案文件损坏：${id}`)
  return parsed
}

const writeProposal = async (store: ProjectIntelligenceStore, proposal: KnowledgeProposal): Promise<void> => {
  await store.writeText(`${PI_DIR}/proposals/${proposal.id}.json`, `${JSON.stringify(proposal, null, 2)}\n`)
}

const splitLines = (value: string): string[] => value.split("\n")

const lcsTable = (a: readonly string[], b: readonly string[]): number[][] => {
  const table = Array.from({ length: a.length + 1 }, () => new Array<number>(b.length + 1).fill(0))
  for (let i = a.length - 1; i >= 0; i -= 1) {
    for (let j = b.length - 1; j >= 0; j -= 1) {
      table[i]![j] = a[i] === b[j] ? table[i + 1]![j + 1]! + 1 : Math.max(table[i + 1]![j]!, table[i]![j + 1]!)
    }
  }
  return table
}

/** 简单行级 diff；用于人类审阅，不追求 git 级别的上下文压缩。 */
export function lineDiff(before: string, after: string): string {
  const a = splitLines(before)
  const b = splitLines(after)
  const table = lcsTable(a, b)
  const lines: string[] = []
  let i = 0
  let j = 0
  while (i < a.length && j < b.length) {
    if (a[i] === b[j]) {
      lines.push(` ${a[i]}`)
      i += 1
      j += 1
    } else if (table[i + 1]![j]! >= table[i]![j + 1]!) {
      lines.push(`-${a[i]}`)
      i += 1
    } else {
      lines.push(`+${b[j]}`)
      j += 1
    }
  }
  while (i < a.length) { lines.push(`-${a[i]}`); i += 1 }
  while (j < b.length) { lines.push(`+${b[j]}`); j += 1 }
  return lines.join("\n")
}

export function proposalDiff(proposal: KnowledgeProposal): string {
  const parts: string[] = [`提案 ${proposal.id}：${proposal.title}`, `状态：${proposal.status}`, ""]
  if (proposal.summary !== "") parts.push(`摘要：${proposal.summary}`, "")
  for (const change of proposal.changes) {
    parts.push(`### ${change.action.toUpperCase()} ${change.path}`)
    if (change.action === "create") parts.push(lineDiff("", change.after ?? ""))
    else if (change.action === "delete") parts.push(lineDiff(change.before ?? "", ""))
    else parts.push(lineDiff(change.before ?? "", change.after ?? ""))
    parts.push("")
  }
  return parts.join("\n")
}

export async function applyProposal(root: string, id: string): Promise<KnowledgeProposal> {
  const store = new ProjectIntelligenceStore(root)
  const proposal = await getProposal(root, id)
  if (proposal.status !== "pending") throw new Error(`提案状态为 ${proposal.status}，不能重复应用。`)

  // 先全量检查冲突，再写入；任何一项失败都不改动知识库。
  for (const change of proposal.changes) {
    const exists = await store.exists(change.path)
    if (change.action === "create") {
      if (exists) throw new Error(`应用失败：目标已存在 ${change.path}`)
    } else if (!exists) {
      throw new Error(`应用失败：目标不存在 ${change.path}`)
    } else {
      const current = await store.readText(change.path)
      if (current !== (change.before ?? "")) throw new Error(`应用失败：${change.path} 在提案生成后已被修改，请重新生成提案。`)
    }
  }

  for (const change of proposal.changes) {
    if (change.action === "delete") await store.remove(change.path)
    else await store.writeText(change.path, change.after ?? "")
  }
  const applied: KnowledgeProposal = { ...proposal, status: "applied" }
  await writeProposal(store, applied)
  return applied
}

export async function rejectProposal(root: string, id: string): Promise<KnowledgeProposal> {
  const store = new ProjectIntelligenceStore(root)
  const proposal = await getProposal(root, id)
  if (proposal.status !== "pending") throw new Error(`提案状态为 ${proposal.status}，不能拒绝。`)
  const rejected: KnowledgeProposal = { ...proposal, status: "rejected" }
  await writeProposal(store, rejected)
  return rejected
}

export async function rollbackProposal(root: string, id: string): Promise<KnowledgeProposal> {
  const store = new ProjectIntelligenceStore(root)
  const proposal = await getProposal(root, id)
  if (proposal.status !== "applied") throw new Error(`只有 applied 提案可以回滚，当前状态：${proposal.status}`)
  for (const change of proposal.changes) {
    const exists = await store.exists(change.path)
    if (change.action === "create") {
      if (exists) await store.remove(change.path)
    } else {
      if (!exists) throw new Error(`回滚失败：${change.path} 不存在，无法恢复原内容。`)
      const current = await store.readText(change.path)
      if (current !== (change.after ?? "")) throw new Error(`回滚失败：${change.path} 在应用后又被修改，请手动处理。`)
      await store.writeText(change.path, change.before ?? "")
    }
  }
  const rolledBack: KnowledgeProposal = { ...proposal, status: "rolled_back" }
  await writeProposal(store, rolledBack)
  return rolledBack
}
