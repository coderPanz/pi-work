import type { KnowledgeRelated } from "@pi/shared-types"
import { Icon } from "./Icon.tsx"

export function KnowledgeRelations({ related, truncated, onOpen }: {
  readonly related: readonly KnowledgeRelated[]
  readonly truncated?: boolean
  readonly onOpen: (item: KnowledgeRelated) => void
}) {
  if (related.length === 0) return null
  return <section className="knowledge-citations">
    <h2><Icon name="knowledge" className="size-3.5" />关联内容<span>{related.length}{truncated ? "+" : ""}</span></h2>
    {related.map(item => <button key={`${item.kind}:${item.id}`} className="knowledge-citation" onClick={() => onOpen(item)}>
      <Icon name={item.kind === "document" ? "file" : "knowledge"} className="mt-0.5 size-4 text-secondary" />
      <span className="min-w-0 flex-1">
        <span className="block text-[12px] font-medium text-primary">{item.title}</span>
        <span className="mt-1 block text-[11px] text-secondary">{item.direction === "both" ? "互相关联" : item.direction === "incoming" ? "引用了当前内容" : "当前内容引用"}{item.stale ? " · 来源已过期" : ""}</span>
      </span>
      <Icon name="chevron" className="mt-0.5 size-3.5 text-secondary" />
    </button>)}
  </section>
}
