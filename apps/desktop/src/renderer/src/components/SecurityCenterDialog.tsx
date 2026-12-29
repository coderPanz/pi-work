import { useState } from "react"

import type { RecoveryView, SecurityAction, SecurityRuleKind, SecurityView } from "@pi/shared-types"

import { Button } from "./ui/Button.tsx"
import { Dialog } from "./ui/Dialog.tsx"

const TOOL_NAMES = ["read", "list_dir", "grep", "glob", "write", "edit", "apply_patch", "delete_file", "git_commit", "bash", "web_search"] as const

export type SecurityCenterDialogProps = {
  readonly view: SecurityView
  readonly disabled?: boolean
  readonly onClose: () => void
  readonly onAddRule: (input: { readonly kind: SecurityRuleKind; readonly pattern: string; readonly action: SecurityAction; readonly read?: boolean; readonly write?: boolean; readonly delete?: boolean }) => Promise<boolean>
  readonly onUpdateRule: (input: { readonly id: string; readonly kind: SecurityRuleKind; readonly pattern: string; readonly action: SecurityAction; readonly read?: boolean; readonly write?: boolean; readonly delete?: boolean }) => Promise<boolean>
  readonly onMoveRule: (id: string, direction: "up" | "down") => Promise<boolean>
  readonly onRemoveRule: (id: string) => Promise<boolean>
  readonly onSetToolEnabled: (name: string, enabled: boolean) => Promise<boolean>
  readonly onClearAudit: () => Promise<boolean>
  readonly onExportAudit: () => Promise<boolean>
  readonly recovery?: RecoveryView
  readonly onRestore?: (kind: "backup" | "trash", id: string) => Promise<boolean>
  readonly onClearTrash?: () => Promise<boolean>
}

