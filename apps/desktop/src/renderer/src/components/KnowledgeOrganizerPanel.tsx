import { useEffect, useState } from "react"
import type { KnowledgeOrganizeJob } from "@pi/shared-types"
import type { useKnowledgeOrganizer } from "../hooks/useKnowledgeOrganizer.ts"
import { Button } from "./ui/Button.tsx"
import { Select } from "./ui/Select.tsx"
import { Input } from "./ui/Input.tsx"
import { ConfirmDialog } from "./ConfirmDialog.tsx"
import { Icon } from "./Icon.tsx"
import { invoke } from "../ipc.ts"

type Organizer = ReturnType<typeof useKnowledgeOrganizer>
const labels: Record<KnowledgeOrganizeJob["status"], string> = { queued: "等待整理", running: "正在整理", ready: "正在保存知识", failed: "整理失败", applied: "已更新知识", dismissed: "已忽略" }
const priority: Record<KnowledgeOrganizeJob["status"], number> = { failed: 0, running: 1, ready: 2, queued: 3, applied: 4, dismissed: 5 }

export function KnowledgeOrganizerPanel({ organizer, onOpenDocument, onOpenWiki }: { readonly organizer: Organizer; readonly onOpenDocument: (id: string) => void; readonly onOpenWiki: (id: string) => void }) {
  const [confirm, setConfirm] = useState(false)
  const [confirmOnDemand, setConfirmOnDemand] = useState(false)
  const [models, setModels] = useState<readonly { id: string; name: string }[]>([])
  const [selectedModel, setSelectedModel] = useState(organizer.modelId ?? "")
  const [limit, setLimit] = useState(String(organizer.dailyTokenLimit))
  useEffect(() => { setSelectedModel(organizer.modelId ?? "") }, [organizer.modelId])
  useEffect(() => { setLimit(String(organizer.dailyTokenLimit)) }, [organizer.dailyTokenLimit])
  useEffect(() => { void invoke("model.get", {}).then(result => setModels(result.models)).catch(() => {}) }, [])
  const limitValue = Number(limit)
  const invalidLimit = !/^\d+$/.test(limit) || !Number.isSafeInteger(limitValue) || limitValue > 100_000_000
  const jobs = [...organizer.jobs].sort((a, b) => priority[a.status] - priority[b.status])
  return <div className="knowledge-page knowledge-organizer">
    {confirm ? <ConfirmDialog title="开启自动整理" description="开启后，当前和以后保存的文档会发送给整理模型，可能产生模型费用。整理结果会自动更新到文档 Wiki，原文保持不变。" confirmLabel="开启" onCancel={() => setConfirm(false)} onConfirm={() => { setConfirm(false); void organizer.enable(true) }} /> : null}
    {confirmOnDemand ? <ConfirmDialog title="开启按需整理" description="开启后，Agent 查询知识库时可将所选文档发送给整理模型，补建或更新 Wiki，可能产生模型费用。关闭后已排队的任务仍会执行。" confirmLabel="开启" onCancel={() => setConfirmOnDemand(false)} onConfirm={() => { setConfirmOnDemand(false); void organizer.enableOnDemand(true) }} /> : null}
    <div className="knowledge-organizer-heading"><div><p className="knowledge-page-label">知识库 / 知识整理</p><h1 className="knowledge-document-title">知识整理</h1><p className="knowledge-organizer-description">文档整理完成后会自动更新到「文档 Wiki」，原文会保留。</p></div>
      <div className="knowledge-organizer-toggles"><Button variant="secondary" size="sm" disabled={organizer.busy} onClick={() => organizer.onDemand ? void organizer.enableOnDemand(false) : setConfirmOnDemand(true)}>{organizer.onDemand ? "关闭按需整理" : "开启按需整理"}</Button><Button variant="secondary" size="sm" disabled={organizer.busy} onClick={() => organizer.enabled ? void organizer.enable(false) : setConfirm(true)}>{organizer.enabled ? "关闭自动整理" : "开启自动整理"}</Button></div></div>
    <p className="knowledge-organizer-hint">{organizer.enabled ? "自动整理已开启；编辑停止 1 分钟后合并整理，内容未变化时跳过。关闭后已排队的任务仍会执行。" : "自动整理已关闭。文档仍可搜索，打开文档后可手动整理。"}</p>
    <p className="knowledge-organizer-hint">{organizer.onDemand ? "按需整理已开启；Agent 可在查询时为所选文档补建或更新 Wiki。" : "按需整理已关闭；查询不会因此启动后台整理。"} 长文会分段整理，失败后可从已完成的分段重试。</p>
    <div className="knowledge-organizer-settings">
      <div className="workpi-field"><span className="workpi-field-label">整理模型</span><Select label="整理模型" value={selectedModel} options={[{ value: "", label: "跟随默认模型" }, ...models.map(model => ({ value: model.id, label: model.name }))]} onChange={setSelectedModel} searchable /></div>
      <Input label="每日 Token 提醒限额" inputMode="numeric" value={limit} onChange={event => setLimit(event.target.value)} error={invalidLimit ? "请输入 0 到 100000000 之间的整数。" : undefined} hint="0 表示不限制；达到限额后停止发起新请求。" />
      <Button variant="secondary" size="sm" disabled={organizer.busy || invalidLimit || (selectedModel === (organizer.modelId ?? "") && limitValue === organizer.dailyTokenLimit)} onClick={() => void organizer.configure(selectedModel || undefined, limitValue)}>保存设置</Button>
    </div>
    {organizer.usage ? <p className="knowledge-organizer-hint">今日已发起 {organizer.usage.calls} 次，服务商报告 {organizer.usage.tokens.toLocaleString()} Token{organizer.usage.unknown > 0 ? `；${organizer.usage.unknown} 次用量未知` : ""}。限额按已报告用量判断，单次可能超出，失败或未报告的用量不计入，并非费用硬上限。</p> : null}
    {organizer.error ? <p role="alert" className="knowledge-notice"><Icon name="alert" className="size-4" />{organizer.error}</p> : null}
    {jobs.length === 0 ? <div className="knowledge-organizer-empty"><Icon name="knowledge" className="size-5" /><p>暂无整理记录</p><span>打开一篇文档，选择「整理为知识」，或开启自动整理。</span></div> : <div className="knowledge-organizer-list">{jobs.map(job => <section className="knowledge-organizer-item" key={job.documentId}>
      <div className="knowledge-organizer-row"><div className="min-w-0 flex-1"><button className="knowledge-organizer-title" onClick={() => onOpenDocument(job.documentId)}>{job.documentTitle}</button><p className="knowledge-organizer-meta">{labels[job.status]}{job.totalParts !== undefined && job.totalParts > 1 ? ` · 已整理 ${job.processedParts ?? 0}/${job.totalParts} 段` : ""} · {new Date(job.updatedAt).toLocaleString()}{job.model ? ` · ${job.model}` : ""}</p></div>
        {job.status === "applied" && job.wikiId !== undefined ? <Button variant="ghost" size="sm" onClick={() => onOpenWiki(job.wikiId!)}>查看知识</Button> : null}
        {job.status === "failed" ? <Button variant="ghost" size="sm" disabled={organizer.busy} onClick={() => void organizer.enqueue(job.documentId)}>重试</Button> : null}
      </div>
      {job.error ? <p className="knowledge-organizer-meta" role="alert">{job.error}</p> : null}
    </section>)}</div>}
  </div>
}
