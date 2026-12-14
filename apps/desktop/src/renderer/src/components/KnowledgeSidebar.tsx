import { useCallback, useState, type FormEvent } from "react"
import type { KnowledgeItem } from "@pi/shared-types"
import type { useKnowledge } from "../hooks/useKnowledge.ts"
import { ActionMenu, ActionMenuItem } from "./ActionMenu.tsx"
import { Icon } from "./Icon.tsx"
import { KnowledgeListItem, type KnowledgeAction } from "./KnowledgeListItem.tsx"

type Knowledge = ReturnType<typeof useKnowledge>
export function KnowledgeSidebar({ knowledge, editing, onOpen, onCreate, onImport, onCreateFolder, onAction, onWikiCreate, onRefresh }: {
  readonly knowledge: Knowledge; readonly editing: boolean
  readonly onOpen: (item: KnowledgeItem) => void; readonly onCreate: (folderId?: string) => void; readonly onImport: () => void
  readonly onCreateFolder: () => void; readonly onAction: (item: KnowledgeItem, action: KnowledgeAction) => void; readonly onWikiCreate: () => void; readonly onRefresh: () => void
}) {
  const [mode, setMode] = useState<"all" | "recent">("all")
  const [searchOpen, setSearchOpen] = useState(false)
  const [expanded, setExpanded] = useState<Record<string, boolean>>({ mine: true, wiki: true, source: true })
  const [menu, setMenu] = useState<{ anchor: DOMRect; group: boolean }>()
  const closeMenu = useCallback(() => setMenu(undefined), [])
  const toggle = (key: string): void => setExpanded(value => ({ ...value, [key]: !(value[key] ?? true) }))
  const selected = (item: KnowledgeItem): boolean => !editing && knowledge.document?.id === item.id && knowledge.document.kind === item.kind
  const row = (item: KnowledgeItem, nested = false) => <KnowledgeListItem key={`${item.kind}:${item.id}`} item={item} selected={selected(item)} nested={nested} onOpen={() => onOpen(item)} onAction={onAction} />
  const search = (event: FormEvent): void => { event.preventDefault(); setMode("all"); knowledge.search(knowledge.searchText) }
  const reset = (): void => { setMode("all"); knowledge.search("") }
  const docs = knowledge.items?.filter(item => item.kind === "document") ?? []
  const wiki = knowledge.items?.filter(item => item.kind === "wiki") ?? []
  const sources = knowledge.items?.filter(item => item.kind === "source") ?? []
  const visibleFolders = new Set(knowledge.folders.map(folder => folder.id))
  const root = docs.filter(item => item.folderId === undefined || !visibleFolders.has(item.folderId))
  return <aside aria-label="知识库导航" className="flex w-[min(300px,42%)] min-w-[200px] shrink-0 flex-col border-r border-divider bg-sidebar">
    <div className="pi-titlebar flex h-14 shrink-0 items-center gap-2 border-b border-divider px-4"><span className="min-w-0 flex-1 text-[14px] font-semibold">知识库</span><button aria-label="搜索知识库" className="rounded-md p-1.5 text-tertiary hover:bg-hover hover:text-primary" onClick={() => setSearchOpen(value => !value)}><Icon name="search" className="size-4" /></button><button aria-label="刷新知识库" className="rounded-md p-1.5 text-tertiary hover:bg-hover hover:text-primary disabled:opacity-50" disabled={knowledge.loading || knowledge.busy} onClick={onRefresh}><Icon name="refresh" className="size-3.5" /></button></div>
    {searchOpen || knowledge.query ? <form className="flex gap-1 px-3 pt-3" onSubmit={search}><label htmlFor="knowledge-search" className="sr-only">搜索知识库</label><input id="knowledge-search" className="pi-field min-w-0 flex-1" placeholder="搜索标题或正文" value={knowledge.searchText} onChange={event => knowledge.setSearchText(event.target.value)} /><button className="rounded-md px-2 text-[12px] text-secondary hover:bg-hover" type="submit">搜索</button>{knowledge.query ? <button className="rounded-md p-1 text-tertiary hover:bg-hover" type="button" aria-label="清除搜索" onClick={reset}><Icon name="close" className="size-3.5" /></button> : null}</form> : null}
    <div className="shrink-0 space-y-0.5 px-2 py-3">
      <button type="button" data-knowledge-create="" aria-haspopup="menu" aria-expanded={menu?.group === false} className="flex w-full items-center gap-2.5 rounded-lg px-3 py-2 text-left text-[13px] font-medium text-primary hover:bg-hover" onClick={event => setMenu({ anchor: event.currentTarget.getBoundingClientRect(), group: false })}><Icon name="plus" className="size-4" />新建</button>
      <button className={`flex w-full items-center gap-2.5 rounded-lg px-3 py-2 text-left text-[13px] ${mode === "recent" ? "bg-selection text-primary" : "text-secondary hover:bg-hover hover:text-primary"}`} onClick={() => { setMode("recent"); knowledge.setSearchText(""); if (knowledge.query) knowledge.search("") }}><Icon name="clock" className="size-4" />最近</button>
      <button className={`flex w-full items-center gap-2.5 rounded-lg px-3 py-2 text-left text-[13px] ${mode === "all" && !knowledge.query ? "text-primary" : "text-secondary hover:bg-hover hover:text-primary"}`} onClick={reset}><Icon name="folder" className="size-4" />全部文档</button>
    </div>
    {menu === undefined ? null : <ActionMenu anchor={menu.anchor} height={menu.group ? 112 : 80} label="新建知识" triggerSelector="[data-knowledge-create]" onClose={closeMenu}>
      <ActionMenuItem icon="file" label="Markdown 文档" hint="新建 Markdown 文档" onClick={() => { closeMenu(); onCreate() }} />
      <ActionMenuItem icon="upload" label="导入本地文件" hint="导入本地 Markdown 或文本" onClick={() => { closeMenu(); onImport() }} />
      {menu.group ? <ActionMenuItem icon="folder" label="新建文件夹" hint="创建文档文件夹" onClick={() => { closeMenu(); onCreateFolder() }} /> : null}
    </ActionMenu>}
    <div className="min-h-0 flex-1 overflow-y-auto px-2 pb-5">
      {knowledge.error ? <p role="alert" className="mx-2 mb-3 break-words text-[11px] leading-5 text-danger">{knowledge.error}</p> : null}
      {mode === "recent" ? <><p className="px-3 pb-2 pt-2 text-[11px] font-medium text-tertiary">最近访问</p>{knowledge.recent.length ? knowledge.recent.map(item => row(item)) : <p className="px-3 py-2 text-[12px] text-tertiary">还没有访问过文档。</p>}</> : <>
        {knowledge.query ? <p className="px-3 py-2 text-[11px] text-tertiary">搜索结果：{knowledge.query}</p> : null}
        <div className="flex items-center px-2 pt-3"><button className="flex min-w-0 flex-1 items-center gap-1 py-1 text-left text-[11px] font-medium text-tertiary hover:text-primary" aria-expanded={expanded.mine ?? true} onClick={() => toggle("mine")}><Icon name="chevron" className={`size-3 transition-transform ${(expanded.mine ?? true) ? "rotate-90" : ""}`} />我的文档</button><button data-knowledge-create="" aria-label="我的文档操作" aria-haspopup="menu" className="rounded-md p-1 text-tertiary hover:bg-hover hover:text-primary" onClick={event => setMenu({ anchor: event.currentTarget.getBoundingClientRect(), group: true })}><Icon name="plus" className="size-3.5" /></button></div>
        {(expanded.mine ?? true) ? <>
          {knowledge.folders.map(folder => {
            const inside = docs.filter(item => item.folderId === folder.id)
            if (knowledge.query && inside.length === 0) return null
            const isOpen = expanded[folder.id] ?? true
            return <div key={folder.id}><div className="group/folder flex items-center rounded-lg hover:bg-hover"><button aria-expanded={isOpen} className="flex min-w-0 flex-1 items-center gap-1.5 px-3 py-2 text-left text-[12px] text-secondary hover:text-primary" onClick={() => toggle(folder.id)}><Icon name="chevron" className={`size-3 ${isOpen ? "rotate-90" : ""}`} /><Icon name={isOpen ? "folder-open" : "folder"} className="size-3.5 text-tertiary" /><span className="truncate">{folder.name}</span></button><button aria-label={`在${folder.name}中新建文档`} className="mr-1 rounded-md p-1 text-tertiary opacity-0 hover:bg-surface hover:text-primary focus-visible:opacity-100 group-hover/folder:opacity-100" onClick={() => onCreate(folder.id)}><Icon name="plus" className="size-3.5" /></button></div>{isOpen ? inside.map(item => row(item, true)) : null}</div>
          })}
          {root.map(item => row(item))}
          {!knowledge.query && docs.length === 0 && knowledge.folders.length === 0 ? <p className="px-5 py-2 text-[11px] text-tertiary">还没有文档</p> : null}
        </> : null}
        <div className="mt-3 flex items-center px-2"><button className="flex flex-1 items-center gap-1 py-1 text-left text-[11px] font-medium text-tertiary hover:text-primary" aria-expanded={expanded.wiki ?? true} onClick={() => toggle("wiki")}><Icon name="chevron" className={`size-3 ${(expanded.wiki ?? true) ? "rotate-90" : ""}`} />Agent Wiki</button><button aria-label="在对话中创建 Wiki" data-tooltip="在对话中创建 Wiki" className="rounded-md p-1 text-tertiary hover:bg-hover hover:text-primary" onClick={onWikiCreate}><Icon name="plus" className="size-3.5" /></button></div>
        {(expanded.wiki ?? true) ? wiki.map(item => row(item)) : null}
        {sources.length ? <><button className="mt-3 flex w-full items-center gap-1 px-2 py-1 text-left text-[11px] font-medium text-tertiary hover:text-primary" aria-expanded={expanded.source ?? true} onClick={() => toggle("source")}><Icon name="chevron" className={`size-3 ${(expanded.source ?? true) ? "rotate-90" : ""}`} />原始资料</button>{(expanded.source ?? true) ? sources.map(item => row(item)) : null}</> : null}
        {knowledge.items?.length === 0 && knowledge.query ? <p className="px-3 py-4 text-[12px] text-tertiary">没有找到相关内容。</p> : null}
        {knowledge.nextOffset === null ? null : <button className="mt-2 px-3 py-1 text-[11px] text-secondary hover:text-primary" disabled={knowledge.loading} onClick={knowledge.more}>加载更多</button>}
        {knowledge.truncated ? <p className="px-3 py-2 text-[11px] leading-5 text-tertiary">结果已截断，请缩小搜索范围。</p> : null}
      </>}
    </div>
  </aside>
}
