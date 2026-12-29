import { useEffect, useId, useRef, useState } from "react"

import type { WorkspaceGrantScope, WorkspaceTrust, WorkspaceView } from "@pi/shared-types"

import { Icon } from "./Icon.tsx"
import { Button } from "./ui/Button.tsx"
import { Dialog } from "./ui/Dialog.tsx"

export type WorkspacePickerProps = {
  readonly view: WorkspaceView
  readonly disabled?: boolean
  readonly onBindProject: () => Promise<boolean>
  readonly onResetTask: () => Promise<boolean>
  readonly onSetTrust: (trust: WorkspaceTrust) => Promise<boolean>
  readonly onAddGrant: (input: { readonly read: boolean; readonly write: boolean; readonly delete: boolean; readonly scope: WorkspaceGrantScope }) => Promise<boolean>
  readonly onRemoveGrant: (path: string, scope: WorkspaceGrantScope) => Promise<boolean>
}

function baseName(target: string): string {
  return target.split(/[\\/]/).filter(Boolean).at(-1) ?? target
}

/** 会话工作区与目录授权入口。 */
export function WorkspacePicker({ view, disabled = false, onBindProject, onResetTask, onSetTrust, onAddGrant, onRemoveGrant }: WorkspacePickerProps) {
  const [open, setOpen] = useState(false)
  const [pending, setPending] = useState(false)
  const [grantOpen, setGrantOpen] = useState(false)
  const [trustOpen, setTrustOpen] = useState(false)
  const [trustAccepted, setTrustAccepted] = useState(false)
  const [read, setRead] = useState(true)
  const [write, setWrite] = useState(false)
  const [remove, setRemove] = useState(false)
  const [scope, setScope] = useState<WorkspaceGrantScope>("session")
  const root = useRef<HTMLDivElement>(null)
  const trigger = useRef<HTMLButtonElement>(null)
  const menuId = useId().replaceAll(":", "")
  const label = view.kind === "task" ? "任务工作区" : view.kind === "legacy" ? "默认工作区" : baseName(view.root)

  useEffect(() => {
    if (disabled) setOpen(false)
  }, [disabled])

  useEffect(() => {
    if (!open) return
    const closeOutside = (event: PointerEvent) => {
      if (root.current !== null && !event.composedPath().includes(root.current)) setOpen(false)
    }
    document.addEventListener("pointerdown", closeOutside, true)
    return () => document.removeEventListener("pointerdown", closeOutside, true)
  }, [open])

  const act = async (operation: () => Promise<boolean>): Promise<boolean> => {
    if (pending) return false
    setPending(true)
    try { return await operation() } finally { setPending(false) }
  }

  const close = (restoreFocus: boolean) => {
    setOpen(false)
    if (restoreFocus) trigger.current?.focus()
  }

  return <div ref={root} className="relative shrink-0">
    {open ? <div id={menuId} className="pi-workspace-picker-panel" role="menu" aria-label="工作区">
      <div className="border-b border-divider px-3 py-2">
        <div className="flex items-center gap-2 text-[12px] font-medium text-primary">
          <Icon name="folder" className="size-3.5 text-secondary" />
          <span className="min-w-0 truncate">{label}</span>
          {view.trust === "restricted" ? <span className="ml-auto rounded-full bg-[#f5f5f6] px-2 py-0.5 text-[10px] text-secondary">受限模式</span> : null}
        </div>
        <p className="mt-1 truncate text-[10px] text-tertiary" title={view.root}>{view.root}</p>
      </div>
      <div className="grid gap-1 p-1.5">
        <button type="button" role="menuitem" disabled={disabled || pending} className="pi-workspace-picker-row" onClick={() => void act(onBindProject)}>
          <Icon name="folder-open" className="size-3.5 text-secondary" />
          <span>绑定项目文件夹…</span>
        </button>
        <button type="button" role="menuitem" disabled={disabled || pending || view.kind === "task"} className="pi-workspace-picker-row" onClick={() => void act(onResetTask)}>
          <Icon name="folder" className="size-3.5 text-secondary" />
          <span>使用任务工作区</span>
        </button>
        <button type="button" role="menuitem" disabled={disabled || pending} className="pi-workspace-picker-row" onClick={() => {
          if (view.trust === "trusted") { void act(() => onSetTrust("restricted")); return }
          close(false)
          setTrustAccepted(false)
          setTrustOpen(true)
        }}>
          <Icon name={view.trust === "trusted" ? "shield" : "alert"} className="size-3.5 text-secondary" />
          <span>{view.trust === "trusted" ? "切回受限模式" : "信任此工作区"}</span>
        </button>
        <div className="my-1 border-t border-divider" />
        <div className="px-2 py-1 text-[10px] font-medium text-tertiary">已授权目录</div>
        {view.grants.length === 0 ? <p className="px-2 pb-1 text-[11px] leading-4 text-tertiary">暂无工作区外目录授权。</p> : view.grants.map(grant => (
          <div key={`${grant.scope}:${grant.path}`} className="flex items-start gap-2 rounded-lg px-2 py-1.5 text-[11px]">
            <span className="min-w-0 flex-1">
              <span className="block truncate text-primary" title={grant.path}>{grant.path}</span>
              <span className="mt-0.5 block text-[10px] text-tertiary">
                {[grant.read ? "读" : "", grant.write ? "写" : "", grant.delete ? "删" : ""].filter(Boolean).join(" · ")} · {grant.locked === true ? "内置 SubApp 源码目录" : grant.scope === "workspace" ? "当前工作区" : "当前会话"}
              </span>
            </span>
            {grant.locked === true ? null : <button type="button" disabled={disabled || pending} className="shrink-0 text-[10px] text-tertiary hover:text-primary disabled:opacity-50" onClick={() => void act(() => onRemoveGrant(grant.path, grant.scope))}>移除</button>}
          </div>
        ))}
        <button type="button" role="menuitem" disabled={disabled || pending} className="pi-workspace-picker-row" onClick={() => { close(false); setRead(true); setWrite(false); setRemove(false); setScope("session"); setGrantOpen(true) }}>
          <Icon name="plus" className="size-3.5 text-secondary" />
          <span>授权工作区外目录…</span>
        </button>
      </div>
    </div> : null}
    <button ref={trigger} type="button" aria-label="工作区" aria-haspopup="menu" aria-expanded={open} aria-controls={open ? menuId : undefined} disabled={disabled} onClick={() => {
      if (open) { close(false); return }
      setOpen(true)
    }} className="flex min-w-0 items-center gap-1.5 rounded-full px-2 py-2 text-[12px] text-primary hover:bg-subtle disabled:opacity-50" data-tooltip="工作区">
      <Icon name="folder" className="size-3.5 text-secondary" />
      <span className="max-w-32 truncate font-medium">{label}</span>
      {view.trust === "restricted" ? <span className="text-[10px] text-tertiary">受限</span> : null}
      <Icon name="chevron" className={`size-3.5 shrink-0 text-tertiary transition-transform ${open ? "-rotate-90" : "rotate-90"}`} />
    </button>
    {trustOpen ? <Dialog
      title="信任此工作区？"
      description="信任后会加载项目内的 AGENTS.md、脚本与项目上下文，并放宽工作区写入审批。"
      role="alertdialog"
      size="sm"
      busy={pending}
      onClose={() => { if (!pending) setTrustOpen(false) }}
      footer={<>
        <Button disabled={pending} onClick={() => setTrustOpen(false)}>取消</Button>
        <Button variant="primary" disabled={!trustAccepted || pending} loading={pending} onClick={() => {
          void act(() => onSetTrust("trusted")).then(saved => { if (saved) setTrustOpen(false) })
        }}>信任并继续</Button>
      </>}
    >
      <div className="space-y-3 text-[12px] leading-5 text-secondary">
        <p>请确认你了解该目录中的文件内容；恶意项目可能通过 AGENTS.md 或项目脚本影响 Agent 行为。</p>
        <label className="flex items-start gap-2 rounded-lg border border-divider bg-subtle px-3 py-2 text-primary">
          <input type="checkbox" className="mt-0.5" checked={trustAccepted} onChange={event => setTrustAccepted(event.target.checked)} />
          <span>我已确认此项目来源可信</span>
        </label>
      </div>
    </Dialog> : null}
    {grantOpen ? <Dialog
      title="授权工作区外目录"
      description="选择目录后按需授予读、写、删除权限；不会扩大到父目录。"
      size="sm"
      busy={pending}
      onClose={() => { if (!pending) setGrantOpen(false) }}
      footer={<>
        <Button disabled={pending} onClick={() => setGrantOpen(false)}>取消</Button>
        <Button variant="primary" disabled={pending || (!read && !write && !remove)} loading={pending} onClick={() => {
          void act(() => onAddGrant({ read, write, delete: remove, scope })).then(saved => { if (saved) setGrantOpen(false) })
        }}>选择目录并授权</Button>
      </>}
    >
      <div className="space-y-3 text-[12px] leading-5 text-secondary">
        <div className="flex flex-wrap gap-3">
          <label className="flex items-center gap-1.5"><input type="checkbox" checked={read} onChange={event => setRead(event.target.checked)} />读取</label>
          <label className="flex items-center gap-1.5"><input type="checkbox" checked={write} onChange={event => setWrite(event.target.checked)} />写入</label>
          <label className="flex items-center gap-1.5"><input type="checkbox" checked={remove} onChange={event => setRemove(event.target.checked)} />删除</label>
        </div>
        <label className="block text-[11px] text-tertiary">授权有效期
          <select className="mt-1 block h-8 w-full rounded-lg border border-divider bg-surface px-2 text-[12px] text-primary" value={scope} onChange={event => setScope(event.target.value === "workspace" ? "workspace" : "session")}>
            <option value="session">当前会话</option>
            <option value="workspace">当前工作区</option>
          </select>
        </label>
      </div>
    </Dialog> : null}
  </div>
}
