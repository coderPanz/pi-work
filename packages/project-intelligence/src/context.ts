import { appendFile, mkdir, readFile } from "node:fs/promises"
import path from "node:path"
import { scanProject } from "./scanner.ts"
import { ProjectIntelligenceStore } from "./store.ts"
import type { ContextDocument, KnowledgeDoc, KnowledgeType, TaskContext } from "./types.ts"

export type TaskType = "feature" | "bugfix" | "refactor" | "ui" | "architecture" | "review" | "general"

const TASK_TYPE_KEYWORDS: Readonly<Record<Exclude<TaskType, "general">, readonly string[]>> = {
  feature: ["实现", "新增", "功能", "开发", "feature", "add"],
  bugfix: ["修复", "bug", "报错", "失败", "异常", "fix", "错误"],
  refactor: ["重构", "拆分", "整理", "迁移", "refactor", "cleanup"],
  ui: ["界面", "ui", "组件", "样式", "交互", "页面", "css", "设计"],
  architecture: ["架构", "设计", "adr", "决策", "方案", "依赖", "模块边界"],
  review: ["review", "评审", "审查", "代码检查", "diff"],
}

const TASK_TYPE_STANDARDS: Readonly<Record<TaskType, readonly string[]>> = {
  feature: ["coding", "review"],
  bugfix: ["coding"],
  refactor: ["coding", "review"],
  ui: ["ui-ux", "coding"],
  architecture: ["coding", "review"],
  review: ["review", "coding"],
  general: ["coding"],
}

const tokenize = (value: string): readonly string[] => {
  const lower = value.toLowerCase()
  const tokens = new Set<string>()
  for (const part of lower.split(/[^\p{L}\p{N}]+/u)) {
    if (part.length >= 2) tokens.add(part)
  }
  for (const segment of lower.match(/[\u4e00-\u9fff]{2,}/g) ?? []) {
    if (segment.length <= 6) tokens.add(segment)
    for (let index = 0; index + 1 < segment.length; index += 1) tokens.add(segment.slice(index, index + 2))
  }
  return [...tokens]
}

export function detectTaskType(task: string, explicit?: string): TaskType {
  if (explicit !== undefined && explicit !== "") {
    const normalized = explicit.toLowerCase()
    if (["feature", "bugfix", "refactor", "ui", "architecture", "review", "general"].includes(normalized)) return normalized as TaskType
    if (normalized === "bug") return "bugfix"
    if (normalized === "design") return "architecture"
  }
  const lower = task.toLowerCase()
  for (const [type, keywords] of Object.entries(TASK_TYPE_KEYWORDS) as [Exclude<TaskType, "general">, readonly string[]][]) {
    if (keywords.some(keyword => lower.includes(keyword.toLowerCase()))) return type
  }
  return "general"
}

const searchableText = (doc: KnowledgeDoc): string => [
  doc.meta.title,
  doc.meta.id,
  ...(doc.meta.tags ?? []),
  ...(doc.meta.related_modules ?? []),
  doc.body,
].join("\n").toLowerCase()

export type SearchHit = {
  readonly id: string
  readonly title: string
  readonly type: KnowledgeType
  readonly status: string
  readonly path: string
  readonly score: number
  readonly excerpt: string
}

const excerptAround = (body: string, terms: readonly string[], length = 180): string => {
  const lower = body.toLowerCase()
  let index = -1
  for (const term of terms) {
    const found = lower.indexOf(term)
    if (found >= 0 && (index < 0 || found < index)) index = found
  }
  if (index < 0) return body.replace(/\s+/g, " ").trim().slice(0, length)
  const start = Math.max(0, index - 60)
  return `${start > 0 ? "…" : ""}${body.slice(start, start + length).replace(/\s+/g, " ").trim()}${start + length < body.length ? "…" : ""}`
}

