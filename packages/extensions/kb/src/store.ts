import { createHash, randomUUID } from "node:crypto"
import { constants } from "node:fs"
import { mkdir, open, readFile, readdir, realpath, rename, unlink, writeFile } from "node:fs/promises"
import path from "node:path"

const MAX_SOURCE_BYTES = 1024 * 1024
const MAX_PAGE_BYTES = 128 * 1024
const MAX_FILES = 2000
const MAX_VERSIONS = 1024
const MAX_SCAN_BYTES = 64 * 1024 * 1024
const HASH = /^[a-f0-9]{64}$/
const ID = /^[a-f0-9]{32}$/
const HEADER = "<!-- pi-kb:"

type Source = {
  id: string
  path: string
  title: string
  hash: string
  updatedAt: string
  removed: boolean
  versions: string[]
}
export type Citation = { sourceId: string; hash: string; startLine?: number; endLine?: number }
type Page = { id: string; title: string; citations: Citation[]; updatedAt: string; content: string }
export type UserDocument = { id: string; title: string; updatedAt: string; revision: string; content: string; folderId?: string }
export type KnowledgeFolder = { id: string; name: string }
const DOCUMENT_HEADER = "<!-- pi-kb-document:"
export type SearchResult = { kind: "source" | "wiki" | "document"; id: string; title: string; line: number; excerpt: string; stale: boolean; citations: Citation[]; folderId?: string }

function hash(value: string | Buffer): string { return createHash("sha256").update(value).digest("hex") }
function inside(root: string, target: string): boolean {
  const relative = path.relative(root, target)
  return relative !== ".." && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative)
}
function validId(id: string): void { if (!ID.test(id)) throw new Error("无效的知识库 ID。") }
function validHash(value: string): void { if (!HASH.test(value)) throw new Error("无效的资料版本。") }
function checkAbort(signal?: AbortSignal): void { signal?.throwIfAborted() }
function validateLines(citation: Citation): void {
  const { startLine, endLine } = citation
  if (startLine !== undefined && (!Number.isSafeInteger(startLine) || startLine < 1)) throw new Error("来源起始行无效。")
  if (endLine !== undefined && (startLine === undefined || !Number.isSafeInteger(endLine) || endLine < startLine)) throw new Error("来源结束行无效。")
}
async function atomicWrite(file: string, content: string | Buffer): Promise<void> {
  const temporary = `${file}.${randomUUID()}.tmp`
  try {
    await writeFile(temporary, content, { flag: "wx", mode: 0o600 })
    await rename(temporary, file)
  } finally { await unlink(temporary).catch(() => {}) }
}
async function files(dir: string, extension: string): Promise<string[]> {
  try {
    const entries = await readdir(dir, { withFileTypes: true })
    const matches = entries.filter(entry => entry.isFile() && entry.name.endsWith(extension)).map(entry => entry.name).sort()
    if (matches.length > MAX_FILES) throw new Error(`知识库超过 ${MAX_FILES} 条上限，请缩小资料范围。`)
    return matches
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return []
    throw error
  }
}
function readSourceJson(text: string): Source {
  const source = JSON.parse(text) as Source
  validId(source.id); validHash(source.hash)
  if (typeof source.title !== "string" || typeof source.path !== "string" || typeof source.updatedAt !== "string" || typeof source.removed !== "boolean" || !Array.isArray(source.versions) || source.versions.length > MAX_VERSIONS || !source.versions.includes(source.hash)) throw new Error("知识资料元数据损坏。")
  for (const version of source.versions) validHash(version)
  return source
}
function readPage(text: string): Page {
  const end = text.indexOf(" -->\n")
  if (!text.startsWith(HEADER) || end < 0) throw new Error("Wiki 页面元数据损坏。")
  const meta = JSON.parse(text.slice(HEADER.length, end)) as Omit<Page, "content">
  validId(meta.id)
  if (typeof meta.title !== "string" || typeof meta.updatedAt !== "string" || !Array.isArray(meta.citations) || meta.citations.length === 0 || meta.citations.length > 32) throw new Error("Wiki 页面来源无效。")
  for (const citation of meta.citations) { validId(citation.sourceId); validHash(citation.hash); validateLines(citation) }
  return { ...meta, content: text.slice(end + 5) }
}

