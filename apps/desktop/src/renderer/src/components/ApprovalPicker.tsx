import { useEffect, useId, useRef, useState } from "react"
import type { KeyboardEvent } from "react"
import type { ApprovalMode } from "@pi/shared-types"

import { Icon } from "./Icon.tsx"
import type { IconName } from "./Icon.tsx"
import { Button } from "./ui/Button.tsx"
import { Dialog } from "./ui/Dialog.tsx"

type ModeOption = {
  readonly mode: ApprovalMode
  readonly icon: IconName
  readonly label: string
  readonly title: string
  readonly description: string
  readonly summary: string
}

const MODES: readonly ModeOption[] = [
  {
    mode: "ask",
    icon: "hand",
    label: "始终询问",
    title: "始终询问",
    description: "写文件与有副作用的命令每次都先问你；只读查询直接放行",
    summary: "逐项确认 · 禁网",
  },
  {
    mode: "auto",
    icon: "shield",
    label: "自动批准",
    title: "自动批准（推荐）",
    description: "工作区内读写与沙箱内常规命令自动执行；越界与高风险操作才询问",
    summary: "工作区 · 禁网",
  },
  {
    mode: "full",
    icon: "alert",
    label: "完全访问",
    title: "完全访问权限",
    description: "当前会话放开网络与工作区外访问；危险命令与敏感路径保护仍生效",
    summary: "全盘 · 联网",
  },
]

/**
 * 会话级权限模式选择器：三档（始终询问 / 自动批准 / 完全访问）。
 * 只影响之后发起的工具调用；正在等待的审批不受影响。
 */
