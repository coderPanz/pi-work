import { useCallback, useEffect, useRef, useState, type MutableRefObject } from "react"
import type { KnowledgeItem } from "@pi/shared-types"
import { useKnowledge } from "../hooks/useKnowledge.ts"
import { useKnowledgeOrganizer } from "../hooks/useKnowledgeOrganizer.ts"
import { ActionMenu, ActionMenuItem } from "./ActionMenu.tsx"
import { ConfirmDialog } from "./ConfirmDialog.tsx"
import { Icon } from "./Icon.tsx"
import { Button } from "./ui/Button.tsx"
import { Dialog as Modal } from "./ui/Dialog.tsx"
import type { KnowledgeAction } from "./KnowledgeListItem.tsx"
import { KnowledgeEditor } from "./KnowledgeEditor.tsx"
import { KnowledgeMarkdown } from "./KnowledgeMarkdown.tsx"
import { KnowledgeMoveDialog } from "./KnowledgeMoveDialog.tsx"
import { KnowledgeSidebar } from "./KnowledgeSidebar.tsx"
import { KnowledgeTextDialog } from "./KnowledgeTextDialog.tsx"
import { KnowledgeOrganizerPanel } from "./KnowledgeOrganizerPanel.tsx"
import { KnowledgeCards } from "./KnowledgeCards.tsx"
import { KnowledgeRelations } from "./KnowledgeRelations.tsx"
import "../styles/knowledge-workspace.css"

type Editor = { session: number; id?: string; revision?: string; folderId?: string; title: string; content: string; originalTitle: string; originalContent: string }
type Dialog = { kind: "folder" } | { kind: "rename" | "move" | "delete"; item: KnowledgeItem }