export async function searchKnowledge(root: string, query: string, options: { readonly type?: string; readonly module?: string } = {}): Promise<readonly SearchHit[]> {
  const store = new ProjectIntelligenceStore(root)
  const terms = tokenize(query)
  if (terms.length === 0) return []
  const docs = await store.listKnowledge()
  const hits: SearchHit[] = []
  for (const doc of docs) {
    if (options.type !== undefined && doc.meta.type !== options.type) continue
    if (options.module !== undefined && !(doc.meta.related_modules ?? []).includes(options.module)) continue
    const text = searchableText(doc)
    let score = 0
    const title = doc.meta.title.toLowerCase()
    for (const term of terms) {
      if (title.includes(term)) score += 5
      if (doc.meta.id.toLowerCase().includes(term)) score += 3
      if ((doc.meta.related_modules ?? []).some(module => module.toLowerCase().includes(term))) score += 3
      const count = text.split(term).length - 1
      if (count > 0) score += Math.min(count, 4)
    }
    if (score <= 0) continue
    hits.push({
      id: doc.meta.id,
      title: doc.meta.title,
      type: doc.meta.type,
      status: doc.meta.status,
      path: doc.path,
      score,
      excerpt: excerptAround(doc.body, terms),
    })
  }
  return hits.sort((a, b) => b.score - a.score || a.title.localeCompare(b.title))
}

