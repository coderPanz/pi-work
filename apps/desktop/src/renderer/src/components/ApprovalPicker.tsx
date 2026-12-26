import { useEffect, useId, useRef, useState } from "react"
import type { KeyboardEvent } from "react"
import type { ApprovalMode } from "@pi/shared-types"

import { Icon } from "./Icon.tsx"
import type { IconName } from "./Icon.tsx"

type ModeOption = {
  readonly mode: ApprovalMode
  readonly icon: IconName
  readonly label: string
  readonly title: string
  readonly description: string
}

const MODES: readonly ModeOption[] = [
  { mode: "ask", icon: "hand", label: "始终询问", title: "始终询问", description: "写文件与有副作用的命令每次都先问你；只读查询直接放行" },
  { mode: "auto", icon: "shield", label: "自动批准", title: "自动批准（推荐）", description: "写文件与命令自动执行；危险命令直接拦截，个别有歧义的操作才询问" },
]

/**
 * 会话级审批模式选择器：两档（始终询问 / 自动批准）。
 * 只影响之后发起的工具调用；正在等待的审批不受影响。
 */
export function ApprovalPicker({ mode, disabled = false, onChange }: {
  readonly mode: ApprovalMode
  readonly disabled?: boolean
  readonly onChange: (mode: ApprovalMode) => Promise<boolean>
}) {
  const [open, setOpen] = useState(false)
  const [pending, setPending] = useState(false)
  const [below, setBelow] = useState(false)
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

  const choose = (next: ApprovalMode) => {
    if (saving.current) return
    if (next === mode) { close(true); return }
    saving.current = true
    setPending(true)
    void onChange(next).then(saved => { if (saved) close(true) }).finally(() => { saving.current = false; setPending(false) })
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
    {open ? <div id={menuId} className={`pi-approval-picker-panel ${below ? "is-below" : ""}`} role="menu" aria-label="审批模式" onKeyDown={onMenuKeyDown}>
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
    </div> : null}
    <button ref={trigger} type="button" aria-label="审批模式" aria-haspopup="menu" aria-expanded={open} aria-controls={open ? menuId : undefined} disabled={disabled} onClick={() => {
      if (open) { close(false); return }
      const rect = trigger.current?.getBoundingClientRect()
      setBelow(rect !== undefined && rect.top < 200 && window.innerHeight - rect.bottom > rect.top)
      setOpen(true)
    }} className="flex min-w-0 items-center gap-1.5 rounded-full px-2 py-2 text-[12px] text-primary hover:bg-subtle disabled:opacity-50" data-tooltip="审批模式">
      <Icon name={current.icon} className="size-3.5 text-secondary" />
      <span className="min-w-0 truncate font-medium">{current.label}</span>
      <Icon name="chevron" className={`size-3.5 shrink-0 text-tertiary transition-transform ${open ? "-rotate-90" : "rotate-90"}`} />
    </button>
  </div>
}
