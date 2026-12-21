import { createHash, randomUUID } from "node:crypto"
import { constants } from "node:fs"
import { mkdir, open, readFile, readdir, realpath, rename, unlink, writeFile } from "node:fs/promises"
import path from "node:path"
import { isImageMimeType, isKnowledgeHash, isKnowledgeId, KNOWLEDGE_LIMITS, knowledgeImagePath, knowledgeImageReference, MAX_CHAT_IMAGE_BYTES } from "@pi/shared-types"
import type { ChatImage, KnowledgeCard, KnowledgeRelated } from "@pi/shared-types"

const MAX_SOURCE_BYTES = KNOWLEDGE_LIMITS.sourceBytes
const MAX_PAGE_BYTES = KNOWLEDGE_LIMITS.pageBytes
const MAX_FILES = KNOWLEDGE_LIMITS.maxFiles
const MAX_VERSIONS = KNOWLEDGE_LIMITS.maxVersions
// 用户文档会自动保存，保留已有快照并给连续编辑预留更大的版本空间。
const MAX_DOCUMENT_VERSIONS = KNOWLEDGE_LIMITS.maxDocumentVersions
const MAX_SCAN_BYTES = KNOWLEDGE_LIMITS.maxScanBytes
const HEADER = "<!-- pi-kb:"

type Source = {
  id: string
  path: string
  title: string
  hash: string
  updatedAt: string
  removed: boolean
  versions: string[]
  documentId?: string
}
export type Citation = { sourceId: string; hash: string; startLine?: number; endLine?: number }
type Page = { id: string; title: string; citations: Citation[]; updatedAt: string; content: string; cardSummary?: string }
export type UserDocument = { id: string; title: string; updatedAt: string; revision: string; content: string; folderId?: string }
export type KnowledgeFolder = { id: string; name: string }
const DOCUMENT_HEADER = "<!-- pi-kb-document:"
export type SearchResult = { kind: "source" | "wiki" | "document"; id: string; title: string; line: number; excerpt: string; stale: boolean; citations: Citation[]; folderId?: string }

function hash(value: string | Buffer): string { return createHash("sha256").update(value).digest("hex") }
function inside(root: string, target: string): boolean {
  const relative = path.relative(root, target)
  return relative !== ".." && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative)
}
function validId(id: string): void { if (!isKnowledgeId(id)) throw new Error("无效的知识库 ID。") }
function validHash(value: string): void { if (!isKnowledgeHash(value)) throw new Error("无效的资料版本。") }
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
    // sources 同时包含外部资料和用户文档的来源，两类各允许 MAX_FILES 条。
    const limit = path.basename(dir) === "sources" ? MAX_FILES * 2 : MAX_FILES
    if (matches.length > limit) throw new Error(`知识库超过 ${limit} 条上限，请缩小资料范围。`)
    return matches
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return []
    throw error
  }
}
function readSourceJson(text: string): Source {
  const source = JSON.parse(text) as Source
  validId(source.id); validHash(source.hash)
  if (typeof source.title !== "string" || typeof source.path !== "string" || typeof source.updatedAt !== "string" || typeof source.removed !== "boolean" || !Array.isArray(source.versions) || source.versions.length > (source.documentId === undefined ? MAX_VERSIONS : MAX_DOCUMENT_VERSIONS) || !source.versions.includes(source.hash)) throw new Error("知识资料元数据损坏。")
  if (source.documentId !== undefined) validId(source.documentId)
  for (const version of source.versions) validHash(version)
  return source
}
function readPage(text: string): Page {
  const end = text.indexOf(" -->\n")
  if (!text.startsWith(HEADER) || end < 0) throw new Error("Wiki 页面元数据损坏。")
  const meta = JSON.parse(text.slice(HEADER.length, end)) as Omit<Page, "content">
  validId(meta.id)
  if (typeof meta.title !== "string" || typeof meta.updatedAt !== "string" || !Array.isArray(meta.citations) || meta.citations.length === 0 || meta.citations.length > KNOWLEDGE_LIMITS.maxCitations) throw new Error("Wiki 页面来源无效。")
  if (meta.cardSummary !== undefined && (typeof meta.cardSummary !== "string" || meta.cardSummary.length > KNOWLEDGE_LIMITS.maxCardSummaryChars)) throw new Error("知识卡片摘要无效。")
  for (const citation of meta.citations) { validId(citation.sourceId); validHash(citation.hash); validateLines(citation) }
  return { ...meta, content: text.slice(end + 5) }
}

