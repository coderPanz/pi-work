import { mkdir, readFile, readdir, rename, rm, stat, writeFile } from "node:fs/promises"
import { randomUUID } from "node:crypto"
import path from "node:path"
import { parseKnowledgeDocument, parseYamlObject, serializeKnowledgeDocument } from "./frontmatter.ts"
import type { KnowledgeDoc, KnowledgeProposal, KnowledgeSummary, Manifest, ModuleEntry } from "./types.ts"

export const PI_DIR = ".project-intelligence"
export const MANIFEST_FILE = "manifest.yaml"

export class ProjectIntelligenceStore {
  readonly root: string
  readonly dir: string

  constructor(root: string) {
    this.root = path.resolve(root)
    this.dir = path.join(this.root, PI_DIR)
  }

  pathOf(relative: string): string {
    const normalized = relative.replaceAll("\\", "/")
    const target = path.resolve(this.root, normalized)
    const prefix = `${this.root}${path.sep}`
    if (target !== this.root && !target.startsWith(prefix)) throw new Error(`路径越出项目根目录：${relative}`)
    return target
  }

  async exists(relative: string): Promise<boolean> {
    try {
      await stat(this.pathOf(relative))
      return true
    } catch {
      return false
    }
  }

  async readText(relative: string): Promise<string> {
    return await readFile(this.pathOf(relative), "utf8")
  }

  async writeText(relative: string, content: string): Promise<void> {
    const target = this.pathOf(relative)
    await mkdir(path.dirname(target), { recursive: true })
    const temporary = `${target}.${randomUUID()}.tmp`
    await writeFile(temporary, content, "utf8")
    await rename(temporary, target)
  }

  async remove(relative: string): Promise<void> {
    await rm(this.pathOf(relative), { recursive: true, force: true })
  }

  async readManifest(): Promise<Manifest> {
    const file = `${PI_DIR}/${MANIFEST_FILE}`
    if (!(await this.exists(file))) throw new Error(`未找到 ${file}，请先执行 pii init。`)
    const raw = parseYamlObject(await this.readText(file))
    if (raw["schema_version"] !== 1) throw new Error(`不支持的 manifest schema_version：${String(raw["schema_version"])}`)
    const project = raw["project"]
    if (typeof project !== "object" || project === null || Array.isArray(project)) throw new Error("manifest.project 无效。")
    const projectRecord = project as Record<string, unknown>
    const name = projectRecord["name"]
    if (typeof name !== "string" || name.trim() === "") throw new Error("manifest.project.name 无效。")
    const modulesRaw = raw["modules"]
    if (!Array.isArray(modulesRaw)) throw new Error("manifest.modules 必须是数组。")
    const modules: ModuleEntry[] = modulesRaw.map((item, index) => {
      if (typeof item !== "object" || item === null || Array.isArray(item)) throw new Error(`manifest.modules[${index}] 无效。`)
      const record = item as Record<string, unknown>
      const id = record["id"]
      const moduleName = record["name"]
      const modulePath = record["path"]
      const kind = record["kind"]
      if (typeof id !== "string" || typeof moduleName !== "string" || typeof modulePath !== "string") throw new Error(`manifest.modules[${index}] 缺少 id/name/path。`)
      if (kind !== "package" && kind !== "extension" && kind !== "app") throw new Error(`manifest.modules[${index}] kind 无效。`)
      const description = record["description"]
      return {
        id,
        name: moduleName,
        path: modulePath,
        kind,
        ...(typeof description === "string" ? { description } : {}),
      }
    })
    const settingsRaw = raw["settings"]
    const settings = typeof settingsRaw === "object" && settingsRaw !== null && !Array.isArray(settingsRaw)
      ? (settingsRaw as Record<string, unknown>)
      : {}
    const staleDays = settings["stale_days"]
    const budget = settings["context_budget_chars"]
    return {
      schema_version: 1,
      project: { name, ...(typeof projectRecord["description"] === "string" ? { description: projectRecord["description"] } : {}) },
      modules,
      settings: {
        stale_days: typeof staleDays === "number" && staleDays > 0 ? staleDays : 180,
        context_budget_chars: typeof budget === "number" && budget > 0 ? budget : 12000,
      },
    }
  }