export function KnowledgePanel({ onReturnToConversation, onDirtyChange, onBusyChange, requestLeave, flushTarget }: {
  readonly onReturnToConversation: () => void; readonly onDirtyChange: (dirty: boolean) => void
  readonly onBusyChange: (busy: boolean) => void; readonly requestLeave: (action: () => void) => void
  readonly flushTarget: MutableRefObject<(() => Promise<boolean>) | undefined>
}) {
  const knowledge = useKnowledge()
  const organizer = useKnowledgeOrganizer()
  const appliedJobs = organizer.jobs.filter(job => job.status === "applied").map(job => `${job.documentId}:${job.updatedAt}`).sort().join("|")
  const lastAppliedJobs = useRef<string | undefined>(undefined)
  useEffect(() => {
    if (lastAppliedJobs.current !== appliedJobs) {
      lastAppliedJobs.current = appliedJobs
      knowledge.refreshList()
      void knowledge.refreshRelations()
    }
  }, [appliedJobs, knowledge.refreshList, knowledge.refreshRelations])
  const [showOrganizer, setShowOrganizer] = useState(false)
  const [showCards, setShowCards] = useState(false)
  const [organizeDocument, setOrganizeDocument] = useState<string>()
  const [htmlImport, setHtmlImport] = useState<File>()
  const [editor, setEditor] = useState<Editor>()
  const editorRef = useRef<Editor | undefined>(undefined)
  const editorSession = useRef(0)
  const savingRef = useRef<Promise<boolean> | undefined>(undefined)
  const flushRef = useRef<() => Promise<boolean>>(async () => true)
  const [dialog, setDialog] = useState<Dialog>()
  const [menu, setMenu] = useState<DOMRect>()
  const [imagePreview, setImagePreview] = useState<string>()
  const [imagePending, setImagePending] = useState(false)
  const imagePendingRef = useRef(false)
  const onImagePendingChange = useCallback((pending: boolean) => { imagePendingRef.current = pending; setImagePending(pending) }, [])
  const fileInput = useRef<HTMLInputElement>(null)
  const citationsRef = useRef<HTMLElement>(null)
  const dirty = editor !== undefined && (editor.title !== editor.originalTitle || editor.content !== editor.originalContent)
  const updateEditor = (value: Editor | undefined | ((current: Editor | undefined) => Editor | undefined)): void => {
    const next = typeof value === "function" ? value(editorRef.current) : value
    editorRef.current = next
    setEditor(next)
  }
  flushRef.current = async () => {
    if (imagePendingRef.current || knowledge.busy) return false
    if (savingRef.current !== undefined) {
      if (!await savingRef.current) return false
      return await flushRef.current()
    }
    const snapshot = editorRef.current
    if (snapshot === undefined || (snapshot.title === snapshot.originalTitle && snapshot.content === snapshot.originalContent)) return true
    const task = (async () => {
      const saved = await knowledge.save({ ...(snapshot.id === undefined ? {} : { id: snapshot.id }), ...(snapshot.revision === undefined ? {} : { revision: snapshot.revision }), ...(snapshot.folderId === undefined ? {} : { folderId: snapshot.folderId }), title: snapshot.title.trim() || "未命名文档", content: snapshot.content })
      if (saved === undefined || saved.revision === undefined) return false
      updateEditor(current => current?.session === snapshot.session ? { ...current, id: saved.id, revision: saved.revision, originalTitle: snapshot.title, originalContent: snapshot.content } : current)
      return true
    })()
    savingRef.current = task
    try {
      const saved = await task
      if (savingRef.current === task) savingRef.current = undefined
      return saved && await flushRef.current()
    } catch (error) {
      knowledge.reportError(error instanceof Error ? error.message : "保存文档失败。")
      return false
    } finally {
      if (savingRef.current === task) savingRef.current = undefined
    }
  }
  useEffect(() => { flushTarget.current = () => flushRef.current(); return () => { flushTarget.current = undefined } }, [flushTarget])
  useEffect(() => {
    if (!dirty || imagePending || knowledge.busy || knowledge.error) return
    const timer = window.setTimeout(() => { void flushRef.current() }, 650)
    return () => window.clearTimeout(timer)
  }, [dirty, editor, imagePending, knowledge.busy, knowledge.error])
  useEffect(() => { onDirtyChange(dirty || knowledge.saving) }, [dirty, knowledge.saving, onDirtyChange])
  useEffect(() => { onBusyChange(knowledge.busy || imagePending) }, [knowledge.busy, imagePending, onBusyChange])
  const closeMenu = useCallback(() => setMenu(undefined), [])
  const startNew = (folderId?: string): void => requestLeave(() => {
    setShowOrganizer(false); setShowCards(false)
    knowledge.search(""); knowledge.clearDocument()
    updateEditor({ session: ++editorSession.current, title: "", content: "", originalTitle: "", originalContent: "", ...(folderId === undefined ? {} : { folderId }) })
  })
  const edit = (): void => {
    const doc = knowledge.document
    if (doc?.kind !== "document") return
    updateEditor({ session: ++editorSession.current, id: doc.id, revision: doc.revision, folderId: doc.folderId, title: doc.title, content: doc.content, originalTitle: doc.title, originalContent: doc.content })
  }
  const cancel = (): void => requestLeave(() => { updateEditor(undefined) })
  const save = async (): Promise<void> => {
    if (editorRef.current === undefined || knowledge.busy || imagePendingRef.current) return
    if (await flushRef.current()) { updateEditor(undefined); void organizer.refresh() }
  }
  const open = (item: KnowledgeItem, hash?: string): void => requestLeave(() => { setShowOrganizer(false); setShowCards(false); updateEditor(undefined); void knowledge.open(item.kind, item.id, hash) })
  const importLocal = (): void => requestLeave(() => { setShowOrganizer(false); setShowCards(false); updateEditor(undefined); knowledge.search(""); fileInput.current?.click() })
  const action = (item: KnowledgeItem, kind: KnowledgeAction): void => requestLeave(() => {
    updateEditor(undefined)
    if (kind === "copy") { knowledge.search(""); void knowledge.changeDocument(item.id, { copy: true }) }
    else setDialog({ kind, item })
  })
  const current = knowledge.document
  const currentFolder = knowledge.folders.find(folder => folder.id === (editor?.folderId ?? current?.folderId))
  const section = editor !== undefined || current?.kind === "document" ? "文档" : current?.kind === "wiki" ? "文档 Wiki" : "原始资料"
  const title = editor !== undefined ? (editor.title || "未命名文档") : current?.title
  const updating = knowledge.busy || knowledge.saving || knowledge.reading || knowledge.loading || imagePending
  const status = imagePending ? "正在保存图片…" : knowledge.saving ? "保存中…" : knowledge.busy ? "更新中…"
    : knowledge.reading ? "正在读取…" : knowledge.loading ? "正在更新…"
    : knowledge.error ? "保存失败" : editor !== undefined ? dirty ? "等待自动保存" : "已保存"
    : current?.kind === "document" ? "已保存" : current !== undefined ? "只读资料" : "本地知识库"
  return <div className="knowledge-workspace flex min-h-0 min-w-0 flex-1">
    {organizeDocument === undefined ? null : <ConfirmDialog title="整理为知识" description="文档内容将发送给知识整理模型，可能产生模型费用。完成后会自动更新文档 Wiki，原文保持不变。" confirmLabel="开始整理" onCancel={() => setOrganizeDocument(undefined)} onConfirm={() => { const id = organizeDocument; setOrganizeDocument(undefined); setShowOrganizer(true); void organizer.enqueue(id) }} />}
    {htmlImport === undefined ? null : <ConfirmDialog title="导入 HTML" description="HTML 将转换为 Markdown 保存，复杂样式、脚本和图片资源不会导入。知识库不保存 HTML 源文件，本地原文件不会修改。" confirmLabel="导入" onCancel={() => setHtmlImport(undefined)} onConfirm={() => { const file = htmlImport; setHtmlImport(undefined); void knowledge.importFile(file) }} />}
    {imagePreview === undefined ? null : <Modal title="图片预览" size="lg" className="knowledge-image-preview-dialog" onClose={() => setImagePreview(undefined)}><img src={imagePreview} alt="图片原图" className="knowledge-image-preview" /></Modal>}
    <input ref={fileInput} type="file" accept=".md,.markdown,.txt,.html,.htm,text/plain,text/markdown,text/html" className="hidden" aria-label="选择本地文档" onChange={event => { const file = event.target.files?.[0]; event.target.value = ""; if (file !== undefined) { if (/\.html?$/i.test(file.name)) setHtmlImport(file); else void knowledge.importFile(file) } }} />
    {dialog?.kind === "folder" ? <KnowledgeTextDialog title="新建文件夹" label="文件夹名称" initial="" busy={knowledge.busy} error={knowledge.error} onCancel={() => setDialog(undefined)} onSave={name => { void knowledge.createFolder(name).then(folder => { if (folder !== undefined) setDialog(undefined) }) }} /> : null}
    {dialog?.kind === "rename" ? <KnowledgeTextDialog title="重命名文档" label="文档名称" initial={dialog.item.title} busy={knowledge.busy} error={knowledge.error} onCancel={() => setDialog(undefined)} onSave={name => { void knowledge.changeDocument(dialog.item.id, { title: name }).then(ok => { if (ok) setDialog(undefined) }) }} /> : null}
    {dialog?.kind === "move" ? <KnowledgeMoveDialog item={dialog.item} folders={knowledge.folders} busy={knowledge.busy} error={knowledge.error} onCancel={() => setDialog(undefined)} onMove={folderId => { void knowledge.changeDocument(dialog.item.id, { folderId }).then(ok => { if (ok) setDialog(undefined) }) }} /> : null}
    {dialog?.kind === "delete" ? <ConfirmDialog title="删除文档" description={`确定删除「${dialog.item.title}」？文档将从列表移除，知识引用的历史快照会保留。`} confirmLabel="删除" onCancel={() => setDialog(undefined)} onConfirm={() => { const id = dialog.item.id; setDialog(undefined); void knowledge.removeById(id) }} /> : null}
    <KnowledgeSidebar knowledge={knowledge} editingId={editor?.id} organizing={showOrganizer} showingCards={showCards} onOrganizer={() => requestLeave(() => { updateEditor(undefined); setShowCards(false); setShowOrganizer(true); void organizer.refresh() })} onCards={() => requestLeave(() => { updateEditor(undefined); setShowOrganizer(false); setShowCards(true) })} onBrowse={() => { setShowOrganizer(false); setShowCards(false) }} onOpen={item => open(item)} onCreate={startNew} onImport={importLocal} onCreateFolder={() => setDialog({ kind: "folder" })} onAction={action} />
    <section aria-label="文档工作区" className="knowledge-main flex min-h-0 min-w-0 flex-1 flex-col">
      {showOrganizer ? <><div className="knowledge-header pi-titlebar"><span className="min-w-0 flex-1 font-medium">知识整理</span><Button variant="ghost" size="icon" aria-label="返回对话" data-tooltip="返回对话" onClick={onReturnToConversation}><Icon name="close" className="size-4" /></Button></div><div className="knowledge-scroll min-h-0 flex-1 overflow-y-auto"><KnowledgeOrganizerPanel organizer={organizer} onOpenDocument={id => open({ kind: "document", id, title: "文档", stale: false })} onOpenWiki={id => open({ kind: "wiki", id, title: "知识页面", stale: false })} /></div></> : showCards ? <><div className="knowledge-header pi-titlebar"><span className="min-w-0 flex-1 font-medium">知识卡片</span><Button variant="ghost" size="icon" aria-label="返回对话" data-tooltip="返回对话" onClick={onReturnToConversation}><Icon name="close" className="size-4" /></Button></div><div className="knowledge-scroll min-h-0 flex-1 overflow-y-auto"><KnowledgeCards refreshKey={appliedJobs} onOpen={card => open({ kind: card.target.kind, id: card.target.id, title: card.title, stale: card.stale }, card.target.hash)} /></div></> : <>
      <div className="knowledge-header pi-titlebar">
        <div className="knowledge-breadcrumb">
          <Icon name={current?.kind === "wiki" && editor === undefined ? "knowledge" : "file"} className="size-3.5 text-secondary" />
          {title ? <><span className="knowledge-breadcrumb-parent">{section}{currentFolder ? ` / ${currentFolder.name}` : ""}</span><Icon name="chevron" className="knowledge-breadcrumb-divider size-3 text-secondary" /><span className="min-w-0 truncate font-medium text-primary" title={title}>{title}</span></> : <span className="font-medium text-primary">知识工作区</span>}
        </div>
        <span role="status" aria-live="polite" aria-atomic="true" className="knowledge-status" data-pending={updating || dirty}>
          {updating ? <Icon name="refresh" className="knowledge-spin size-3" /> : current?.kind === "document" && editor === undefined && !knowledge.error ? <Icon name="check" className="size-3" /> : <span className="knowledge-status-dot" aria-hidden="true" />}{status}
        </span>
        <div className="knowledge-header-actions">
          {editor !== undefined ? <><Button variant="ghost" size="sm" disabled={knowledge.busy || imagePending} onClick={cancel}>关闭</Button><Button variant="primary" size="sm" disabled={imagePending} loading={knowledge.busy} onClick={() => void save()}>保存</Button></> : current?.kind === "document" ? <><Button variant="ghost" size="sm" disabled={knowledge.busy || organizer.busy} data-tooltip="使用知识整理模型整理文档" onClick={() => setOrganizeDocument(current.id)}><Icon name="knowledge" className="size-3.5" />整理为知识</Button><Button variant="ghost" size="sm" disabled={knowledge.busy} onClick={edit}><Icon name="pencil" className="size-3.5" />编辑</Button><Button variant="ghost" size="icon" data-knowledge-toolbar-menu="" aria-label="文档更多操作" aria-haspopup="menu" aria-expanded={menu !== undefined} onClick={event => setMenu(event.currentTarget.getBoundingClientRect())}><Icon name="more" className="size-4" /></Button></> : null}
          {current?.kind === "wiki" && editor === undefined && current.citations.length > 0 ? <Button variant="ghost" size="sm" onClick={() => { citationsRef.current?.scrollIntoView({ block: "start" }); citationsRef.current?.focus({ preventScroll: true }) }}><Icon name="attachment" className="size-3.5" />查看来源</Button> : null}
          <span className="knowledge-header-separator" aria-hidden="true" />
          <Button variant="ghost" size="icon" aria-label="返回对话" data-tooltip="返回对话" onClick={onReturnToConversation}><Icon name="close" className="size-4" /></Button>
        </div>
      </div>
      {menu === undefined || current === undefined ? null : <ActionMenu anchor={menu} height={148} label="文档更多操作" triggerSelector="[data-knowledge-toolbar-menu]" align="end" onClose={closeMenu}>
        <ActionMenuItem icon="pencil" label="重命名" hint="重命名文档" onClick={() => { closeMenu(); action(current, "rename") }} /><ActionMenuItem icon="copy" label="复制文档" hint="创建文档副本" onClick={() => { closeMenu(); action(current, "copy") }} /><ActionMenuItem icon="folder" label="移动到" hint="移动文档到文件夹" onClick={() => { closeMenu(); action(current, "move") }} /><ActionMenuItem icon="trash" label="删除" hint="删除文档" danger onClick={() => { closeMenu(); action(current, "delete") }} />
      </ActionMenu>}
      <div className="knowledge-scroll min-h-0 flex-1 overflow-y-auto" aria-busy={knowledge.reading} onClick={event => {
        const target = event.target
        if (target instanceof HTMLImageElement && target.closest(".knowledge-rich-editor") !== null && (target.src.startsWith("data:image/") || target.src.startsWith("blob:"))) setImagePreview(target.src)
      }}>
        {editor === undefined && knowledge.error ? <p role="alert" className="knowledge-notice m-5"><Icon name="alert" className="mt-0.5 size-4" />{knowledge.error}</p> : null}
        {editor !== undefined ? <div className="knowledge-page knowledge-page-edit">
          {knowledge.error ? <p role="alert" className="knowledge-notice mb-5"><Icon name="alert" className="mt-0.5 size-4" />{knowledge.error}</p> : null}
          <label htmlFor="knowledge-title" className="sr-only">文档标题</label><input id="knowledge-title" value={editor.title} maxLength={200} disabled={knowledge.busy} onChange={event => { knowledge.clearError(); updateEditor(current => current === undefined ? undefined : { ...current, title: event.target.value }) }} placeholder="未命名文档" className="knowledge-title-input" />
          <KnowledgeEditor content={editor.content} disabled={knowledge.busy} onImagePendingChange={onImagePendingChange} onChange={content => { knowledge.clearError(); updateEditor(current => current === undefined ? undefined : { ...current, content }) }} />
        </div> : knowledge.reading ? <div className="knowledge-reading" role="status"><Icon name="refresh" className="knowledge-spin size-4" /><span>正在读取文档…</span></div> : current === undefined ? <div className="knowledge-empty">
          <div className="knowledge-empty-icon"><Icon name="knowledge" className="size-7" /></div>
          <p className="knowledge-empty-eyebrow">你的知识，从这里开始</p>
          <h1>欢迎使用知识库</h1>
          <p className="knowledge-empty-description">记录想法、保存资料，把文档整理成方便查阅的知识。</p>
          <div className="knowledge-empty-actions"><Button variant="primary" size="md" onClick={() => startNew()}><Icon name="plus" className="size-4" />新建文档</Button><Button variant="secondary" size="md" onClick={importLocal}><Icon name="upload" className="size-4" />导入文档</Button></div>
          <p className="knowledge-empty-hint">支持导入 Markdown、HTML 和文本；HTML 转为 Markdown，复杂样式、脚本和图片资源不保留。</p>
        </div> : <article className="knowledge-page">
          <div className="knowledge-page-label"><Icon name={current.kind === "wiki" ? "knowledge" : "file"} className="size-3.5" />{section}{currentFolder ? <span className="truncate"> / {currentFolder.name}</span> : null}</div>
          <h1 className="knowledge-document-title">{current.title}</h1>
          <div className="knowledge-document-meta"><Icon name="clock" className="size-3" /><span>{current.updatedAt ? `更新于 ${new Date(current.updatedAt).toLocaleString()}` : section}</span>{current.stale ? <span className="knowledge-stale"><Icon name="alert" className="size-3" />来源已过期或已移除</span> : null}</div>
          {current.sourcePath ? <p className="mt-2 break-all text-[11px] text-secondary">{current.sourcePath}</p> : null}{current.hash ? <p className="mt-1 break-all text-[11px] text-secondary">版本 {current.hash.slice(0, 12)}</p> : null}
          <div className="knowledge-document-body">{current.kind === "source" ? <pre className="whitespace-pre-wrap break-words font-sans text-[14px] leading-7 text-primary">{current.content}</pre> : <KnowledgeMarkdown content={current.content} onPreview={setImagePreview} onOpenWiki={id => open({ kind: "wiki", id, title: "知识页面", stale: false })} />}</div>
          {current.related === undefined ? null : <KnowledgeRelations related={current.related} truncated={current.relatedTruncated} onOpen={open} />}
          {current.citations.length === 0 ? null : <section ref={citationsRef} tabIndex={-1} className="knowledge-citations"><h2><Icon name="attachment" className="size-3.5" />引用来源<span>{current.citations.length}</span></h2>{current.citations.map((citation, index) => <button key={`${citation.sourceId}:${citation.hash}:${index}`} className="knowledge-citation" onClick={() => open({ kind: "source", id: citation.sourceId, title: citation.title, stale: false }, citation.hash)}><Icon name="file" className="mt-0.5 size-4 text-secondary" /><span className="min-w-0 flex-1"><span className="block text-[12px] font-medium text-primary">{citation.title}</span><span className="mt-1 block break-all text-[11px] text-secondary">{citation.path}{citation.startLine === undefined ? "" : ` · 第 ${citation.startLine}${citation.endLine === undefined || citation.endLine === citation.startLine ? "" : `–${citation.endLine}`} 行`} · 版本 {citation.hash.slice(0, 12)}</span></span><Icon name="chevron" className="mt-0.5 size-3.5 text-secondary" /></button>)}</section>}
        </article>}
      </div></>}
    </section>
  </div>
}