export async function assembleTaskContext(root: string, task: string, options: { readonly type?: string; readonly budgetChars?: number; readonly json?: boolean } = {}): Promise<TaskContext> {
  const store = new ProjectIntelligenceStore(root)
  const manifest = await store.readManifest()
  const taskType = detectTaskType(task, options.type)
  const budget = options.budgetChars ?? manifest.settings.context_budget_chars
  const terms = tokenize(task)
  const lowerTask = task.toLowerCase()

  const matchedModules = manifest.modules.filter(module => {
    const candidates = [module.id, module.name, module.path, module.description ?? ""].map(value => value.toLowerCase())
    return candidates.some(value => value.length >= 2 && (lowerTask.includes(value) || terms.some(term => value.includes(term))))
  }).map(module => module.id)

  const docs = await store.listKnowledge()
  const candidates: { doc: KnowledgeDoc; reason: string; priority: number }[] = []
  const addCandidate = (doc: KnowledgeDoc, reason: string, priority: number): void => {
    if (candidates.some(item => item.doc.path === doc.path)) return
    candidates.push({ doc, reason, priority })
  }

  for (const doc of docs) {
    if (doc.meta.status === "deprecated" || doc.meta.status === "superseded") continue
    if (doc.meta.type === "project" && ["project-overview", "project-architecture", "project-tech-stack", "project-directory-map"].includes(doc.meta.id)) {
      addCandidate(doc, "项目全局认知", doc.meta.id === "project-overview" ? 100 : 80)
      continue
    }
    const docModules = doc.meta.related_modules ?? []
    if (doc.meta.type === "module" && matchedModules.some(module => docModules.includes(module))) {
      addCandidate(doc, `任务相关模块：${matchedModules.filter(module => docModules.includes(module)).join(", ")}`, 90)
      continue
    }
    const standardName = doc.meta.id.startsWith("standard-") ? doc.meta.id.slice("standard-".length) : doc.meta.id
    if (doc.meta.type === "standard" && TASK_TYPE_STANDARDS[taskType].includes(standardName)) {
      addCandidate(doc, `任务类型规范：${taskType}`, 70)
      continue
    }
    if (doc.meta.type === "adr" || doc.meta.type === "experience") {
      const text = searchableText(doc)
      const score = terms.reduce((sum, term) => sum + (text.includes(term) ? 1 : 0), 0)
      if (score > 0) addCandidate(doc, doc.meta.type === "adr" ? "相关架构决策" : "相关历史经验", 50 + score)
    }
  }

  candidates.sort((a, b) => b.priority - a.priority || a.doc.meta.title.localeCompare(b.doc.meta.title))

  const selected: ContextDocument[] = []
  let used = 0
  let truncated = false
  for (const candidate of candidates) {
    const content = `# ${candidate.doc.meta.title}\n\n状态：${candidate.doc.meta.status}｜路径：${candidate.doc.path}\n\n${candidate.doc.body.trim()}`
    if (used + content.length > budget) {
      truncated = true
      const remaining = budget - used
      if (remaining > 300) {
        selected.push({
          id: candidate.doc.meta.id,
          title: candidate.doc.meta.title,
          type: candidate.doc.meta.type,
          status: candidate.doc.meta.status,
          path: candidate.doc.path,
          reason: candidate.reason,
          content: `${content.slice(0, remaining)}\n…（已按上下文预算截断）`,
        })
        used = budget
      }
      continue
    }
    selected.push({
      id: candidate.doc.meta.id,
      title: candidate.doc.meta.title,
      type: candidate.doc.meta.type,
      status: candidate.doc.meta.status,
      path: candidate.doc.path,
      reason: candidate.reason,
      content,
    })
    used += content.length
  }

  const scan = await scanProject(root)
  const header = [
    `# 任务上下文：${task}`,
    "",
    `项目：${manifest.project.name}`,
    `任务类型：${taskType}`,
    `识别模块：${matchedModules.length > 0 ? matchedModules.join(", ") : "未匹配到已登记模块"}`,
    `当前分支：${scan.git.branch ?? "未知"}｜工作区变更：${scan.git.changedFiles.length} 个文件`,
    "",
    "## 已加载项目知识",
    ...selected.map(doc => `- [${doc.type}/${doc.status}] ${doc.title}（${doc.path}）— ${doc.reason}`),
    "",
    "## 知识内容",
    "",
    ...selected.map(doc => doc.content),
  ]
  const text = header.join("\n\n")
  const result: TaskContext = {
    task,
    taskType,
    modules: matchedModules,
    documents: selected,
    truncated,
    budgetChars: budget,
    usedChars: used,
    liveState: {
      ...(scan.git.branch === undefined ? {} : { branch: scan.git.branch }),
      changedFiles: scan.git.changedFiles,
      lastCommits: scan.git.lastCommits,
    },
    text,
  }
  // 记录最近的上下文组装，供 Dashboard 展示；日志只写本地缓存，不进入 Git，也不影响主流程。
  try {
    const cacheDir = path.join(store.dir, ".cache")
    await mkdir(cacheDir, { recursive: true })
    const entry = {
      at: new Date().toISOString(),
      task: task.slice(0, 300),
      taskType,
      modules: matchedModules,
      documents: selected.map(doc => doc.path),
      usedChars: used,
      budgetChars: budget,
      truncated,
    }
    await appendFile(path.join(cacheDir, "context-log.jsonl"), `${JSON.stringify(entry)}\n`, "utf8")
  } catch {
    // 日志失败不影响上下文组装结果。
  }
  return result
}

export type ContextLogEntry = {
  readonly at: string
  readonly task: string
  readonly taskType: string
  readonly modules: readonly string[]
  readonly documents: readonly string[]
  readonly usedChars: number
  readonly budgetChars: number
  readonly truncated: boolean
}

export async function readContextLogs(root: string, limit = 20): Promise<readonly ContextLogEntry[]> {
  const store = new ProjectIntelligenceStore(root)
  try {
    const text = await readFile(path.join(store.dir, ".cache", "context-log.jsonl"), "utf8")
    const entries: ContextLogEntry[] = []
    for (const line of text.split("\n").filter(Boolean).slice(-Math.max(1, Math.min(limit, 100)))) {
      try {
        const parsed = JSON.parse(line) as ContextLogEntry
        if (typeof parsed.at === "string" && typeof parsed.task === "string") entries.push(parsed)
      } catch {
        // 跳过损坏行。
      }
    }
    return entries.reverse()
  } catch {
    return []
  }
}
