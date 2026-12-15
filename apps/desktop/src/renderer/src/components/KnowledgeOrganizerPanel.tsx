import { useState } from "react"
import type { KnowledgeOrganizeJob } from "@pi/shared-types"
import type { useKnowledgeOrganizer } from "../hooks/useKnowledgeOrganizer.ts"
import { Button } from "./ui/Button.tsx"
import { ConfirmDialog } from "./ConfirmDialog.tsx"
import { Icon } from "./Icon.tsx"

type Organizer = ReturnType<typeof useKnowledgeOrganizer>
const labels: Record<KnowledgeOrganizeJob["status"], string> = { queued: "等待整理", running: "正在整理", ready: "正在保存知识", failed: "整理失败", applied: "已更新知识", dismissed: "已忽略" }
const priority: Record<KnowledgeOrganizeJob["status"], number> = { failed: 0, running: 1, ready: 2, queued: 3, applied: 4, dismissed: 5 }

export function KnowledgeOrganizerPanel({ organizer, onOpenDocument, onOpenWiki }: { readonly organizer: Organizer; readonly onOpenDocument: (id: string) => void; readonly onOpenWiki: (id: string) => void }) {
  const [confirm, setConfirm] = useState(false)
  const jobs = [...organizer.jobs].sort((a, b) => priority[a.status] - priority[b.status])
  return <div className="knowledge-page knowledge-organizer">
    {confirm ? <ConfirmDialog title="开启自动整理" description="开启后，当前和以后保存的文档会发送给当前默认模型进行整理，可能产生模型费用。整理结果会自动更新到文档 Wiki，原文保持不变。" confirmLabel="开启" onCancel={() => setConfirm(false)} onConfirm={() => { setConfirm(false); void organizer.enable(true) }} /> : null}
    <div className="knowledge-organizer-heading"><div><p className="knowledge-page-label">知识库 / 知识整理</p><h1 className="knowledge-document-title">知识整理</h1><p className="knowledge-organizer-description">文档整理完成后会自动更新到「文档 Wiki」，原文会保留。</p></div>
      <Button variant="secondary" size="sm" disabled={organizer.busy} onClick={() => organizer.enabled ? void organizer.enable(false) : setConfirm(true)}>{organizer.enabled ? "关闭自动整理" : "开启自动整理"}</Button></div>
    <p className="knowledge-organizer-hint">{organizer.enabled ? "自动整理已开启；关闭后已排队的任务仍会执行。" : "自动整理已关闭。打开文档后可手动整理。"}</p>
    {organizer.error ? <p role="alert" className="knowledge-notice"><Icon name="alert" className="size-4" />{organizer.error}</p> : null}
    {jobs.length === 0 ? <div className="knowledge-organizer-empty"><Icon name="knowledge" className="size-5" /><p>暂无整理记录</p><span>打开一篇文档，选择「整理为知识」，或开启自动整理。</span></div> : <div className="knowledge-organizer-list">{jobs.map(job => <section className="knowledge-organizer-item" key={job.documentId}>
      <div className="knowledge-organizer-row"><div className="min-w-0 flex-1"><button className="knowledge-organizer-title" onClick={() => onOpenDocument(job.documentId)}>{job.documentTitle}</button><p className="knowledge-organizer-meta">{labels[job.status]} · {new Date(job.updatedAt).toLocaleString()}{job.model ? ` · ${job.model}` : ""}</p></div>
        {job.status === "applied" && job.wikiId !== undefined ? <Button variant="ghost" size="sm" onClick={() => onOpenWiki(job.wikiId!)}>查看知识</Button> : null}
        {job.status === "failed" ? <Button variant="ghost" size="sm" disabled={organizer.busy} onClick={() => void organizer.enqueue(job.documentId)}>重试</Button> : null}
      </div>
      {job.error ? <p className="knowledge-organizer-meta" role="alert">{job.error}</p> : null}
    </section>)}</div>}
  </div>
}
