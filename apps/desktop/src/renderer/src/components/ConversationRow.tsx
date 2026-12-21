import { useEffect, useRef, useState } from "react"
import { LoaderCircle } from "lucide-react"

import type { ConversationId, ConversationSummary } from "@pi/shared-types"

import { relativeTime } from "../lib/time.ts"
import { ConversationDeleteCard } from "./ConversationDeleteCard.tsx"
import { ConversationMenu } from "./ConversationMenu.tsx"
import { Icon } from "./Icon.tsx"

export type ConversationRowActions = {
  readonly select: (id: ConversationId) => void
  readonly delete: (id: ConversationId) => void
  readonly rename: (id: ConversationId, title: string) => void
  readonly pin: (id: ConversationId, pinned: boolean) => void
  /** 折叠/展开子会话；没有子会话的行不会调它。 */
  readonly toggle: (id: ConversationId) => void
}

/** 有子会话时给出，`collapsed` 决定箭头方向。 */
export type ConversationBranch = { readonly collapsed: boolean }

export type ConversationRowProps = {
  readonly item: ConversationSummary
  readonly active: boolean
  /** 正在运行的会话与根会话不给删除入口：中断归「停止」，根会话是界面兜底。 */
  readonly deletable: boolean
  /** 不能删的原因（根会话 / 运行中）：直接显示在菜单里，禁用的按钮不会弹 title 提示。 */
  readonly deleteBlockedReason?: string
  /** 层级，0 为顶层；只影响缩进。 */
  readonly depth: number
  readonly branch: ConversationBranch | undefined
  readonly actions: ConversationRowActions
  /** 算相对时间的「现在」；由列表统一给，避免每行各走一个定时器。 */
  readonly now: number
}

/**
 * 树的每一行：折叠箭头 + 选中区 + 「…」菜单并列（按钮不能嵌套）。
 * 菜单里是删除（浮层二次确认）/ 置顶 / 重命名；重命名在行内变成输入框，Enter 保存、Esc 取消、点别处保存。
 */