export function ApprovalPicker({ mode, disabled = false, onChange, onOpenSecurity }: {
  readonly mode: ApprovalMode
  readonly disabled?: boolean
  readonly onChange: (mode: ApprovalMode) => Promise<boolean>
  readonly onOpenSecurity?: () => void
}) {
  const [open, setOpen] = useState(false)
  const [pending, setPending] = useState(false)
  const [below, setBelow] = useState(false)
  const [confirmFull, setConfirmFull] = useState(false)
  const [riskAccepted, setRiskAccepted] = useState(false)
  const root = useRef<HTMLDivElement>(null)
  const trigger = useRef<HTMLButtonElement>(null)
  const options = useRef(new Map<ApprovalMode, HTMLButtonElement>())
  const saving = useRef(false)
  const menuId = useId().replaceAll(":", "")
  const current = MODES.find(item => item.mode === mode) ?? MODES[1]!

  const close = (restoreFocus: boolean) => {
    setOpen(false)
    if (restoreFocus) trigger.current?.focus()
  }

  useEffect(() => {
    if (disabled) setOpen(false)
  }, [disabled])

  // 展开后把焦点放到当前选项上，键盘可以直接上下切换。
  useEffect(() => {
    if (!open) return
    options.current.get(mode)?.focus()
  }, [open, mode])

  useEffect(() => {
    if (!open) return
    const closeOutside = (event: PointerEvent) => {
      if (root.current !== null && !event.composedPath().includes(root.current)) setOpen(false)
    }
    // 菜单挂在输入区上方，页面滚动或改窗口尺寸时收起；菜单自己的滚动不算。
    const closeViewport = (event: Event) => {
      if (event.target instanceof Node && root.current?.contains(event.target) === true) return
      setOpen(false)
    }
    document.addEventListener("pointerdown", closeOutside, true)
    window.addEventListener("scroll", closeViewport, true)
    window.addEventListener("resize", closeViewport)
    return () => {
      document.removeEventListener("pointerdown", closeOutside, true)
      window.removeEventListener("scroll", closeViewport, true)
      window.removeEventListener("resize", closeViewport)
    }
  }, [open])

  const apply = async (next: ApprovalMode): Promise<boolean> => {
    if (saving.current) return false
    saving.current = true
    setPending(true)
    try {
      const saved = await onChange(next)
      if (saved) close(true)
      return saved
    } finally {
      saving.current = false
      setPending(false)
    }
  }

  const choose = (next: ApprovalMode) => {
    if (saving.current) return
    if (next === mode) { close(true); return }
    if (next === "full") {
      close(false)
      setRiskAccepted(false)
      setConfirmFull(true)
      return
    }
    void apply(next)
  }

  const onMenuKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); close(true); return }
    if (event.key === "Tab") { setOpen(false); return }
    if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return
    event.preventDefault()
    const items = MODES.flatMap(item => {
      const element = options.current.get(item.mode)
      return element === undefined ? [] : [element]
    })
    if (items.length === 0) return
    const index = items.indexOf(document.activeElement as HTMLButtonElement)
    items[(index + (event.key === "ArrowDown" ? 1 : -1) + items.length) % items.length]?.focus()
  }

  return <div ref={root} className="pi-approval-picker relative shrink-0" onKeyDown={event => {
    if (event.key === "Escape" && open) { event.preventDefault(); event.stopPropagation(); close(true) }
  }}>
    {open ? <div id={menuId} className={`pi-approval-picker-panel ${below ? "is-below" : ""}`} role="menu" aria-label="权限模式" onKeyDown={onMenuKeyDown}>
      {MODES.map(item => {
        const selected = item.mode === mode
        return <button
          key={item.mode}
          ref={element => { if (element === null) options.current.delete(item.mode); else options.current.set(item.mode, element) }}
          type="button"
          role="menuitemradio"
          aria-checked={selected}
          disabled={disabled || pending}
          className="pi-approval-picker-row"
          onClick={() => choose(item.mode)}
        >
          <Icon name={item.icon} className="pi-approval-picker-icon size-4" />
          <span className="min-w-0 flex-1">
            <span className="block text-[13px] font-medium text-primary">{item.title}</span>
            <span className="mt-0.5 block text-[11px] leading-4 text-tertiary">{item.description}</span>
          </span>
          {selected ? <Icon name="check" className="pi-approval-picker-check size-4" /> : null}
        </button>
      })}
      {onOpenSecurity === undefined ? null : <div className="mt-1 border-t border-divider pt-1">
        <button type="button" role="menuitem" disabled={disabled || pending} className="pi-approval-picker-row" onClick={() => { close(false); onOpenSecurity() }}>
          <Icon name="shield" className="pi-approval-picker-icon size-4" />
          <span className="min-w-0 flex-1 text-[12px] text-primary">安全中心…</span>
        </button>
      </div>}
    </div> : null}
    <button ref={trigger} type="button" aria-label="权限模式" aria-haspopup="menu" aria-expanded={open} aria-controls={open ? menuId : undefined} disabled={disabled} onClick={() => {
      if (open) { close(false); return }
      const rect = trigger.current?.getBoundingClientRect()
      setBelow(rect !== undefined && rect.top < 200 && window.innerHeight - rect.bottom > rect.top)
      setOpen(true)
    }} className="flex min-w-0 items-center gap-1.5 rounded-full px-2 py-2 text-[12px] text-primary hover:bg-subtle disabled:opacity-50" data-tooltip="权限模式">
      <Icon name={current.icon} className="size-3.5 text-secondary" />
      <span className="min-w-0 truncate font-medium">{current.label}</span>
      <span className="hidden text-[10px] text-tertiary sm:inline">{current.summary}</span>
      <Icon name="chevron" className={`size-3.5 shrink-0 text-tertiary transition-transform ${open ? "-rotate-90" : "rotate-90"}`} />
    </button>
    {confirmFull ? <Dialog
      title="启用完全访问权限？"
      description="仅对当前会话生效，后续工具调用立即按新模式判定。"
      role="alertdialog"
      size="sm"
      busy={pending}
      onClose={() => { if (!pending) setConfirmFull(false) }}
      footer={<>
        <Button disabled={pending} onClick={() => setConfirmFull(false)}>取消</Button>
        <Button variant="primary" disabled={!riskAccepted || pending} loading={pending} onClick={() => {
          void apply("full").then(saved => { if (saved) setConfirmFull(false) })
        }}>启用完全访问</Button>
      </>}
    >
      <div className="space-y-3 text-[12px] leading-5 text-secondary">
        <p>启用后，当前会话允许访问互联网与工作区外文件。危险命令仍会被拒绝，凭据目录、敏感文件和 `.env` 仍然受保护。</p>
        <label className="flex items-start gap-2 rounded-lg border border-divider bg-subtle px-3 py-2 text-primary">
          <input type="checkbox" className="mt-0.5" checked={riskAccepted} onChange={event => setRiskAccepted(event.target.checked)} />
          <span>我已了解风险，并对自己的数据安全负责</span>
        </label>
      </div>
    </Dialog> : null}
  </div>
}
