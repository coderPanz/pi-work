import { useCallback, useEffect, useRef, useState } from "react"
import type { KnowledgeItem } from "@pi/shared-types"
import { useKnowledge } from "../hooks/useKnowledge.ts"
import { ActionMenu, ActionMenuItem } from "./ActionMenu.tsx"
import { ConfirmDialog } from "./ConfirmDialog.tsx"
import { Icon } from "./Icon.tsx"
import type { KnowledgeAction } from "./KnowledgeListItem.tsx"
import { KnowledgeEditor } from "./KnowledgeEditor.tsx"
import { KnowledgeMarkdown } from "./KnowledgeMarkdown.tsx"
import { KnowledgeMoveDialog } from "./KnowledgeMoveDialog.tsx"
import { KnowledgeSidebar } from "./KnowledgeSidebar.tsx"
import { KnowledgeTextDialog } from "./KnowledgeTextDialog.tsx"

type Editor = { id?: string; revision?: string; folderId?: string; title: string; content: string; originalTitle: string; originalContent: string }
type Dialog = { kind: "folder" } | { kind: "rename" | "move" | "delete"; item: KnowledgeItem }

export function KnowledgePanel({ onReturnToConversation, onDirtyChange, onBusyChange, requestLeave }: {
  readonly onReturnToConversation: () => void; readonly onDirtyChange: (dirty: boolean) => void
  readonly onBusyChange: (busy: boolean) => void; readonly requestLeave: (action: () => void) => void
}) {
  const knowledge = useKnowledge()
  const [editor, setEditor] = useState<Editor>()
  const [dialog, setDialog] = useState<Dialog>()
  const [menu, setMenu] = useState<DOMRect>()
  const fileInput = useRef<HTMLInputElement>(null)
  const dirty = editor !== undefined && (editor.title !== editor.originalTitle || editor.content !== editor.originalContent)
  useEffect(() => { onDirtyChange(dirty) }, [dirty, onDirtyChange])
  useEffect(() => { onBusyChange(knowledge.busy) }, [knowledge.busy, onBusyChange])
  const closeMenu = useCallback(() => setMenu(undefined), [])
  const startNew = (folderId?: string): void => requestLeave(() => {
    knowledge.search(""); knowledge.clearDocument()
    setEditor({ title: "", content: "", originalTitle: "", originalContent: "", ...(folderId === undefined ? {} : { folderId }) })
  })
  const edit = (): void => {
    const doc = knowledge.document
    if (doc?.kind !== "document") return
    setEditor({ id: doc.id, revision: doc.revision, folderId: doc.folderId, title: doc.title, content: doc.content, originalTitle: doc.title, originalContent: doc.content })
  }
  const cancel = (): void => requestLeave(() => { setEditor(undefined) })
  const save = async (): Promise<void> => {
    if (editor === undefined || knowledge.busy) return
    if (await knowledge.save({ ...(editor.id === undefined ? {} : { id: editor.id }), ...(editor.revision === undefined ? {} : { revision: editor.revision }), ...(editor.folderId === undefined ? {} : { folderId: editor.folderId }), title: editor.title, content: editor.content })) setEditor(undefined)
  }
  const open = (item: KnowledgeItem, hash?: string): void => requestLeave(() => { setEditor(undefined); void knowledge.open(item.kind, item.id, hash) })
  const importLocal = (): void => requestLeave(() => { setEditor(undefined); knowledge.search(""); fileInput.current?.click() })
  const action = (item: KnowledgeItem, kind: KnowledgeAction): void => requestLeave(() => {
    setEditor(undefined)
    if (kind === "copy") { knowledge.search(""); void knowledge.changeDocument(item.id, { copy: true }) }
    else setDialog({ kind, item })
  })
  const current = knowledge.document
  const currentFolder = knowledge.folders.find(folder => folder.id === (editor?.folderId ?? current?.folderId))
  const section = editor !== undefined || current?.kind === "document" ? "我的文档" : current?.kind === "wiki" ? "Agent Wiki" : "原始资料"
  const title = editor !== undefined ? (editor.title || "未命名文档") : current?.title
  return <div className="flex min-h-0 min-w-0 flex-1 bg-surface">
    <input ref={fileInput} type="file" accept=".md,.markdown,.txt,text/plain,text/markdown" className="hidden" aria-label="选择本地文档" onChange={event => { const file = event.target.files?.[0]; event.target.value = ""; if (file !== undefined) void knowledge.importFile(file) }} />
    {dialog?.kind === "folder" ? <KnowledgeTextDialog title="新建文件夹" label="文件夹名称" initial="" busy={knowledge.busy} error={knowledge.error} onCancel={() => setDialog(undefined)} onSave={name => { void knowledge.createFolder(name).then(folder => { if (folder !== undefined) setDialog(undefined) }) }} /> : null}
    {dialog?.kind === "rename" ? <KnowledgeTextDialog title="重命名文档" label="文档名称" initial={dialog.item.title} busy={knowledge.busy} error={knowledge.error} onCancel={() => setDialog(undefined)} onSave={name => { void knowledge.changeDocument(dialog.item.id, { title: name }).then(ok => { if (ok) setDialog(undefined) }) }} /> : null}
    {dialog?.kind === "move" ? <KnowledgeMoveDialog item={dialog.item} folders={knowledge.folders} busy={knowledge.busy} error={knowledge.error} onCancel={() => setDialog(undefined)} onMove={folderId => { void knowledge.changeDocument(dialog.item.id, { folderId }).then(ok => { if (ok) setDialog(undefined) }) }} /> : null}
    {dialog?.kind === "delete" ? <ConfirmDialog title="删除文档" description={`确定删除「${dialog.item.title}」？删除后无法恢复。`} confirmLabel="删除" onCancel={() => setDialog(undefined)} onConfirm={() => { const id = dialog.item.id; setDialog(undefined); void knowledge.removeById(id) }} /> : null}
    <KnowledgeSidebar knowledge={knowledge} editing={editor !== undefined} onOpen={item => open(item)} onCreate={startNew} onImport={importLocal} onCreateFolder={() => setDialog({ kind: "folder" })} onAction={action} onWikiCreate={onReturnToConversation} onRefresh={() => requestLeave(() => { setEditor(undefined); knowledge.refresh() })} />
    <section aria-label="文档工作区" className="flex min-h-0 min-w-0 flex-1 flex-col bg-surface">
      <div className="pi-titlebar flex h-14 shrink-0 items-center gap-2 border-b border-divider px-5 text-[12px] text-secondary">
        {title ? <><span className="hidden shrink-0 text-tertiary sm:inline">{section}{currentFolder ? ` / ${currentFolder.name}` : ""} /</span><span className="min-w-0 truncate font-medium text-primary">{title}</span>{editor ? <span className="shrink-0 text-[11px] text-tertiary">{knowledge.busy ? "保存中…" : dirty ? "未保存" : "编辑中"}</span> : null}</> : <span className="font-medium">知识库</span>}
        <div className="ml-auto flex shrink-0 items-center gap-1">
          {editor !== undefined ? <><button className="rounded-md px-2 py-1.5 hover:bg-hover" disabled={knowledge.busy} onClick={cancel}>取消</button><button className="rounded-lg bg-primary px-3 py-1.5 font-medium text-white hover:opacity-85 disabled:opacity-50" disabled={knowledge.busy} onClick={() => void save()}>{knowledge.busy ? "保存中…" : "保存"}</button></> : current?.kind === "document" ? <><button className="flex items-center gap-1.5 rounded-md px-2 py-1.5 hover:bg-hover hover:text-primary" disabled={knowledge.busy} onClick={edit}><Icon name="pencil" className="size-3.5" />编辑</button><button data-knowledge-toolbar-menu="" aria-label="文档更多操作" aria-haspopup="menu" aria-expanded={menu !== undefined} className="rounded-md p-1.5 hover:bg-hover hover:text-primary" onClick={event => setMenu(event.currentTarget.getBoundingClientRect())}><Icon name="more" className="size-4" /></button></> : null}
          <button aria-label="返回对话" data-tooltip="返回对话" className="rounded-md p-1.5 text-tertiary hover:bg-hover hover:text-primary" onClick={onReturnToConversation}><Icon name="close" className="size-4" /></button>
        </div>
      </div>
      {menu === undefined || current === undefined ? null : <ActionMenu anchor={menu} height={148} label="文档更多操作" triggerSelector="[data-knowledge-toolbar-menu]" align="end" onClose={closeMenu}>
        <ActionMenuItem icon="pencil" label="重命名" hint="重命名文档" onClick={() => { closeMenu(); action(current, "rename") }} /><ActionMenuItem icon="copy" label="复制文档" hint="创建文档副本" onClick={() => { closeMenu(); action(current, "copy") }} /><ActionMenuItem icon="folder" label="移动到" hint="移动文档到文件夹" onClick={() => { closeMenu(); action(current, "move") }} /><ActionMenuItem icon="trash" label="删除" hint="删除文档" danger onClick={() => { closeMenu(); action(current, "delete") }} />
      </ActionMenu>}
      <div className="min-h-0 flex-1 overflow-y-auto">
        {editor !== undefined ? <div className="mx-auto w-full max-w-[760px] px-6 py-10 sm:px-10">
          {knowledge.error ? <p role="alert" className="mb-4 text-[12px] text-danger">{knowledge.error}</p> : null}
          <label htmlFor="knowledge-title" className="sr-only">文档标题</label><input id="knowledge-title" value={editor.title} maxLength={200} disabled={knowledge.busy} onChange={event => setEditor({ ...editor, title: event.target.value })} placeholder="未命名文档" className="w-full border-0 bg-transparent py-2 text-[27px] font-semibold tracking-tight text-primary outline-none placeholder:text-tertiary" />
          <KnowledgeEditor content={editor.content} disabled={knowledge.busy} onChange={content => setEditor(current => current === undefined ? undefined : { ...current, content })} />
        </div> : knowledge.reading ? <p className="px-8 py-10 text-[12px] text-tertiary">正在读取…</p> : current === undefined ? <div className="flex h-full min-h-[360px] flex-col items-center justify-center px-6 text-center"><Icon name="knowledge" className="size-8 text-tertiary" /><h1 className="mt-5 text-[20px] font-semibold tracking-tight">欢迎使用知识库</h1><p className="mt-2 max-w-sm text-[13px] leading-6 text-secondary">记录想法，整理资料，让知识与工作一起积累。</p><div className="mt-6 flex flex-wrap justify-center gap-2"><button className="flex items-center gap-1.5 rounded-lg bg-primary px-3.5 py-2 text-[12px] font-medium text-white hover:opacity-85" onClick={() => startNew()}><Icon name="plus" className="size-3.5" />新建文档</button><button className="flex items-center gap-1.5 rounded-lg border border-control-border px-3.5 py-2 text-[12px] text-secondary hover:bg-hover hover:text-primary" onClick={importLocal}><Icon name="upload" className="size-3.5" />导入文档</button></div></div> : <article className="mx-auto w-full max-w-[760px] px-6 py-12 sm:px-10">
          <h1 className="break-words text-[27px] font-semibold leading-tight tracking-tight">{current.title}</h1><div className="mt-3 text-[11px] text-tertiary">{current.updatedAt ? `更新于 ${new Date(current.updatedAt).toLocaleString()}` : section}{current.stale ? " · 来源已过期或已移除" : ""}</div>
          {current.sourcePath ? <p className="mt-2 break-all text-[11px] text-tertiary">{current.sourcePath}</p> : null}{current.hash ? <p className="mt-1 break-all text-[11px] text-tertiary">版本 {current.hash.slice(0, 12)}</p> : null}
          <div className="mt-9">{current.kind === "source" ? <pre className="whitespace-pre-wrap break-words font-sans text-[14px] leading-7 text-primary">{current.content}</pre> : <KnowledgeMarkdown content={current.content} />}</div>
          {current.citations.length === 0 ? null : <section className="mt-10 border-t border-divider pt-5"><h2 className="text-[12px] font-medium text-secondary">引用来源</h2>{current.citations.map((citation, index) => <button key={`${citation.sourceId}:${citation.hash}:${index}`} className="mt-2 block w-full rounded-lg px-2 py-2 text-left hover:bg-hover" onClick={() => open({ kind: "source", id: citation.sourceId, title: citation.title, stale: false }, citation.hash)}><span className="block text-[12px] font-medium text-primary">{citation.title}</span><span className="mt-1 block break-all text-[11px] text-tertiary">{citation.path}{citation.startLine === undefined ? "" : ` · 第 ${citation.startLine}${citation.endLine === undefined || citation.endLine === citation.startLine ? "" : `–${citation.endLine}`} 行`} · 版本 {citation.hash.slice(0, 12)}</span></button>)}</section>}
        </article>}
      </div>
    </section>
  </div>
}
