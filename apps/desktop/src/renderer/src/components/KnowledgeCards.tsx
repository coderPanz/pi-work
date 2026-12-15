import type { KnowledgeCard } from "@pi/shared-types"
import { useKnowledgeCards } from "../hooks/useKnowledgeCards.ts"
import { Icon } from "./Icon.tsx"
import { Button } from "./ui/Button.tsx"

export function KnowledgeCards({ refreshKey, onOpen }: { readonly refreshKey: string; readonly onOpen: (card: KnowledgeCard) => void }) {
  const { cards, nextOffset, loading, error, load } = useKnowledgeCards(refreshKey)
  return <div className="knowledge-page knowledge-cards-page">
    <p className="knowledge-page-label">知识库 / 文档</p>
    <h1 className="knowledge-document-title">知识卡片</h1>
    <p className="knowledge-cards-description">快速浏览文档要点，点击卡片查看原文。</p>
    {error ? <p role="alert" className="knowledge-notice">{error}</p> : null}
    {cards.length === 0 && !loading && !error ? <p className="knowledge-cards-empty">整理文档后，知识卡片会出现在这里。</p> : <div className="knowledge-cards-list">{cards.map(card => <button key={card.id} type="button" className="knowledge-card" onClick={() => onOpen(card)}>
      <span className="knowledge-card-icon"><Icon name="file" className="size-4" /></span>
      <span className="min-w-0 flex-1"><span className="knowledge-card-title">{card.title}</span><span className="knowledge-card-summary">{card.summary}</span><span className="knowledge-card-meta">{card.stale ? "来源已更新 · " : ""}{card.target.kind === "source" ? "查看来源快照" : "查看原文"}</span></span>
      <Icon name="chevron" className="mt-0.5 size-4 text-secondary" />
    </button>)}</div>}
    {loading ? <p className="knowledge-cards-empty" role="status">正在加载知识卡片…</p> : nextOffset === null ? null : <Button variant="ghost" size="sm" onClick={() => void load(nextOffset)}>加载更多</Button>}
  </div>
}