export function SecurityCenterDialog({ view, disabled = false, onClose, onAddRule, onUpdateRule, onMoveRule, onRemoveRule, onSetToolEnabled, onClearAudit, onExportAudit, recovery, onRestore, onClearTrash }: SecurityCenterDialogProps) {
  const [kind, setKind] = useState<SecurityRuleKind>("network")
  const [pattern, setPattern] = useState("")
  const [action, setAction] = useState<SecurityAction>("allow")
  const [read, setRead] = useState(true)
  const [write, setWrite] = useState(false)
  const [remove, setRemove] = useState(false)
  const [editingId, setEditingId] = useState<string | undefined>(undefined)
  const [busy, setBusy] = useState(false)
  const [auditKind, setAuditKind] = useState<"all" | "tool" | "file" | "command" | "network" | "data">("all")
  const filteredAudit = auditKind === "all" ? view.audit : view.audit.filter(entry => entry.kind === auditKind)

  const run = async (operation: () => Promise<boolean>): Promise<void> => {
    if (busy || disabled) return
    setBusy(true)
    try { await operation() } finally { setBusy(false) }
  }

  const resetForm = (): void => {
    setEditingId(undefined)
    setKind("network")
    setPattern("")
    setAction("allow")
    setRead(true)
    setWrite(false)
    setRemove(false)
  }

  const startEdit = (rule: SecurityView["rules"][number]): void => {
    setEditingId(rule.id)
    setKind(rule.kind)
    setPattern(rule.pattern)
    setAction(rule.action)
    setRead(rule.read === true)
    setWrite(rule.write === true)
    setRemove(rule.delete === true)
  }

  return <Dialog
    title="安全中心"
    description="规则按列表顺序第一条命中生效；内置危险命令与敏感路径保护始终优先。"
    size="lg"
    busy={busy}
    onClose={() => { if (!busy) onClose() }}
    footer={<Button disabled={busy} onClick={onClose}>关闭</Button>}
  >
    <div className="space-y-5 text-[12px] text-secondary">
      <section className="space-y-2">
        <h3 className="text-[12px] font-semibold text-primary">安全规则</h3>
        <div className="flex flex-wrap items-end gap-2 rounded-lg border border-divider p-3">
          <label className="text-[11px] text-tertiary">类型
            <select className="mt-1 block h-8 rounded-lg border border-divider bg-surface px-2 text-[12px] text-primary" value={kind} onChange={event => setKind(event.target.value as SecurityRuleKind)}>
              <option value="network">网络</option>
              <option value="file">文件</option>
              <option value="command">命令</option>
              <option value="tool">工具</option>
            </select>
          </label>
          <label className="min-w-40 flex-1 text-[11px] text-tertiary">匹配内容
            <input className="mt-1 block h-8 w-full rounded-lg border border-divider bg-surface px-2 text-[12px] text-primary" value={pattern} onChange={event => setPattern(event.target.value)} placeholder={kind === "network" ? "github.com 或 https://github.com" : kind === "command" ? "git clone" : kind === "tool" ? "bash" : "/Users/me/Desktop 或 *.env"} />
          </label>
          <label className="text-[11px] text-tertiary">动作
            <select className="mt-1 block h-8 rounded-lg border border-divider bg-surface px-2 text-[12px] text-primary" value={action} onChange={event => setAction(event.target.value as SecurityAction)}>
              <option value="allow">允许</option>
              <option value="ask">询问</option>
              <option value="deny">拒绝</option>
            </select>
          </label>
          {kind === "file" ? <div className="flex w-full gap-3 pt-1">
            <label className="flex items-center gap-1.5"><input type="checkbox" checked={read} onChange={event => setRead(event.target.checked)} />读</label>
            <label className="flex items-center gap-1.5"><input type="checkbox" checked={write} onChange={event => setWrite(event.target.checked)} />写</label>
            <label className="flex items-center gap-1.5"><input type="checkbox" checked={remove} onChange={event => setRemove(event.target.checked)} />删除</label>
          </div> : null}
          <Button variant="primary" disabled={busy || disabled || pattern.trim() === ""} onClick={() => {
            void run(async () => {
              const input = { kind, pattern: pattern.trim(), action, ...(kind === "file" ? { read, write, delete: remove } : {}) }
              const saved = editingId === undefined ? await onAddRule(input) : await onUpdateRule({ id: editingId, ...input })
              if (saved) resetForm()
              return saved
            })
          }}>{editingId === undefined ? "添加规则" : "保存修改"}</Button>
          {editingId === undefined ? null : <Button disabled={busy || disabled} onClick={resetForm}>取消编辑</Button>}
        </div>
        {view.rules.length === 0 ? <p className="text-[11px] text-tertiary">暂无自定义规则。自动批准与完全访问默认允许联网；始终询问模式默认禁网，需要网络 allow 规则才通过宿主代理联网。</p> : <ul className="divide-y divide-divider rounded-lg border border-divider">
          {view.rules.map((rule, index) => <li key={rule.id} className="flex items-center gap-3 px-3 py-2">
            <span className="w-14 shrink-0 text-[10px] text-tertiary">{rule.kind === "file" ? "文件" : rule.kind === "command" ? "命令" : rule.kind === "network" ? "网络" : "工具"}</span>
            <span className="min-w-0 flex-1 truncate text-primary" title={rule.pattern}>{rule.pattern}</span>
            <span className="shrink-0 text-[11px] text-tertiary">{rule.action === "allow" ? "允许" : rule.action === "ask" ? "询问" : "拒绝"}{rule.kind === "file" ? ` · ${[rule.read ? "读" : "", rule.write ? "写" : "", rule.delete ? "删" : ""].filter(Boolean).join("/")}` : ""}</span>
            <button type="button" aria-label="上移规则" disabled={busy || disabled || index === 0} className="shrink-0 text-[11px] text-tertiary hover:text-primary disabled:opacity-30" onClick={() => void run(() => onMoveRule(rule.id, "up"))}>↑</button>
            <button type="button" aria-label="下移规则" disabled={busy || disabled || index === view.rules.length - 1} className="shrink-0 text-[11px] text-tertiary hover:text-primary disabled:opacity-30" onClick={() => void run(() => onMoveRule(rule.id, "down"))}>↓</button>
            <button type="button" disabled={busy || disabled} className="shrink-0 text-[11px] text-tertiary hover:text-primary disabled:opacity-50" onClick={() => startEdit(rule)}>编辑</button>
            <button type="button" disabled={busy || disabled} className="shrink-0 text-[11px] text-tertiary hover:text-primary disabled:opacity-50" onClick={() => void run(() => onRemoveRule(rule.id))}>移除</button>
          </li>)}
        </ul>}
      </section>

      <section className="space-y-2">
        <h3 className="text-[12px] font-semibold text-primary">工具开关</h3>
        <div className="flex flex-wrap gap-2">
          {TOOL_NAMES.map(name => {
            const enabled = !view.disabledTools.includes(name)
            return <button key={name} type="button" disabled={busy || disabled} onClick={() => void run(() => onSetToolEnabled(name, !enabled))} className={`rounded-full border px-3 py-1 text-[11px] ${enabled ? "border-divider bg-surface text-primary" : "border-divider bg-subtle text-tertiary line-through"}`}>{name}</button>
          })}
        </div>
      </section>

      {recovery === undefined || onRestore === undefined ? null : <section className="space-y-2">
        <div className="flex items-center justify-between">
          <h3 className="text-[12px] font-semibold text-primary">备份与回收站</h3>
          {recovery.trash.length > 0 && onClearTrash !== undefined ? <button type="button" disabled={busy || disabled} className="text-[11px] text-tertiary hover:text-primary disabled:opacity-50" onClick={() => void run(onClearTrash)}>清空回收站</button> : null}
        </div>
        {recovery.backups.length === 0 && recovery.trash.length === 0 ? <p className="text-[11px] text-tertiary">当前会话暂无修改备份或回收站文件。</p> : <ul className="max-h-40 divide-y divide-divider overflow-auto rounded-lg border border-divider">
          {recovery.backups.map(item => <li key={`b:${item.id}`} className="flex items-center gap-2 px-3 py-2 text-[11px]">
            <span className="shrink-0 text-tertiary">{item.kind === "workspace" ? "快照" : "备份"}</span>
            <span className="min-w-0 flex-1 truncate text-primary" title={item.originalPath}>{item.originalPath}</span>
            <button type="button" disabled={busy || disabled} className="shrink-0 text-tertiary hover:text-primary disabled:opacity-50" onClick={() => void run(() => onRestore("backup", item.id))}>恢复</button>
          </li>)}
          {recovery.trash.map(item => <li key={`t:${item.id}`} className="flex items-center gap-2 px-3 py-2 text-[11px]">
            <span className="shrink-0 text-tertiary">回收站</span>
            <span className="min-w-0 flex-1 truncate text-primary" title={item.originalPath}>{item.originalPath}</span>
            <button type="button" disabled={busy || disabled} className="shrink-0 text-tertiary hover:text-primary disabled:opacity-50" onClick={() => void run(() => onRestore("trash", item.id))}>恢复</button>
          </li>)}
        </ul>}
      </section>}

      <section className="space-y-2">
        <div className="flex items-center justify-between">
          <h3 className="text-[12px] font-semibold text-primary">审计记录（当前会话）</h3>
          <div className="flex items-center gap-2">
            <select className="h-7 rounded-lg border border-divider bg-surface px-2 text-[11px] text-primary" value={auditKind} onChange={event => setAuditKind(event.target.value as typeof auditKind)} aria-label="筛选审计类型">
              <option value="all">全部</option>
              <option value="tool">工具</option>
              <option value="file">文件</option>
              <option value="command">命令</option>
              <option value="network">网络</option>
              <option value="data">数据</option>
            </select>
            <button type="button" disabled={busy || disabled || view.audit.length === 0} className="text-[11px] text-tertiary hover:text-primary disabled:opacity-50" onClick={() => void run(onExportAudit)}>导出</button>
            <button type="button" disabled={busy || disabled || view.audit.length === 0} className="text-[11px] text-tertiary hover:text-primary disabled:opacity-50" onClick={() => void run(onClearAudit)}>清空</button>
          </div>
        </div>
        {filteredAudit.length === 0 ? <p className="text-[11px] text-tertiary">暂无审计记录。</p> : <ul className="max-h-52 divide-y divide-divider overflow-auto rounded-lg border border-divider">
          {filteredAudit.map(entry => <li key={entry.id} className="flex items-start gap-2 px-3 py-2 text-[11px]">
            <span className="w-14 shrink-0 text-tertiary">{new Date(entry.at).toLocaleTimeString("zh-CN", { hour: "2-digit", minute: "2-digit", second: "2-digit" })}</span>
            <span className="min-w-0 flex-1 break-all text-primary">{entry.target}</span>
            <span className="shrink-0 text-tertiary">{entry.action} · {entry.result}</span>
          </li>)}
        </ul>}
      </section>
    </div>
  </Dialog>
}