function readDocument(text: string): UserDocument {
  const end = text.indexOf(" -->\n")
  if (!text.startsWith(DOCUMENT_HEADER) || end < 0) throw new Error("文档元数据损坏。")
  const meta = JSON.parse(text.slice(DOCUMENT_HEADER.length, end)) as Omit<UserDocument, "content">
  validId(meta.id)
  if (typeof meta.title !== "string" || typeof meta.updatedAt !== "string" || typeof meta.revision !== "string" || !isKnowledgeId(meta.revision)) throw new Error("文档元数据损坏。")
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
    await Promise.all(["raw", "sources", "wiki", "documents", "folders", "assets"].map(dir => mkdir(path.join(this.root, dir), { recursive: true, mode: 0o700 })))
  }
  private sourceFile(id: string): string { validId(id); return path.join(this.root, "sources", `${id}.json`) }
  private pageFile(id: string): string { validId(id); return path.join(this.root, "wiki", `${id}.md`) }
  private documentFile(id: string): string { validId(id); return path.join(this.root, "documents", `${id}.md`) }
  private folderFile(id: string): string { validId(id); return path.join(this.root, "folders", `${id}.json`) }
  private rawFile(digest: string): string { validHash(digest); return path.join(this.root, "raw", `${digest}.txt`) }
  async saveImage(image: ChatImage): Promise<{ path: string }> {
    if (!isImageMimeType(image.mimeType) || typeof image.data !== "string" || image.data.length > Math.ceil(MAX_CHAT_IMAGE_BYTES / 3) * 4) throw new Error("图片格式不支持或单张超过 5 MB。")
    const bytes = Buffer.from(image.data, "base64")
    if (bytes.length === 0 || bytes.length > MAX_CHAT_IMAGE_BYTES || bytes.toString("base64") !== image.data) throw new Error("图片内容无效或超过 5 MB。")
    const reference = knowledgeImagePath(hash(bytes), image.mimeType)
    await this.initialize()
    await atomicWrite(path.join(this.root, "assets", path.basename(reference)), bytes)
    return { path: reference }
  }
  async readImage(reference: string): Promise<{ image: ChatImage }> {
    const info = knowledgeImageReference(reference)
    if (info === undefined) throw new Error("无效的图片引用。")
    const file = await open(path.join(this.root, "assets", path.basename(knowledgeImagePath(info.digest, info.mimeType))), constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0))
    let bytes: Buffer
    try {
      const stat = await file.stat()
      if (!stat.isFile() || stat.size === 0 || stat.size > MAX_CHAT_IMAGE_BYTES) throw new Error("图片文件无效或超过 5 MB。")
      const buffer = Buffer.allocUnsafe(MAX_CHAT_IMAGE_BYTES + 1)
      let length = 0
      while (length < buffer.length) {
        const chunk = await file.read(buffer, length, buffer.length - length, length)
        if (chunk.bytesRead === 0) break
        length += chunk.bytesRead
      }
      bytes = buffer.subarray(0, length)
    } finally { await file.close() }
    if (bytes.length === 0 || bytes.length > MAX_CHAT_IMAGE_BYTES || hash(bytes) !== info.digest) throw new Error("图片文件已损坏。")
    return { image: { type: "image", mimeType: info.mimeType, data: bytes.toString("base64") } }
  }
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
  /** 文档的引用身份独立于标题，保留现有原始资料的 ID 和格式。 */
  private documentSourceId(id: string): string { validId(id); return hash(`document:${id}`).slice(0, 32) }
  private async snapshotDocument(document: UserDocument): Promise<Source> {
    const id = this.documentSourceId(document.id)
    const digest = hash(document.content)
    let previous: Source | undefined
    try { previous = await this.source(id) } catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error }
    if (previous !== undefined && previous.documentId !== document.id) throw new Error("文档来源 ID 冲突。")
    if (previous !== undefined && !previous.versions.includes(digest) && previous.versions.length >= MAX_DOCUMENT_VERSIONS) throw new Error("该文档的历史版本已达到上限。")
    if (previous?.hash === digest && previous.title === document.title && !previous.removed) { await this.raw(digest); return previous }
    await this.initialize()
    await atomicWrite(this.rawFile(digest), document.content)
    const source: Source = { id, documentId: document.id, path: `knowledge://documents/${document.id}`, title: document.title, hash: digest, updatedAt: document.updatedAt, removed: false, versions: [...new Set([...(previous?.versions ?? []), digest])] }
    await atomicWrite(this.sourceFile(id), JSON.stringify(source))
    return source
  }
  /** 旧文档按需生成来源；保存后中断时也可从文档恢复来源状态。 */
  async documentSource(id: string): Promise<Source> {
    return this.serial(async () => await this.snapshotDocument(await this.document(id)))
  }
  async reconcileDocuments(): Promise<void> {
    await this.serial(async () => {
      for (const filename of await files(path.join(this.root, "documents"), ".md")) await this.snapshotDocument(await this.document(filename.slice(0, -3)))
      for (const filename of await files(path.join(this.root, "sources"), ".json")) {
        const source = await this.source(filename.slice(0, -5))
        if (source.documentId === undefined || source.removed) continue
        try { await this.document(source.documentId) } catch (error) {
          if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error
          await atomicWrite(this.sourceFile(source.id), JSON.stringify({ ...source, removed: true, updatedAt: new Date().toISOString() }))
        }
      }
    })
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
      if (!title || title.length > KNOWLEDGE_LIMITS.maxTitleChars || /[\r\n]/.test(title)) throw new Error("文档标题须为 1–200 字的单行文本。")
      if (Buffer.byteLength(input.content) > MAX_PAGE_BYTES) throw new Error("文档正文不能超过 128 KiB；可拆分为多篇文档，或放入工作区后用 kb_ingest 导入整理。")
      if (/!\[[^\]]*\]\(blob:/i.test(input.content)) throw new Error("图片仍在处理中，请稍后再保存。")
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
      try { await this.snapshotDocument(document) } catch (error) {
        // 快照写入失败时恢复文档，避免向编辑器报告失败却已经提交新版本。
        try {
          if (previous === undefined) await unlink(this.documentFile(document.id))
          else { const { content: oldContent, ...oldMeta } = previous; await atomicWrite(this.documentFile(previous.id), `${DOCUMENT_HEADER}${JSON.stringify(oldMeta)} -->\n${oldContent}`) }
        } catch (rollback) { throw new AggregateError([error, rollback], "文档快照写入和回滚均失败，请刷新并检查文档。") }
        throw error
      }
      return document
    })
  }
  async deleteDocument(id: string, revision: string): Promise<void> {
    await this.serial(async () => {
      const previous = await this.document(id)
      if (previous.revision !== revision) throw new Error("文档已被其他操作修改，请重新打开后再删除。")
      await unlink(this.documentFile(id))
      try {
        const source = await this.source(this.documentSourceId(id))
        await atomicWrite(this.sourceFile(source.id), JSON.stringify({ ...source, removed: true, updatedAt: new Date().toISOString() }))
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ENOENT") return
        try { const { content, ...meta } = previous; await atomicWrite(this.documentFile(id), `${DOCUMENT_HEADER}${JSON.stringify(meta)} -->\n${content}`) }
        catch (rollback) { throw new AggregateError([error, rollback], "来源更新和文档恢复均失败，请刷新并检查文档。") }
        throw error
      }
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
        if (!info.isFile() || info.size > MAX_SOURCE_BYTES) throw new Error("仅支持不超过 1 MiB 的普通文本文件；更大文件请用 read/bash 分段处理或拆分后再导入。")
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
  async writePage(input: { title: string; content: string; citations: Citation[]; id?: string; expectedUpdatedAt?: string; expectedDocument?: { id: string; revision: string }; cardSummary?: string }, signal?: AbortSignal): Promise<Page> {
    return this.serial(async () => {
      checkAbort(signal)
      if (input.expectedDocument !== undefined) {
        const document = await this.document(input.expectedDocument.id)
        if (document.revision !== input.expectedDocument.revision) throw new Error("文档已更新，请重新整理。")
      }
      const title = input.title.trim()
      if (!title || title.length > KNOWLEDGE_LIMITS.maxTitleChars || /[\r\n]/.test(title)) throw new Error("页面标题须为 1–200 字的单行文本。")
      if (!input.content.trim() || Buffer.byteLength(input.content) > MAX_PAGE_BYTES) throw new Error("页面内容不能为空或超过 128 KiB。")
      if (input.cardSummary !== undefined && (!input.cardSummary.trim() || input.cardSummary.length > KNOWLEDGE_LIMITS.maxCardSummaryChars)) throw new Error("知识卡片摘要须为 1–240 字。")
      if (input.citations.length === 0 || input.citations.length > KNOWLEDGE_LIMITS.maxCitations) throw new Error("每个 Wiki 页面必须引用 1–32 个资料版本。")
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
      const id = input.id ?? hash(title.normalize("NFC")).slice(0, 32)
      validId(id)
      if (input.id !== undefined) {
        let existing: Page | undefined
        try { existing = await this.page(id) } catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error }
        if (existing?.updatedAt !== input.expectedUpdatedAt) {
          // 整理结果已写入但任务状态尚未保存时，重启后可安全完成同一写入。
          const same = existing !== undefined && existing.title === title && existing.content === input.content && existing.cardSummary === input.cardSummary && JSON.stringify(existing.citations) === JSON.stringify(input.citations)
          if (same && existing !== undefined && input.expectedDocument !== undefined) return existing
          throw new Error("知识页面已被修改，请重新整理。")
        }
      }
      const page: Page = { id, title, citations: input.citations, updatedAt: new Date().toISOString(), content: input.content, ...(input.cardSummary === undefined ? {} : { cardSummary: input.cardSummary.trim() }) }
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
  async cards(offset = 0): Promise<{ cards: KnowledgeCard[]; nextOffset: number | null }> {
    const cards: KnowledgeCard[] = []
    for (const filename of await files(path.join(this.root, "wiki"), ".md")) {
      const page = await this.page(filename.slice(0, -3))
      const citation = page.citations[0]!
      let source: Source
      try { source = await this.source(citation.sourceId) } catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") continue; throw error }
      const fallback = page.content.replace(/^---\s*\n[\s\S]*?\n---\s*\n/, "").split("\n").map(line => line.trim()).find(line => line !== "" && !/^(?:#|>|[-*]|\d+\.|```)/.test(line))?.replace(/\[([^\]]+)\]\([^)]*\)/g, "$1").replace(/[*_`]/g, "") ?? "打开原文查看详细内容。"
      cards.push({ id: page.id, title: page.title, summary: page.cardSummary ?? fallback.slice(0, 160), updatedAt: page.updatedAt, stale: await this.isStale(page.citations), target: source.documentId !== undefined && !source.removed ? { kind: "document", id: source.documentId } : { kind: "source", id: source.id, hash: citation.hash } })
    }
    cards.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt) || a.id.localeCompare(b.id))
    const start = Math.max(0, Math.floor(offset))
    return { cards: cards.slice(start, start + KNOWLEDGE_LIMITS.maxCardPage), nextOffset: start + KNOWLEDGE_LIMITS.maxCardPage < cards.length ? start + KNOWLEDGE_LIMITS.maxCardPage : null }
  }
  async list(offset = 0, signal?: AbortSignal): Promise<{ items: Array<{ kind: "source" | "wiki" | "document"; id: string; title: string; stale: boolean; updatedAt?: string; folderId?: string }>; nextOffset: number | null }> {
    const items: Array<{ kind: "source" | "wiki" | "document"; id: string; title: string; stale: boolean; updatedAt?: string; folderId?: string }> = []
    for (const filename of await files(path.join(this.root, "sources"), ".json")) {
      checkAbort(signal)
      const source = await this.source(filename.slice(0, -5))
      if (!source.removed && source.documentId === undefined) items.push({ kind: "source", id: source.id, title: source.title, stale: false })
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
    return { items: items.slice(start, start + KNOWLEDGE_LIMITS.maxListPage), nextOffset: start + KNOWLEDGE_LIMITS.maxListPage < items.length ? start + KNOWLEDGE_LIMITS.maxListPage : null }
  }
  /** 从现有链接即时计算双向关系，不修改其他页面或历史快照。 */
  async related(kind: "wiki" | "document", id: string, signal?: AbortSignal): Promise<{ related: KnowledgeRelated[]; truncated: boolean }> {
    validId(id)
    if (kind === "document") await this.document(id)
    else await this.page(id)
    const pages: Page[] = []
    for (const filename of await files(path.join(this.root, "wiki"), ".md")) {
      checkAbort(signal)
      pages.push(await this.page(filename.slice(0, -3)))
    }
    const byId = new Map(pages.map(page => [page.id, page]))
    const titles = new Map<string, string[]>()
    for (const page of pages) {
      const title = page.title.trim().normalize("NFC")
      titles.set(title, [...(titles.get(title) ?? []), page.id])
    }
    const sources = new Map<string, Source | undefined>()
    const sourceFor = async (sourceId: string): Promise<Source | undefined> => {
      if (sources.has(sourceId)) return sources.get(sourceId)
      let source: Source | undefined
      try { source = await this.source(sourceId) } catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error }
      sources.set(sourceId, source)
      return source
    }
    const documents = new Map<string, UserDocument | undefined>()
    const documentFor = async (page: Page): Promise<UserDocument | undefined> => {
      for (const citation of page.citations) {
        const source = await sourceFor(citation.sourceId)
        if (source?.removed !== false || source.documentId === undefined) continue
        if (!documents.has(source.documentId)) {
          try { documents.set(source.documentId, await this.document(source.documentId)) } catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; documents.set(source.documentId, undefined) }
        }
        const doc = documents.get(source.documentId)
        if (doc !== undefined) return doc
      }
      return undefined
    }
    const own = new Set<string>()
    if (kind === "wiki") own.add(id)
    else for (const page of pages) for (const citation of page.citations) {
      const source = await sourceFor(citation.sourceId)
      if (source?.documentId === id && !source.removed) { own.add(page.id); break }
    }
    const edges = new Map<string, Set<string>>()
    for (const page of pages) {
      checkAbort(signal)
      const targets = new Set<string>()
      // 代码块中的示例不是页面间引用。
      const content = page.content.replace(/^ {0,3}(`{3,}|~{3,})[^\n]*\n[\s\S]*?^ {0,3}\1[ \t]*$/gm, "")
      for (const match of content.matchAll(/\]\(wiki\/([a-f0-9]{32})\)/gu)) if (byId.has(match[1]!)) targets.add(match[1]!)
      for (const match of content.matchAll(/\[\[([^\]\n]{1,200})\]\]/gu)) {
        const title = (match[1] ?? "").split("|")[0]!.trim().normalize("NFC")
        const ids = titles.get(title)
        if (ids?.length === 1) targets.add(ids[0]!)
      }
      edges.set(page.id, targets)
    }
    const directions = new Map<string, { outgoing: boolean; incoming: boolean }>()
    for (const [from, targets] of edges) for (const to of targets) {
      if (own.has(from) && !own.has(to)) { const value = directions.get(to) ?? { incoming: false, outgoing: false }; value.outgoing = true; directions.set(to, value) }
      if (!own.has(from) && own.has(to)) { const value = directions.get(from) ?? { incoming: false, outgoing: false }; value.incoming = true; directions.set(from, value) }
    }
    const related: KnowledgeRelated[] = []
    for (const [pageId, direction] of directions) {
      const page = byId.get(pageId)!
      const doc = kind === "document" ? await documentFor(page) : undefined
      const item: KnowledgeRelated = { kind: doc === undefined ? "wiki" : "document", id: doc?.id ?? page.id, title: doc?.title ?? page.title, stale: await this.isStale(page.citations), direction: direction.incoming && direction.outgoing ? "both" : direction.incoming ? "incoming" : "outgoing" }
      const existing = related.find(entry => entry.kind === item.kind && entry.id === item.id)
      if (existing === undefined) related.push(item)
      else related[related.indexOf(existing)] = { ...existing, stale: existing.stale || item.stale, direction: existing.direction === item.direction ? existing.direction : "both" }
    }
    related.sort((a, b) => Number(a.stale) - Number(b.stale) || a.title.localeCompare(b.title) || a.id.localeCompare(b.id))
    return { related: related.slice(0, KNOWLEDGE_LIMITS.maxRelated), truncated: related.length > KNOWLEDGE_LIMITS.maxRelated }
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
    const ids = new Set(pages.map(page => page.id))
    const sourceIds = new Set((await files(path.join(this.root, "sources"), ".json")).map(filename => filename.slice(0, -5)))
    for (const page of pages) {
      for (const match of page.content.matchAll(/\[\[([^\]\n]{1,200})\]\]/gu)) {
        const target = (match[1] ?? "").split("|")[0]?.trim() ?? ""
        const sourceLink = /^sources\/([a-f0-9]{32})$/.exec(target)
        if (sourceLink !== null) { if (!sourceIds.has(sourceLink[1]!)) brokenLinks.push({ page: page.id, target }); continue }
        if (target && !titles.has(target.normalize("NFC"))) brokenLinks.push({ page: page.id, target })
      }
      for (const match of page.content.matchAll(/\]\(wiki\/([a-f0-9]{32})\)/gu)) {
        const target = match[1]!
        if (!ids.has(target)) brokenLinks.push({ page: page.id, target })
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
    if (!terms.length || query.length > KNOWLEDGE_LIMITS.maxQueryChars) throw new Error("请输入不超过 200 字的查询。")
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
      if (source.removed || source.documentId !== undefined) continue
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
    return { results: result.sort((a, b) => b.score - a.score || a.title.localeCompare(b.title)).slice(0, KNOWLEDGE_LIMITS.maxSearchResults).map(({ score: _score, ...entry }) => entry), truncated: truncated || result.length > KNOWLEDGE_LIMITS.maxSearchResults }
  }
}
