import { useCallback, useEffect, useRef, useState } from "react"
import type { KnowledgeDocument, KnowledgeFolder, KnowledgeItem, KnowledgeSearchItem } from "@pi/shared-types"
import { invoke } from "../ipc.ts"
import { htmlToKnowledgeMarkdown } from "../lib/knowledgeHtml.ts"

type SaveInput = { id?: string; revision?: string; title: string; content: string; folderId?: string | null }
const RECENT_KEY = "pi.knowledge.recent"

function readRecent(): KnowledgeItem[] {
  try {
    const value: unknown = JSON.parse(localStorage.getItem(RECENT_KEY) ?? "[]")
    if (!Array.isArray(value)) return []
    return value.filter((item): item is KnowledgeItem => typeof item === "object" && item !== null && ["source", "wiki", "document"].includes(item.kind) && typeof item.id === "string" && typeof item.title === "string").slice(0, 30)
  } catch { return [] }
}

export function useKnowledge() {
  const [items, setItems] = useState<readonly (KnowledgeItem | KnowledgeSearchItem)[]>()
  const [folders, setFolders] = useState<readonly KnowledgeFolder[]>([])
  const [recent, setRecent] = useState<readonly KnowledgeItem[]>(readRecent)
  const [document, setDocument] = useState<KnowledgeDocument>()
  const [query, setQuery] = useState("")
  const [searchText, setSearchText] = useState("")
  const [nextOffset, setNextOffset] = useState<number | null>(null)
  const [truncated, setTruncated] = useState(false)
  const [loading, setLoading] = useState(false)
  const [reading, setReading] = useState(false)
  const [busy, setBusy] = useState(false)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string>()
  const listGeneration = useRef(0)
  const readGeneration = useRef(0)

  const remember = (doc: KnowledgeItem): void => setRecent(current => {
    const entry: KnowledgeItem = { kind: doc.kind, id: doc.id, title: doc.title, stale: doc.stale, ...(doc.folderId === undefined ? {} : { folderId: doc.folderId }) }
    const next = [entry, ...current.filter(item => item.kind !== doc.kind || item.id !== doc.id)].slice(0, 30)
    try { localStorage.setItem(RECENT_KEY, JSON.stringify(next)) } catch { /* 不影响文档读写 */ }
    return next
  })
  const forgetRecent = (id: string): void => setRecent(current => {
    const next = current.filter(item => item.kind !== "document" || item.id !== id)
    try { localStorage.setItem(RECENT_KEY, JSON.stringify(next)) } catch { /* 不影响文档删除 */ }
    return next
  })
  const load = useCallback(async (value: string, offset = 0): Promise<void> => {
    const generation = ++listGeneration.current
    setLoading(true)
    setError(undefined)
    try {
      const folderResult = await invoke("knowledge.folders", {})
      if (generation !== listGeneration.current) return
      setFolders(folderResult.folders)
      if (value.trim() !== "") {
        const result = await invoke("knowledge.search", { query: value.trim() })
        if (generation !== listGeneration.current) return
        setItems(result.results)
        setTruncated(result.truncated)
        setNextOffset(null)
      } else {
        const result = await invoke("knowledge.list", { offset })
        if (generation !== listGeneration.current) return
        setItems(current => offset === 0 ? result.items : [...(current ?? []), ...result.items])
        setNextOffset(result.nextOffset)
        setTruncated(false)
      }
    } catch (cause) {
      if (generation === listGeneration.current) setError(cause instanceof Error ? cause.message : "无法读取知识库。")
    } finally { if (generation === listGeneration.current) setLoading(false) }
  }, [])
  useEffect(() => {
    void load("")
    return () => { listGeneration.current += 1; readGeneration.current += 1 }
  }, [load])
  const search = (value: string): void => { setSearchText(value); setQuery(value.trim()); void load(value) }
  const refreshList = useCallback((): void => { void load(query) }, [load, query])
  const more = (): void => { if (!loading && nextOffset !== null) void load(query, nextOffset) }
  const open = async (kind: KnowledgeItem["kind"], id: string, hash?: string): Promise<void> => {
    const generation = ++readGeneration.current
    setReading(true); setError(undefined); setDocument(undefined)
    try {
      const result = await invoke("knowledge.read", { kind, id, ...(hash === undefined ? {} : { hash }) })
      if (generation === readGeneration.current) { setDocument(result); remember(result) }
    } catch (cause) {
      if (generation === readGeneration.current) setError(cause instanceof Error ? cause.message : "无法打开资料。")
    } finally { if (generation === readGeneration.current) setReading(false) }
  }
  const clearDocument = (): void => { readGeneration.current += 1; setReading(false); setDocument(undefined) }
  const refreshRelations = useCallback(async (): Promise<void> => {
    if (document === undefined || document.kind === "source") return
    const generation = readGeneration.current
    try {
      const result = await invoke("knowledge.read", { kind: document.kind, id: document.id })
      if (generation !== readGeneration.current) return
      setDocument(current => current?.kind === document.kind && current.id === document.id && current.revision === document.revision && current.updatedAt === document.updatedAt
        ? { ...current, related: result.related, relatedTruncated: result.relatedTruncated } : current)
    } catch { /* 保留当前内容；再次打开时会重新读取关系。 */ }
  }, [document])
  const refresh = (): void => { void load(query); if (document !== undefined) void open(document.kind, document.id, document.hash) }
  const save = async (input: SaveInput): Promise<KnowledgeDocument | undefined> => {
    if (!input.title.trim()) { setError("请输入文档标题。"); return undefined }
    if (new TextEncoder().encode(input.content).byteLength > 128 * 1024) { setError("文档正文不能超过 128 KiB。"); return undefined }
    setSaving(true); setError(undefined)
    try {
      const result = await invoke("knowledge.saveDocument", input)
      readGeneration.current += 1; setDocument(result); remember(result)
      await load(query)
      return result
    } catch (cause) { setError(cause instanceof Error ? cause.message : "保存文档失败。"); return undefined }
    finally { setSaving(false) }
  }
  const remove = async (id: string, revision: string): Promise<boolean> => {
    setBusy(true); setError(undefined)
    try {
      await invoke("knowledge.deleteDocument", { id, revision })
      if (document?.id === id && document.kind === "document") clearDocument()
      forgetRecent(id); await load(query); return true
    } catch (cause) { setError(cause instanceof Error ? cause.message : "删除文档失败。"); return false }
    finally { setBusy(false) }
  }
  const createFolder = async (name: string): Promise<KnowledgeFolder | undefined> => {
    setBusy(true); setError(undefined)
    try { const folder = await invoke("knowledge.createFolder", { name }); await load(query); return folder }
    catch (cause) { setError(cause instanceof Error ? cause.message : "创建文件夹失败。"); return undefined }
    finally { setBusy(false) }
  }
  const changeDocument = async (id: string, change: { title?: string; folderId?: string | null; copy?: boolean }): Promise<boolean> => {
    setBusy(true); setError(undefined)
    try {
      const current = await invoke("knowledge.read", { kind: "document", id })
      if (current.revision === undefined) throw new Error("文档版本缺失，请刷新后重试。")
      const result = await invoke("knowledge.saveDocument", {
        ...(change.copy ? {} : { id, revision: current.revision }),
        title: change.title ?? (change.copy ? `${current.title.slice(0, 197)} 副本` : current.title),
        content: current.content,
        ...(change.folderId !== undefined ? { folderId: change.folderId } : current.folderId === undefined ? {} : { folderId: current.folderId }),
      })
      if (change.copy || (document?.kind === "document" && document.id === id)) { readGeneration.current += 1; setDocument(result) }
      remember(result)
      if (change.copy) { setQuery(""); setSearchText("") }
      await load(change.copy ? "" : query); return true
    } catch (cause) { setError(cause instanceof Error ? cause.message : "文档操作失败。"); return false }
    finally { setBusy(false) }
  }
  const removeById = async (id: string): Promise<boolean> => {
    setBusy(true); setError(undefined)
    try {
      const doc = await invoke("knowledge.read", { kind: "document", id })
      if (doc.revision === undefined) throw new Error("文档版本缺失，请刷新后重试。")
      await invoke("knowledge.deleteDocument", { id, revision: doc.revision })
      if (document?.id === id && document.kind === "document") clearDocument()
      forgetRecent(id); await load(query); return true
    } catch (cause) { setError(cause instanceof Error ? cause.message : "删除文档失败。"); return false }
    finally { setBusy(false) }
  }
  const importFile = async (file: File, folderId?: string): Promise<boolean> => {
    if (!/\.(md|markdown|txt|html|htm)$/i.test(file.name)) { setError("仅支持 Markdown、HTML 或文本文件。"); return false }
    if (file.size > 128 * 1024) { setError("文件不能超过 128 KiB。"); return false }
    try {
      const bytes = new Uint8Array(await file.arrayBuffer())
      if (bytes.includes(0)) throw new Error("仅支持 UTF-8 编码的 Markdown、HTML 或文本文件。")
      const text = new TextDecoder("utf-8", { fatal: true }).decode(bytes)
      const content = /\.html?$/i.test(file.name) ? htmlToKnowledgeMarkdown(text) : text
      if (/\.html?$/i.test(file.name) && !content.trim()) throw new Error("HTML 中没有可导入的正文。")
      return (await save({ title: file.name.replace(/\.html?$/i, ".md"), content, ...(folderId === undefined ? {} : { folderId }) })) !== undefined
    } catch (cause) { setError(cause instanceof Error && (cause.message.includes("UTF-8") || cause.message.includes("HTML 中")) ? cause.message : "无法读取文件，请选择 UTF-8 编码的 Markdown、HTML 或文本文件。"); return false }
  }
  const reportError = (message: string): void => setError(message)
  return { items, folders, recent, document, query, searchText, setSearchText, nextOffset, truncated, loading, reading, busy, saving, error, search, refresh, refreshList, refreshRelations, more, open, clearDocument, save, remove, removeById, changeDocument, createFolder, importFile, reportError, clearError: () => setError(undefined) }
}
