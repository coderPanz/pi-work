import { useCallback, useState } from "react"
import type { KnowledgeItem } from "@pi/shared-types"
import type { useKnowledge } from "../hooks/useKnowledge.ts"
import { ActionMenu, ActionMenuItem } from "./ActionMenu.tsx"
import { Icon } from "./Icon.tsx"
import { Button } from "./ui/Button.tsx"
import { KnowledgeListItem, type KnowledgeAction } from "./KnowledgeListItem.tsx"
import { KnowledgeSearchDialog } from "./KnowledgeSearchDialog.tsx"

type Knowledge = ReturnType<typeof useKnowledge>
export function KnowledgeSidebar({ knowledge, editingId, organizing, showingCards, onOrganizer, onCards, onBrowse, onOpen, onCreate, onImport, onCreateFolder, onAction }: {
  readonly knowledge: Knowledge; readonly editingId?: string; readonly organizing: boolean; readonly showingCards: boolean
  readonly onOrganizer: () => void; readonly onCards: () => void; readonly onBrowse: () => void; readonly onOpen: (item: KnowledgeItem) => void
  readonly onCreate: (folderId?: string) => void; readonly onImport: () => void; readonly onCreateFolder: () => void
  readonly onAction: (item: KnowledgeItem, action: KnowledgeAction) => void
}) {
  const [searchOpen, setSearchOpen] = useState(false)
  const [expanded, setExpanded] = useState<Record<string, boolean>>({ documents: true, recent: false, wiki: true, source: true })
  const [menu, setMenu] = useState<DOMRect>()
  const closeMenu = useCallback(() => setMenu(undefined), [])
  const toggle = (key: string): void => setExpanded(value => ({ ...value, [key]: !value[key] }))
  const selected = (item: KnowledgeItem): boolean => !organizing && !showingCards && (editingId === item.id || (knowledge.document?.id === item.id && knowledge.document.kind === item.kind))
  const row = (item: KnowledgeItem, nested = false) => <KnowledgeListItem key={`${item.kind}:${item.id}`} item={item} selected={selected(item)} nested={nested} onOpen={() => onOpen(item)} onAction={onAction} />
  const createFolder = (): void => { setExpanded(value => ({ ...value, documents: true })); onCreateFolder() }
  const docs = knowledge.items?.filter(item => item.kind === "document") ?? []
  const wiki = knowledge.items?.filter(item => item.kind === "wiki") ?? []
  const sources = knowledge.items?.filter(item => item.kind === "source") ?? []
  const visibleFolders = new Set(knowledge.folders.map(folder => folder.id))
  const root = docs.filter(item => item.folderId === undefined || !visibleFolders.has(item.folderId))
  return <aside aria-label="知识库导航" className="knowledge-sidebar">
    <div className="knowledge-sidebar-header pi-titlebar"><span className="min-w-0 flex-1 text-[14px] font-semibold">知识库</span><Button variant="ghost" size="icon" aria-label="搜索知识库" data-tooltip="搜索知识库" aria-haspopup="dialog" aria-expanded={searchOpen} onClick={() => setSearchOpen(true)}><Icon name="search" className="size-4" /></Button></div>
    {searchOpen ? <KnowledgeSearchDialog recent={knowledge.recent} folders={knowledge.folders} onClose={() => setSearchOpen(false)} onOpen={onOpen} /> : null}
    <div className="knowledge-navigation min-h-0 flex-1 overflow-y-auto" aria-busy={knowledge.loading}>
      <button type="button" data-knowledge-create="" aria-haspopup="menu" aria-expanded={menu !== undefined} className="knowledge-nav-button" onClick={event => setMenu(event.currentTarget.getBoundingClientRect())}><Icon name="new-conversation" className="size-4" /><span className="flex-1">新建</span><Icon name="chevron" className="size-3.5 rotate-90" /></button>
      {menu === undefined ? null : <ActionMenu anchor={menu} height={112} label="新建知识" triggerSelector="[data-knowledge-create]" onClose={closeMenu}>
        <ActionMenuItem icon="file" label="Markdown 文档" hint="新建 Markdown 文档" onClick={() => { closeMenu(); onCreate() }} />
        <ActionMenuItem icon="upload" label="导入本地文件" hint="导入 Markdown、HTML 或文本；HTML 转为 Markdown" onClick={() => { closeMenu(); onImport() }} />
        <ActionMenuItem icon="folder" label="新建文件夹" hint="创建文档文件夹" onClick={() => { closeMenu(); createFolder() }} />
      </ActionMenu>}
      {knowledge.error ? <p role="alert" className="knowledge-sidebar-error"><Icon name="alert" className="mt-0.5 size-3.5" /><span>{knowledge.error}</span></p> : null}
      <button className="knowledge-nav-button" aria-expanded={expanded.recent} onClick={() => { onBrowse(); toggle("recent") }}><Icon name="clock" className="size-4" /><span className="flex-1">最近访问</span><Icon name="chevron" className={`size-3.5 transition-transform ${expanded.recent ? "rotate-90" : ""}`} /></button>
      {expanded.recent ? <div className="knowledge-tree">{knowledge.recent.length ? knowledge.recent.map(item => row(item)) : <p className="knowledge-group-empty">打开文档后，可在这里快速找到。</p>}</div> : null}
      <div className="knowledge-nav-row"><button className="knowledge-nav-button" aria-expanded={expanded.documents} onClick={() => { onBrowse(); toggle("documents") }}><Icon name="folder" className="size-4" /><span className="flex-1">文档</span><Icon name="chevron" className={`size-3.5 transition-transform ${expanded.documents ? "rotate-90" : ""}`} /></button><Button variant="ghost" size="icon" className="knowledge-nav-action" aria-label="新建文件夹" data-tooltip="新建文件夹" disabled={knowledge.busy} onClick={createFolder}><Icon name="plus" className="size-4" /></Button></div>
      {expanded.documents ? <div className="knowledge-tree">
          {knowledge.folders.map(folder => {
            const inside = docs.filter(item => item.folderId === folder.id)
            if (knowledge.query && inside.length === 0) return null
            const isOpen = expanded[folder.id] ?? true
            return <div key={folder.id}><div className="knowledge-folder"><button aria-expanded={isOpen} className="knowledge-folder-toggle" onClick={() => setExpanded(value => ({ ...value, [folder.id]: !isOpen }))}><Icon name="chevron" className={`size-3 transition-transform ${isOpen ? "rotate-90" : ""}`} /><Icon name={isOpen ? "folder-open" : "folder"} className="size-3.5 text-secondary" /><span className="min-w-0 flex-1 truncate" title={folder.name}>{folder.name}</span><span className="knowledge-count">{inside.length}</span></button><Button variant="ghost" size="icon" aria-label={`在${folder.name}中新建文档`} className="knowledge-folder-action" onClick={() => onCreate(folder.id)}><Icon name="plus" className="size-3.5" /></Button></div>{isOpen ? inside.map(item => row(item, true)) : null}</div>
          })}
          {root.map(item => row(item))}
          {!knowledge.loading && knowledge.items !== undefined && !knowledge.query && docs.length === 0 && knowledge.folders.length === 0 ? <p className="knowledge-group-empty">还没有文档，选择「新建」开始。</p> : null}
          <button type="button" className="knowledge-nav-button" aria-current={showingCards ? "page" : undefined} onClick={onCards}><Icon name="knowledge" className="size-4" /><span className="flex-1">知识卡片</span><Icon name="chevron" className="size-3.5" /></button>
          <div className="knowledge-nav-row"><button className="knowledge-nav-button" aria-expanded={expanded.wiki} onClick={() => { onBrowse(); toggle("wiki") }}><Icon name="knowledge" className="size-4" /><span className="flex-1">文档 Wiki</span><Icon name="chevron" className={`size-3.5 transition-transform ${expanded.wiki ? "rotate-90" : ""}`} /></button><Button variant="ghost" size="icon" className="knowledge-nav-action" aria-label="知识整理" data-tooltip="知识整理" aria-pressed={organizing} onClick={onOrganizer}><Icon name="gear" className="size-4" /></Button></div>
          {expanded.wiki ? <div className="knowledge-tree">{wiki.map(item => row(item))}{!knowledge.loading && knowledge.items !== undefined && !knowledge.query && wiki.length === 0 ? <p className="knowledge-group-empty">整理文档后，知识会出现在这里。</p> : null}</div> : null}
      </div> : null}
      {sources.length ? <><button className="knowledge-nav-button" aria-expanded={expanded.source} onClick={() => { onBrowse(); toggle("source") }}><Icon name="file" className="size-4" /><span className="flex-1">原始资料</span><Icon name="chevron" className={`size-3.5 transition-transform ${expanded.source ? "rotate-90" : ""}`} /></button>{expanded.source ? <div className="knowledge-tree">{sources.map(item => row(item))}</div> : null}</> : null}
      {knowledge.nextOffset === null ? null : <button className="knowledge-load-more" disabled={knowledge.loading} onClick={knowledge.more}>{knowledge.loading ? "加载中…" : "加载更多"}</button>}
      {knowledge.truncated ? <p className="knowledge-group-empty">结果已截断，请缩小搜索范围。</p> : null}
    </div>
    <div className="knowledge-sidebar-footer" role="status" aria-live="polite">{knowledge.loading || knowledge.busy || knowledge.saving ? <><Icon name="refresh" className="knowledge-spin size-3" />{knowledge.busy || knowledge.saving ? "正在更新知识库…" : "正在加载知识库…"}</> : <><Icon name="knowledge" className="size-3" />文档与知识保存在本地</>}</div>
  </aside>
}
