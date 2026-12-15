import { useCallback, useState } from "react"
import type { KnowledgeItem, KnowledgeSearchItem } from "@pi/shared-types"
import { ActionMenu, ActionMenuItem } from "./ActionMenu.tsx"
import { Icon } from "./Icon.tsx"
import { Button } from "./ui/Button.tsx"

export type KnowledgeAction = "rename" | "copy" | "move" | "delete"

export function KnowledgeListItem({ item, selected, nested, onOpen, onAction }: {
  readonly item: KnowledgeItem | KnowledgeSearchItem; readonly selected: boolean; readonly nested?: boolean
  readonly onOpen: () => void; readonly onAction: (item: KnowledgeItem, action: KnowledgeAction) => void
}) {
  const [anchor, setAnchor] = useState<DOMRect>()
  const closeMenu = useCallback(() => setAnchor(undefined), [])
  return <div className="knowledge-item" data-selected={selected} data-nested={nested ?? false}>
    <button type="button" aria-current={selected ? "page" : undefined} className="knowledge-item-open" onClick={onOpen}>
      <Icon name={item.kind === "wiki" ? "knowledge" : "file"} className="knowledge-item-icon mt-0.5 size-3.5" />
      <span className="min-w-0 flex-1"><span className="knowledge-item-title block truncate" title={item.title}>{item.title}</span>{item.stale ? <span className="knowledge-item-stale"><Icon name="alert" className="size-3" />来源已过期</span> : null}{"excerpt" in item && item.excerpt ? <span className="mt-1 block truncate text-[11px] text-secondary">{item.excerpt}</span> : null}</span>
    </button>
    {item.kind === "document" ? <>
      <Button variant="ghost" size="icon" type="button" data-knowledge-item-menu="" aria-label={`${item.title} 的操作`} aria-haspopup="menu" aria-expanded={anchor !== undefined} className="knowledge-item-action" onClick={event => { const rect = event.currentTarget.getBoundingClientRect(); setAnchor(current => current === undefined ? rect : undefined) }}><Icon name="more" className="size-4" /></Button>
      {anchor === undefined ? null : <ActionMenu anchor={anchor} height={148} label={`${item.title} 的操作`} triggerSelector="[data-knowledge-item-menu]" align="end" onClose={closeMenu}>
        <ActionMenuItem icon="pencil" label="重命名" hint="重命名文档" onClick={() => { closeMenu(); onAction(item, "rename") }} />
        <ActionMenuItem icon="copy" label="复制文档" hint="创建文档副本" onClick={() => { closeMenu(); onAction(item, "copy") }} />
        <ActionMenuItem icon="folder" label="移动到" hint="移动文档到文件夹" onClick={() => { closeMenu(); onAction(item, "move") }} />
        <ActionMenuItem icon="trash" label="删除" hint="删除文档" danger onClick={() => { closeMenu(); onAction(item, "delete") }} />
      </ActionMenu>}
    </> : null}
  </div>
}