export function ConversationRow({ item, active, deletable, deleteBlockedReason, depth, branch, actions, now }: ConversationRowProps) {
  // 删除确认浮层贴着的那一行（行在滚动/重排后位置会失效，所以收起而不是跟随重算）
  const [confirmAt, setConfirmAt] = useState<DOMRect | undefined>(undefined)
  const [renaming, setRenaming] = useState(false)
  const row = useRef<HTMLDivElement>(null)
  const [menu, setMenu] = useState<DOMRect | undefined>(undefined)
  const input = useRef<HTMLInputElement>(null)
  // Esc 取消时输入框卸载也会触发 blur，用这个标记跳过那一次提交
  const cancelled = useRef(false)
  const stamp = relativeTime(item.updatedAt, now)

  useEffect(() => {
    if (active) row.current?.scrollIntoView({ block: "nearest" })
  }, [active])

  const commitRename = (): void => {
    const next = (input.current?.value ?? "").trim()
    setRenaming(false)
    if (next === "" || next === item.title) return
    actions.rename(item.id, next)
  }

  return (
    <div ref={row} className={`group relative flex items-center rounded-lg ${INDENT[depth] ?? INDENT[INDENT.length - 1]} ${active ? "bg-selection" : "hover:bg-hover"}`}>
      {branch === undefined ? null : (
        <button
          aria-label={`${branch.collapsed ? "展开" : "折叠"}会话 #${item.id} 的子会话`}
          aria-expanded={!branch.collapsed}
          className="ml-1.5 flex size-5 shrink-0 items-center justify-center rounded text-tertiary hover:bg-hover hover:text-primary"
          onClick={() => actions.toggle(item.id)}
        >
          <Icon name="chevron" className={`size-3 transition-transform ${branch.collapsed ? "" : "rotate-90"}`} />
        </button>
      )}

      {renaming ? (
        <form
          className="flex min-w-0 flex-1 items-center gap-1.5 px-3 py-1"
          onSubmit={(event) => {
            event.preventDefault()
            commitRename()
          }}
        >
          <input
            ref={input}
            autoFocus
            defaultValue={item.title ?? ""}
            maxLength={24}
            aria-label={`重命名会话 #${item.id}`}
            className="pi-field pi-field--rename min-w-0 flex-1"
            onFocus={(event) => event.currentTarget.select()}
            onBlur={() => {
              if (cancelled.current) {
                cancelled.current = false
                return
              }
              commitRename()
            }}
            onKeyDown={(event) => {
              if (event.key !== "Escape") return
              event.preventDefault()
              cancelled.current = true
              setRenaming(false)
            }}
          />
        </form>
      ) : (
        <>
          <button
            data-conversation-id={item.id}
            data-depth={depth}
            aria-pressed={active}
            className={`flex min-w-0 flex-1 items-center gap-2 py-1.5 pr-3 text-left text-primary group-hover:pr-9 group-focus-within:pr-9 ${branch === undefined ? "pl-3" : "pl-1"} ${menu === undefined ? "" : "pr-9"}`}
            onClick={() => actions.select(item.id)}
          >
            <span className={`min-w-0 flex-1 truncate text-[14px] leading-5 ${active ? "font-semibold" : "font-medium"}`}>{item.title ?? `会话 #${item.id}`}</span>
            {item.pinned ? <Icon name="pin" className="size-3 text-tertiary" /> : null}
            {item.busy
              ? <LoaderCircle aria-hidden="true" className="workpi-spinner size-3.5 shrink-0 text-tertiary" strokeWidth={1.75} />
              : item.queued > 0 ? <span aria-hidden="true" className="size-2 shrink-0 rounded-full bg-accent" /> : null}
            <span className="sr-only">{item.pinned ? "，已置顶" : ""}{item.busy ? "，运行中" : ""}{item.queued > 0 ? `，排队 ${item.queued} 条` : ""}{stamp === undefined ? "" : `，${stamp}`}</span>
          </button>
          {/* 悬停/键盘聚焦时才出现，平时不占视觉份量；菜单打开时保持可见。 */}
          <button
            data-conversation-menu=""
            aria-label={`会话 #${item.id} 的操作`}
            aria-haspopup="menu"
            aria-expanded={menu !== undefined}
            data-tooltip="删除 / 置顶 / 重命名"
            className={`absolute right-1 top-1/2 -translate-y-1/2 rounded-md p-1 text-secondary hover:bg-hover hover:text-primary focus-visible:opacity-100 ${menu === undefined ? "opacity-0 group-hover:opacity-100 group-focus-within:opacity-100" : "bg-hover opacity-100"}`}
            onClick={(event) => {
              if (menu !== undefined) {
                setMenu(undefined)
                return
              }
              setMenu(event.currentTarget.getBoundingClientRect())
            }}
          >
            <Icon name="more" className="size-4" />
          </button>
        </>
      )}

      {confirmAt === undefined ? null : (
        <ConversationDeleteCard
          anchor={confirmAt}
          onCancel={() => setConfirmAt(undefined)}
          onConfirm={() => {
            setConfirmAt(undefined)
            actions.delete(item.id)
          }}
        />
      )}

      {menu === undefined ? null : (
        <ConversationMenu
          anchor={menu}
          pinned={item.pinned}
          deletable={deletable}
          deleteBlockedReason={deleteBlockedReason}
          renameDisabled={item.title === undefined}
          onClose={() => setMenu(undefined)}
          onDelete={() => {
            setMenu(undefined)
            setConfirmAt(row.current?.getBoundingClientRect())
          }}
          onPin={() => {
            setMenu(undefined)
            actions.pin(item.id, !item.pinned)
          }}
          onRename={() => {
            setMenu(undefined)
            cancelled.current = false
            setRenaming(true)
          }}
        />
      )}
    </div>
  )
}

/** 每层缩进 12px 的固定档位：类名必须是字面量，Tailwind 才扫得到。 */
const INDENT = ["", "pl-3", "pl-6", "pl-9", "pl-12", "pl-15"] as const