function readDocument(text: string): UserDocument {
  const end = text.indexOf(" -->\n")
  if (!text.startsWith(DOCUMENT_HEADER) || end < 0) throw new Error("文档元数据损坏。")
  const meta = JSON.parse(text.slice(DOCUMENT_HEADER.length, end)) as Omit<UserDocument, "content">
  validId(meta.id)
  if (typeof meta.title !== "string" || typeof meta.updatedAt !== "string" || typeof meta.revision !== "string" || !ID.test(meta.revision)) throw new Error("文档元数据损坏。")
  if (meta.folderId !== undefined) validId(meta.folderId)
  return { ...meta, content: text.slice(end + 5) }
}

/** 主对话与 CLI 共用本地知识库；原文快照不覆盖，页面引用具体版本。 */
export class KnowledgeStore {
  readonly root: string
  readonly workspace: string
  private writes: Promise<void> = Promise.resolve()
  constructor(options: { root: string; workspace: string }) {
    this.root = path.resolve(options.root)
    this.workspace = path.resolve(options.workspace)
  }
  private async serial<T>(fn: () => Promise<T>): Promise<T> {
    const previous = this.writes
    let release!: () => void
    this.writes = new Promise<void>(resolve => { release = resolve })
    await previous
    try { return await fn() } finally { release() }
  }
  private async initialize(): Promise<void> {
    await Promise.all(["raw", "sources", "wiki", "documents", "folders"].map(dir => mkdir(path.join(this.root, dir), { recursive: true, mode: 0o700 })))
  }
  private sourceFile(id: string): string { validId(id); return path.join(this.root, "sources", `${id}.json`) }
  private pageFile(id: string): string { validId(id); return path.join(this.root, "wiki", `${id}.md`) }
  private documentFile(id: string): string { validId(id); return path.join(this.root, "documents", `${id}.md`) }
  private folderFile(id: string): string { validId(id); return path.join(this.root, "folders", `${id}.json`) }
  private rawFile(digest: string): string { validHash(digest); return path.join(this.root, "raw", `${digest}.txt`) }
  async source(id: string): Promise<Source> {
    const source = readSourceJson(await readFile(this.sourceFile(id), "utf8"))
    if (source.id !== id) throw new Error("资料 ID 与元数据不一致。")
    return source
  }
  async page(id: string): Promise<Page> {
    const page = readPage(await readFile(this.pageFile(id), "utf8"))
    if (page.id !== id) throw new Error("页面 ID 与元数据不一致。")
    return page
  }
  async document(id: string): Promise<UserDocument> {
    const document = readDocument(await readFile(this.documentFile(id), "utf8"))
    if (document.id !== id) throw new Error("文档 ID 与元数据不一致。")
    return document
  }
  async folders(): Promise<KnowledgeFolder[]> {
    const result: KnowledgeFolder[] = []
    for (const filename of await files(path.join(this.root, "folders"), ".json")) {
      const id = filename.slice(0, -5)
      validId(id)
      const value = JSON.parse(await readFile(this.folderFile(id), "utf8")) as KnowledgeFolder
      if (value.id !== id || typeof value.name !== "string" || !value.name.trim()) throw new Error("文件夹元数据损坏。")
      result.push(value)
    }
    return result.sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id))
  }
  async createFolder(name: string): Promise<KnowledgeFolder> {
    return this.serial(async () => {
      const title = name.trim()
      if (!title || title.length > 100 || /[\r\n]/.test(title)) throw new Error("文件夹名称须为 1–100 字的单行文本。")
      const existing = await this.folders()
      if (existing.length >= MAX_FILES) throw new Error("文件夹数量已达上限。")
      if (existing.some(folder => folder.name.normalize("NFC") === title.normalize("NFC"))) throw new Error("文件夹名称已存在。")
      const folder = { id: randomUUID().replaceAll("-", ""), name: title }
      await this.initialize()
      await atomicWrite(this.folderFile(folder.id), JSON.stringify(folder))
      return folder
    })
  }
  async saveDocument(input: { id?: string; revision?: string; title: string; content: string; folderId?: string | null }): Promise<UserDocument> {
    return this.serial(async () => {
      const title = input.title.trim()
      if (!title || title.length > 200 || /[\r\n]/.test(title)) throw new Error("文档标题须为 1–200 字的单行文本。")
      if (!input.content.trim() || Buffer.byteLength(input.content) > MAX_PAGE_BYTES) throw new Error("文档正文不能为空或超过 128 KiB。")
      let previous: UserDocument | undefined
      if (input.id !== undefined) {
        previous = await this.document(input.id)
        if (!input.revision || previous.revision !== input.revision) throw new Error("文档已被其他操作修改，请重新打开后再保存。")
      } else {
        if (input.revision !== undefined) throw new Error("新文档不能指定版本。")
        if ((await files(path.join(this.root, "documents"), ".md")).length >= MAX_FILES) throw new Error(`文档数量已达到 ${MAX_FILES} 条上限。`)
      }
      const folderId = input.folderId === undefined ? previous?.folderId : input.folderId ?? undefined
      if (folderId !== undefined && !(await this.folders()).some(folder => folder.id === folderId)) throw new Error("文件夹不存在，请重新选择。")
      const document: UserDocument = { id: input.id ?? randomUUID().replaceAll("-", ""), title, content: input.content, updatedAt: new Date().toISOString(), revision: randomUUID().replaceAll("-", ""), ...(folderId === undefined ? {} : { folderId }) }
      const { content, ...meta } = document
      await this.initialize()
      await atomicWrite(this.documentFile(document.id), `${DOCUMENT_HEADER}${JSON.stringify(meta)} -->\n${content}`)
      return document
    })
  }
  async deleteDocument(id: string, revision: string): Promise<void> {
    await this.serial(async () => {
      const previous = await this.document(id)
      if (previous.revision !== revision) throw new Error("文档已被其他操作修改，请重新打开后再删除。")
      await unlink(this.documentFile(id))
    })
  }
  private async raw(digest: string): Promise<string> {
    const bytes = await readFile(this.rawFile(digest))
    if (bytes.length > MAX_SOURCE_BYTES || hash(bytes) !== digest) throw new Error(`原文快照 ${digest} 损坏。`)
    return bytes.toString("utf8")
  }
  async ingest(requested: string, signal?: AbortSignal): Promise<{ source: Source; changed: boolean }> {
    return this.serial(async () => {
      checkAbort(signal)
      const target = path.resolve(this.workspace, requested)
      if (!inside(this.workspace, target)) throw new Error("只支持导入工作区内的文件。")
      const workspace = await realpath(this.workspace)
      const resolved = await realpath(target)
      if (!inside(workspace, resolved)) throw new Error("文件的真实路径不在工作区内。")
      const file = await open(resolved, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0))
      let bytes: Buffer
      try {
        const info = await file.stat()
        if (!info.isFile() || info.size > MAX_SOURCE_BYTES) throw new Error("仅支持不超过 1 MiB 的普通文本文件。")
        const buffer = Buffer.allocUnsafe(MAX_SOURCE_BYTES + 1)
        let length = 0
        while (length < buffer.length) {
          checkAbort(signal)
          const chunk = await file.read(buffer, length, buffer.length - length, length)
          if (chunk.bytesRead === 0) break
          length += chunk.bytesRead
        }
        const after = await file.stat()
        if (length > MAX_SOURCE_BYTES) throw new Error("资料超过 1 MiB 上限。")
        if (info.size !== after.size || info.mtimeMs !== after.mtimeMs || length !== after.size) throw new Error("资料读取期间发生变化，请重试。")
        bytes = buffer.subarray(0, length)
      } finally { await file.close() }
      if (bytes.includes(0)) throw new Error("暂不支持二进制文件，请先转换为 UTF-8 文本。")
      try { new TextDecoder("utf-8", { fatal: true }).decode(bytes) } catch { throw new Error("资料必须是 UTF-8 文本。") }
      checkAbort(signal)
      const relative = path.relative(workspace, resolved).split(path.sep).join("/")
      const id = hash(relative).slice(0, 32)
      const digest = hash(bytes)
      let previous: Source | undefined
      try { previous = await this.source(id) } catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error }
      if (previous !== undefined && previous.path !== relative) throw new Error("资料 ID 冲突。")
      if (previous?.hash === digest && !previous.removed) { await this.raw(digest); return { source: previous, changed: false } }
      if (previous !== undefined && !previous.versions.includes(digest) && previous.versions.length >= MAX_VERSIONS) throw new Error("该资料的历史版本已达到上限。")
      await this.initialize()
      // 原文使用原子替换：崩溃不会留下以正确 hash 命名的半截文件。
      await atomicWrite(this.rawFile(digest), bytes)
      checkAbort(signal)
      const source: Source = { id, path: relative, title: path.basename(resolved), hash: digest, updatedAt: new Date().toISOString(), removed: false, versions: [...new Set([...(previous?.versions ?? []), digest])] }
      await atomicWrite(this.sourceFile(id), JSON.stringify(source))
      return { source, changed: true }
    })
  }
  async forget(id: string, signal?: AbortSignal): Promise<void> {
    await this.serial(async () => {
      checkAbort(signal)
      const source = await this.source(id)
      checkAbort(signal)
      if (!source.removed) await atomicWrite(this.sourceFile(id), JSON.stringify({ ...source, removed: true, updatedAt: new Date().toISOString() }))
    })
  }
  async writePage(input: { title: string; content: string; citations: Citation[] }, signal?: AbortSignal): Promise<Page> {
    return this.serial(async () => {
      checkAbort(signal)
      const title = input.title.trim()
      if (!title || title.length > 200 || /[\r\n]/.test(title)) throw new Error("页面标题须为 1–200 字的单行文本。")
      if (!input.content.trim() || Buffer.byteLength(input.content) > MAX_PAGE_BYTES) throw new Error("页面内容不能为空或超过 128 KiB。")
      if (input.citations.length === 0 || input.citations.length > 32) throw new Error("每个 Wiki 页面必须引用 1–32 个资料版本。")
      for (const citation of input.citations) {
        const source = await this.source(citation.sourceId)
        if (source.removed || source.hash !== citation.hash) throw new Error(`资料 ${citation.sourceId} 已移除或版本已变更，请重新读取。`)
        validateLines(citation)
        const raw = await this.raw(source.hash)
        if (citation.startLine !== undefined) {
          const count = raw.split("\n").length
          if ((citation.endLine ?? citation.startLine) > count) throw new Error(`资料 ${citation.sourceId} 的引用行号超出原文。`)
        }
      }
      const id = hash(title.normalize("NFC")).slice(0, 32)
      const page: Page = { id, title, citations: input.citations, updatedAt: new Date().toISOString(), content: input.content }
      const { content, ...meta } = page
      await this.initialize()
      checkAbort(signal)
      await atomicWrite(this.pageFile(id), `${HEADER}${JSON.stringify(meta)} -->\n${content}`)
      return page
    })
  }
  async isStale(citations: Citation[]): Promise<boolean> {
    for (const citation of citations) {
      try {
        const source = await this.source(citation.sourceId)
        if (source.removed || source.hash !== citation.hash) return true
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ENOENT") return true
        throw error
      }
    }
    return false
  }
  async readSource(id: string, digest?: string): Promise<{ source: Source; hash: string; content: string }> {
    const source = await this.source(id)
    if (source.removed && digest === undefined) throw new Error("资料已从知识库移除。")
    const version = digest ?? source.hash
    if (!source.versions.includes(version)) throw new Error("该版本不属于此资料。")
    return { source, hash: version, content: await this.raw(version) }
  }
  async list(offset = 0, signal?: AbortSignal): Promise<{ items: Array<{ kind: "source" | "wiki" | "document"; id: string; title: string; stale: boolean; updatedAt?: string; folderId?: string }>; nextOffset: number | null }> {
    const items: Array<{ kind: "source" | "wiki" | "document"; id: string; title: string; stale: boolean; updatedAt?: string; folderId?: string }> = []
    for (const filename of await files(path.join(this.root, "sources"), ".json")) {
      checkAbort(signal)
      const source = await this.source(filename.slice(0, -5))
      if (!source.removed) items.push({ kind: "source", id: source.id, title: source.title, stale: false })
    }
    for (const filename of await files(path.join(this.root, "wiki"), ".md")) {
      checkAbort(signal)
      const page = await this.page(filename.slice(0, -3))
      items.push({ kind: "wiki", id: page.id, title: page.title, stale: await this.isStale(page.citations) })
    }
    for (const filename of await files(path.join(this.root, "documents"), ".md")) {
      checkAbort(signal)
      const document = await this.document(filename.slice(0, -3))
      items.push({ kind: "document", id: document.id, title: document.title, stale: false, updatedAt: document.updatedAt, ...(document.folderId === undefined ? {} : { folderId: document.folderId }) })
    }
    items.sort((a, b) => a.kind.localeCompare(b.kind) || (a.kind === "document" && b.kind === "document" ? (b.updatedAt ?? "").localeCompare(a.updatedAt ?? "") : 0) || a.title.localeCompare(b.title) || a.id.localeCompare(b.id))
    const start = Math.max(0, Math.floor(offset))
    return { items: items.slice(start, start + 100), nextOffset: start + 100 < items.length ? start + 100 : null }
  }
  async lint(signal?: AbortSignal): Promise<{ stalePages: string[]; brokenLinks: Array<{ page: string; target: string }>; missingSnapshots: string[]; corruptSnapshots: string[]; truncated: boolean }> {
    const pages: Page[] = []
    const stalePages: string[] = []
    const brokenLinks: Array<{ page: string; target: string }> = []
    const missingSnapshots: string[] = []
    const corruptSnapshots: string[] = []
    let checked = 0
    let checkedBytes = 0
    let truncated = false
    for (const filename of await files(path.join(this.root, "wiki"), ".md")) {
      checkAbort(signal)
      const page = await this.page(filename.slice(0, -3))
      pages.push(page)
      if (await this.isStale(page.citations)) stalePages.push(page.id)
    }
    const titles = new Set(pages.map(page => page.title.normalize("NFC")))
    for (const page of pages) {
      for (const match of page.content.matchAll(/\[\[([^\]\n]{1,200})\]\]/gu)) {
        const target = (match[1] ?? "").split("|")[0]?.trim() ?? ""
        if (target && !titles.has(target.normalize("NFC"))) brokenLinks.push({ page: page.id, target })
      }
    }
    for (const filename of await files(path.join(this.root, "sources"), ".json")) {
      checkAbort(signal)
      const source = await this.source(filename.slice(0, -5))
      for (const version of source.versions) {
        checkAbort(signal)
        if (checked >= MAX_FILES) { truncated = true; break }
        checked += 1
        try {
          const content = await this.raw(version)
          checkedBytes += Buffer.byteLength(content)
          if (checkedBytes > MAX_SCAN_BYTES) { truncated = true; break }
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code === "ENOENT") missingSnapshots.push(`${source.id}:${version}`)
          else if (error instanceof Error && error.message.includes("损坏")) corruptSnapshots.push(`${source.id}:${version}`)
          else throw error
        }
      }
      if (truncated) break
    }
    return { stalePages, brokenLinks, missingSnapshots, corruptSnapshots, truncated }
  }
  async search(query: string, signal?: AbortSignal): Promise<{ results: SearchResult[]; truncated: boolean }> {
    const terms = query.trim().toLocaleLowerCase().split(/\s+/u).filter(Boolean)
    if (!terms.length || query.length > 200) throw new Error("请输入不超过 200 字的查询。")
    const result: Array<SearchResult & { score: number }> = []
    let scannedBytes = 0
    let truncated = false
    const scan = (kind: "source" | "wiki" | "document", id: string, title: string, text: string, stale: boolean, citations: Citation[], folderId?: string): void => {
      const lower = `${title}\n${text}`.toLocaleLowerCase()
      if (!terms.every(term => lower.includes(term))) return
      const lines = text.split("\n")
      const index = Math.max(0, lines.findIndex(line => terms.some(term => line.toLocaleLowerCase().includes(term))))
      const score = terms.reduce((sum, term) => sum + (title.toLocaleLowerCase().includes(term) ? 5 : 1), 0) + (kind === "wiki" && !stale ? 2 : 0)
      result.push({ kind, id, title, line: index + 1, excerpt: (lines[index] ?? "").slice(0, 240), stale, citations, score, ...(folderId === undefined ? {} : { folderId }) })
    }
    for (const filename of await files(path.join(this.root, "sources"), ".json")) {
      checkAbort(signal)
      const source = await this.source(filename.slice(0, -5))
      if (source.removed) continue
      const content = await this.raw(source.hash)
      scannedBytes += Buffer.byteLength(content)
      if (scannedBytes > MAX_SCAN_BYTES) { truncated = true; break }
      scan("source", source.id, source.title, content, false, [{ sourceId: source.id, hash: source.hash }])
    }
    for (const filename of await files(path.join(this.root, "wiki"), ".md")) {
      checkAbort(signal)
      const page = await this.page(filename.slice(0, -3))
      scannedBytes += Buffer.byteLength(page.content)
      if (scannedBytes > MAX_SCAN_BYTES) { truncated = true; break }
      scan("wiki", page.id, page.title, page.content, await this.isStale(page.citations), page.citations)
    }
    for (const filename of await files(path.join(this.root, "documents"), ".md")) {
      checkAbort(signal)
      const document = await this.document(filename.slice(0, -3))
      scannedBytes += Buffer.byteLength(document.content)
      if (scannedBytes > MAX_SCAN_BYTES) { truncated = true; break }
      scan("document", document.id, document.title, document.content, false, [], document.folderId)
    }
    return { results: result.sort((a, b) => b.score - a.score || a.title.localeCompare(b.title)).slice(0, 20).map(({ score: _score, ...entry }) => entry), truncated: truncated || result.length > 20 }
  }
}
