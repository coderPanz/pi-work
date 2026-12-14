import { useCallback, useState } from "react"
import type { KnowledgeItem, KnowledgeSearchItem } from "@pi/shared-types"
import { ActionMenu, ActionMenuItem } from "./ActionMenu.tsx"
import { Icon } from "./Icon.tsx"

export type KnowledgeAction = "rename" | "copy" | "move" | "delete"

export function KnowledgeListItem({ item, selected, nested, onOpen, onAction }: {
  readonly item: KnowledgeItem | KnowledgeSearchItem; readonly selected: boolean; readonly nested?: boolean
  readonly onOpen: () => void; readonly onAction: (item: KnowledgeItem, action: KnowledgeAction) => void
}) {
  const [anchor, setAnchor] = useState<DOMRect>()
  const closeMenu = useCallback(() => setAnchor(undefined), [])
  return <div className={`group/kb flex items-start rounded-lg ${selected ? "bg-selection" : "hover:bg-hover"}`}>
    <button type="button" aria-current={selected ? "page" : undefined} className={`flex min-w-0 flex-1 items-start gap-2 py-2 pr-1 text-left text-[12px] ${nested ? "pl-8" : "pl-3"}`} onClick={onOpen}>
      <Icon name={item.kind === "wiki" ? "knowledge" : "file"} className="mt-0.5 size-3.5 text-tertiary" />
      <span className="min-w-0 flex-1"><span className="block truncate text-primary">{item.title}</span>{item.stale ? <span className="mt-1 block text-[11px] text-tertiary">来源已过期</span> : null}{"excerpt" in item && item.excerpt ? <span className="mt-1 block truncate text-[11px] text-tertiary">{item.excerpt}</span> : null}</span>
    </button>
    {item.kind === "document" ? <>
      <button type="button" data-knowledge-item-menu="" aria-label={`${item.title} 的操作`} aria-haspopup="menu" aria-expanded={anchor !== undefined} className={`mr-1 mt-1 flex size-7 shrink-0 items-center justify-center rounded-md text-tertiary hover:bg-surface hover:text-primary focus-visible:opacity-100 ${selected || anchor !== undefined ? "opacity-100" : "opacity-0 group-hover/kb:opacity-100"}`} onClick={event => { const rect = event.currentTarget.getBoundingClientRect(); setAnchor(current => current === undefined ? rect : undefined) }}><Icon name="more" className="size-4" /></button>
      {anchor === undefined ? null : <ActionMenu anchor={anchor} height={148} label={`${item.title} 的操作`} triggerSelector="[data-knowledge-item-menu]" align="end" onClose={closeMenu}>
        <ActionMenuItem icon="pencil" label="重命名" hint="重命名文档" onClick={() => { closeMenu(); onAction(item, "rename") }} />
        <ActionMenuItem icon="copy" label="复制文档" hint="创建文档副本" onClick={() => { closeMenu(); onAction(item, "copy") }} />
        <ActionMenuItem icon="folder" label="移动到" hint="移动文档到文件夹" onClick={() => { closeMenu(); onAction(item, "move") }} />
        <ActionMenuItem icon="trash" label="删除" hint="删除文档" danger onClick={() => { closeMenu(); onAction(item, "delete") }} />
      </ActionMenu>}
    </> : null}
  </div>
}