  async writeManifest(manifest: Manifest): Promise<void> {
    const lines: string[] = []
    lines.push("schema_version: 1")
    lines.push("project:")
    lines.push(`  name: ${JSON.stringify(manifest.project.name)}`)
    if (manifest.project.description !== undefined) lines.push(`  description: ${JSON.stringify(manifest.project.description)}`)
    lines.push("modules:")
    if (manifest.modules.length === 0) lines.push("  []")
    for (const module of manifest.modules) {
      lines.push(`  - id: ${JSON.stringify(module.id)}`)
      lines.push(`    name: ${JSON.stringify(module.name)}`)
      lines.push(`    path: ${JSON.stringify(module.path)}`)
      lines.push(`    kind: ${JSON.stringify(module.kind)}`)
      if (module.description !== undefined) lines.push(`    description: ${JSON.stringify(module.description)}`)
    }
    lines.push("settings:")
    lines.push(`  stale_days: ${manifest.settings.stale_days}`)
    lines.push(`  context_budget_chars: ${manifest.settings.context_budget_chars}`)
    await this.writeText(`${PI_DIR}/${MANIFEST_FILE}`, `${lines.join("\n")}\n`)
  }

  async #walk(relativeDir: string, result: string[]): Promise<void> {
    const absolute = this.pathOf(relativeDir)
    let entries
    try {
      entries = await readdir(absolute, { withFileTypes: true })
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return
      throw error
    }
    for (const entry of entries) {
      if (entry.name.startsWith(".")) continue
      const child = `${relativeDir}/${entry.name}`
      if (entry.isDirectory()) await this.#walk(child, result)
      else if (entry.isFile() && entry.name.endsWith(".md")) result.push(child)
    }
  }

  async listKnowledgeFiles(): Promise<readonly string[]> {
    const result: string[] = []
    for (const folder of ["project", "standards", "modules", "decisions", "experiences", "workflows"]) {
      await this.#walk(`${PI_DIR}/${folder}`, result)
    }
    return result.sort()
  }

  async readKnowledge(relativePath: string): Promise<KnowledgeDoc> {
    const text = await this.readText(relativePath)
    const fallbackId = path.basename(relativePath, ".md")
    const parsed = parseKnowledgeDocument(text, fallbackId)
    return { meta: parsed.meta, body: parsed.body, path: relativePath.replaceAll("\\", "/") }
  }

  async writeKnowledge(relativePath: string, doc: KnowledgeDoc): Promise<void> {
    await this.writeText(relativePath, serializeKnowledgeDocument(doc.meta, doc.body))
  }

  async listKnowledge(): Promise<readonly KnowledgeDoc[]> {
    const files = await this.listKnowledgeFiles()
    const docs: KnowledgeDoc[] = []
    for (const file of files) docs.push(await this.readKnowledge(file))
    return docs
  }

  async summarizeKnowledge(): Promise<readonly KnowledgeSummary[]> {
    const docs = await this.listKnowledge()
    return docs.map(doc => ({
      id: doc.meta.id,
      title: doc.meta.title,
      type: doc.meta.type,
      status: doc.meta.status,
      path: doc.path,
      related_modules: doc.meta.related_modules ?? [],
      updated_at: doc.meta.updated_at,
      ...(doc.meta.verified_at === undefined ? {} : { verified_at: doc.meta.verified_at }),
    }))
  }

  async findKnowledge(idOrTitle: string): Promise<KnowledgeDoc | undefined> {
    const docs = await this.listKnowledge()
    return docs.find(doc => doc.meta.id === idOrTitle) ?? docs.find(doc => doc.meta.title === idOrTitle)
  }

  async listProposals(): Promise<readonly KnowledgeProposal[]> {
    const dir = `${PI_DIR}/proposals`
    let entries
    try {
      entries = await readdir(this.pathOf(dir), { withFileTypes: true })
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return []
      throw error
    }
    const proposals: KnowledgeProposal[] = []
    for (const entry of entries) {
      if (!entry.isFile() || !entry.name.endsWith(".json")) continue
      try {
        proposals.push(JSON.parse(await this.readText(`${dir}/${entry.name}`)) as KnowledgeProposal)
      } catch {
        // 损坏的提案文件不阻断列表；validate 会单独报告。
      }
    }
    return proposals.sort((a, b) => b.createdAt.localeCompare(a.createdAt))
  }
}
