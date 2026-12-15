import { useEffect, useRef, useState, type KeyboardEvent } from "react"
import type { KnowledgeFolder, KnowledgeItem } from "@pi/shared-types"
import { useKnowledgeSearch } from "../hooks/useKnowledgeSearch.ts"
import { Icon } from "./Icon.tsx"
import { Button } from "./ui/Button.tsx"
import { Dialog } from "./ui/Dialog.tsx"

export function KnowledgeSearchDialog({ recent, folders, onClose, onOpen }: {
  readonly recent: readonly KnowledgeItem[]; readonly folders: readonly KnowledgeFolder[]
  readonly onClose: () => void; readonly onOpen: (item: KnowledgeItem) => void
}) {
  const [query, setQuery] = useState("")
  const [active, setActive] = useState(0)
  const input = useRef<HTMLInputElement>(null)
  const search = useKnowledgeSearch(query)
  const searching = query.trim().length > 0
  const items = searching ? search.results : recent
  const selected = Math.min(active, Math.max(0, items.length - 1))
  useEffect(() => { document.getElementById(`knowledge-search-result-${selected}`)?.scrollIntoView({ block: "nearest" }) }, [selected, items.length])
  const open = (item: KnowledgeItem): void => { onClose(); onOpen(item) }
  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>): void => {
    if (event.nativeEvent.isComposing) return
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault()
      if (items.length) setActive(value => (value + (event.key === "ArrowDown" ? 1 : -1) + items.length) % items.length)
    } else if (event.key === "Enter" && items[selected] !== undefined) { event.preventDefault(); open(items[selected]) }
  }
  return <Dialog title="搜索知识库" size="lg" className="knowledge-search-dialog" initialFocusRef={input} onClose={onClose} footer={<div className="knowledge-search-hints"><span>↑↓ 切换</span><span>↵ 打开</span><span>Esc 关闭</span></div>}>
    <div className="knowledge-search-field"><Icon name="search" className="size-4" /><input ref={input} role="combobox" aria-label="搜索知识库文档" aria-autocomplete="list" aria-expanded="true" aria-controls="knowledge-search-results" aria-activedescendant={items[selected] === undefined ? undefined : `knowledge-search-result-${selected}`} maxLength={200} placeholder="搜索文档标题或正文" value={query} onChange={event => { setQuery(event.target.value); setActive(0) }} onKeyDown={onKeyDown} />{query ? <Button variant="ghost" size="icon" aria-label="清除搜索" onClick={() => { setQuery(""); setActive(0); input.current?.focus() }}><Icon name="close" className="size-3.5" /></Button> : null}</div>
    <div className="knowledge-search-content"><p className="knowledge-search-label">{searching ? `搜索结果${search.loading ? "" : `（${items.length}）`}` : "最近访问"}</p>
      <div id="knowledge-search-results" role="listbox" aria-label={searching ? "搜索结果" : "最近访问"} aria-busy={search.loading} className="knowledge-search-results">
        {search.error ? <p role="alert" className="knowledge-search-message">{search.error}</p> : search.loading ? <p role="status" className="knowledge-search-message">正在搜索…</p> : items.length === 0 ? <p className="knowledge-search-message">{searching ? "没有找到相关内容。" : "打开文档后，最近访问会显示在这里。"}</p> : items.map((item, index) => {
          const folder = folders.find(value => value.id === item.folderId)
          const location = item.kind === "document" ? `文档${folder ? ` / ${folder.name}` : ""}` : item.kind === "wiki" ? "文档 Wiki" : "原始资料"
          return <button type="button" role="option" aria-selected={index === selected} id={`knowledge-search-result-${index}`} key={`${item.kind}:${item.id}`} tabIndex={-1} className="knowledge-search-result" onMouseMove={() => setActive(index)} onClick={() => open(item)}>
            <Icon name={item.kind === "wiki" ? "knowledge" : "file"} className="mt-0.5 size-4 text-secondary" /><span className="min-w-0 flex-1"><span className="knowledge-search-result-title">{item.title}</span><span className="knowledge-search-result-location">{location}{item.stale ? " · 来源已过期" : ""}</span>{"excerpt" in item && typeof item.excerpt === "string" && item.excerpt ? <span className="knowledge-search-result-excerpt">{item.excerpt}</span> : null}</span>
          </button>
        })}
        {searching && search.truncated ? <p className="knowledge-search-message">结果较多，请输入更具体的关键词。</p> : null}
      </div>
    </div>
  </Dialog>
}
