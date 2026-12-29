/**
 * 消息列表只画已提交条目与 live 文本；最终回答与同内容的流式片段不重复显示。
 */
import { Fragment, useEffect, useMemo, useState } from "react"

import { EntryKind, imageDataUrl } from "@pi/shared-types"
import type { ChangeSummaryView, SubappInstallation, ViewEntry, ViewSnapshot } from "@pi/shared-types"

import type { QueuedItem, ToolSlot } from "../docs.ts"
import { useStickToBottom } from "../hooks/useStickToBottom.ts"
import { conversationView } from "../lib/conversationView.ts"
import { liveAssistantBlocks } from "../lib/conversationTimeline.ts"
import { AssistantAvatar } from "./AssistantAvatar.tsx"
import { Icon } from "./Icon.tsx"
import { ChangeSummaryCard } from "./ChangeSummaryCard.tsx"
import { ImagePreview, MessageRow } from "./MessageRow.tsx"
import { StreamingMarkdown } from "./StreamingMarkdown.tsx"
import { SubappCreationProgress } from "./SubappCreationProgress.tsx"
import { CompactionFailureNotice, GenerationFailureNotice, ProcessDisclosure } from "./ToolTimeline.tsx"
import { SlotMount } from "../shared-chat/SlotMount.tsx"
import type { SharedChatSlot } from "../shared-chat/slots.ts"
import { WelcomeGreeting } from "./Welcome.tsx"
import "../styles/agent-timeline.css"

export type MessageListProps = {
  readonly snapshot: ViewSnapshot | undefined
  readonly running: boolean
  readonly tools: readonly ToolSlot[]
  readonly queued: readonly QueuedItem[]
  /** 生成失败展示在对话执行区，不再占据窗口顶部。 */
  readonly generationFailure?: {
    readonly message: string
    readonly retryInSeconds?: number
    readonly onRetry?: () => void
    readonly retryDisabled?: boolean
    readonly retrying?: boolean
  }
  /** 上下文压缩失败同样属于会话内反馈。 */
  readonly compactionFailure?: string
  readonly installations: readonly SubappInstallation[] | undefined
  readonly installCandidateId: string | null
  /** 打开工作区文件（主进程校验边界后交给系统）。 */
  readonly onOpenFile: (path: string) => void
  /** 复制路径到剪贴板。 */
  readonly onCopyPath: (path: string) => void
  /** 文件写盘后刷新「本轮改动」。 */
  readonly onEdited: () => void
  /** 把文件撤销到本轮基线。 */
  readonly onRevert: (path: string) => Promise<boolean>
  /** 本轮改动（git 现算）；非 git 时用 `touchedPaths` 列表降级展示。 */
  readonly changes: {
    readonly summary: ChangeSummaryView | undefined
    readonly loadDiff: (path: string) => Promise<string | undefined>
    readonly round: number
    readonly rounds: number
    readonly setRound: (round: number) => void
  }
  readonly touchedPaths: readonly string[]
  /** 共享聊天消息流插槽：after-entry 插槽挂在对应 entry 之后，缺失 entry 时暂存在末尾。 */
  readonly slots?: readonly SharedChatSlot[]
}

// 已提交历史 + 实时生成 + 实时工具状态 + 排队输入统一组织成对话区 UI 的组件
export function MessageList({ snapshot, running, tools, queued, generationFailure, compactionFailure, installations, installCandidateId, onOpenFile, onCopyPath, onEdited, onRevert, changes, touchedPaths, slots }: MessageListProps) {
  const [preview, setPreview] = useState<{ readonly id: number; readonly index: number } | null>(null)
  const { progress, timeline, empty } = conversationView({ snapshot, tools, running, queued, hasNotice: generationFailure !== undefined || compactionFailure !== undefined, installations, installCandidateId })
  const entries = snapshot?.entries ?? []
  // Runtime commits the final entry and removes the live partial in the same transaction.
  const liveBlocks = running ? liveAssistantBlocks(snapshot) : []
  // 只有用户本来就在底部时才跟随流式内容；往上翻就不动，靠「回到最新」回去
  const { scroller, content, stuck, onScroll, follow } = useStickToBottom(snapshot?.conversation.id)
  const lastEntry = entries.at(-1)
  const afterEntrySlots = useMemo(() => (slots ?? []).filter((slot): slot is SharedChatSlot & { readonly placement: { readonly position: "after-entry"; readonly entryId: number } } => slot.placement.position === "after-entry"), [slots])
  const toolEntryIds = useMemo(() => {
    const map = new Map<string, number[]>()
    for (const entry of snapshot?.entries ?? []) {
      for (const value of entry.model ?? []) {
        if (typeof value !== "object" || value === null || Array.isArray(value)) continue
        const message = value as Record<string, unknown>
        if (message["role"] !== "assistant" || !Array.isArray(message["content"])) continue
        for (const block of message["content"]) {
          if (typeof block !== "object" || block === null) continue
          const record = block as Record<string, unknown>
          if (record["type"] === "toolCall" && typeof record["id"] === "string") {
            const ids = map.get(record["id"]) ?? []
            if (!ids.includes(entry.id)) ids.push(entry.id)
            map.set(record["id"], ids)
          }
        }
      }
    }
    return map
  }, [snapshot?.entries])
  const itemEntryIds = useMemo(() => timeline.map(item => {
    const ids = new Set<number>()
    if (item.kind === "entry") ids.add(item.entry.id)
    else if (item.kind === "text") {
      const matched = /^text-(\d+)-/.exec(item.key)
      if (matched !== null) ids.add(Number(matched[1]))
    } else {
      for (const part of item.items) {
        if (part.kind === "thinking") {
          const matched = /^(?:live-)?thinking-(\d+)-/.exec(part.key)
          if (matched !== null) ids.add(Number(matched[1]))
        } else {
          for (const tool of part.tools) for (const id of toolEntryIds.get(tool.id) ?? []) ids.add(id)
        }
      }
    }
    return ids
  }), [timeline, toolEntryIds])
  const lastItemForEntry = useMemo(() => {
    const map = new Map<number, number>()
    itemEntryIds.forEach((ids, index) => { for (const id of ids) map.set(id, index) })
    return map
  }, [itemEntryIds])
  const slotsAfterItem = useMemo(() => {
    const map = new Map<number, SharedChatSlot[]>()
    for (const slot of afterEntrySlots) {
      const index = lastItemForEntry.get(slot.placement.entryId)
      if (index === undefined) continue
      const list = map.get(index) ?? []
      list.push(slot)
      map.set(index, list)
    }
    return map
  }, [afterEntrySlots, lastItemForEntry])
  const pendingEntrySlots = afterEntrySlots.filter(slot => !lastItemForEntry.has(slot.placement.entryId))

  // 自己发出的消息、重置：无论之前滚到哪，都回到最新（那时用户关心的就是刚发生的事）
  useEffect(() => {
    if (lastEntry === undefined) return
    if (lastEntry.kind !== EntryKind.user && lastEntry.kind !== EntryKind.reset) return
    follow()
  }, [lastEntry?.id, lastEntry?.kind, follow])

  return (
    <div className="pi-agent-chat relative flex min-h-0 flex-1 flex-col">
      {progress.tasks.length === 0 ? null : <SubappCreationProgress key={snapshot?.conversation.id} tasks={progress.tasks} />}
      <div ref={scroller} onScroll={onScroll} aria-label="会话内容" className="min-h-0 flex-1 overflow-y-auto">
        <div ref={content} className={`pi-agent-content mx-auto w-full max-w-[var(--pi-content-max)] px-6 py-10 ${empty ? "flex min-h-full flex-col items-center justify-center" : "pi-agent-transcript"}`}>
          {empty ? <WelcomeGreeting loading={snapshot === undefined} /> : null}

          {timeline.map((item, index) => {
            const key = `${snapshot?.conversation.id ?? ""}:${item.key}`
            const row = item.kind === "entry"
              ? <MessageRow key={key} entry={item.entry} path={undefined} onOpenFile={onOpenFile} onCopyPath={onCopyPath} />
              : item.kind === "process"
                ? <ProcessDisclosure key={key} items={item.items} onOpenFile={onOpenFile} onCopyPath={onCopyPath} />
                : (() => {
                    const entry: ViewEntry = { id: 0, conversationId: snapshot?.conversation.id ?? 0, kind: EntryKind.assistant, model: [{ role: "assistant", content: [{ type: "text", text: item.text }] }] }
                    return <MessageRow key={key} entry={entry} path={undefined} onOpenFile={onOpenFile} onCopyPath={onCopyPath} />
                  })()
            const attached = slotsAfterItem.get(index)
            if (attached === undefined) return row
            return <Fragment key={`${key}:slot-group`}>
              {row}
              {attached.map(slot => <SlotMount key={`slot:${slot.id}`} slot={slot} />)}
            </Fragment>
          })}
          {pendingEntrySlots.map(slot => <SlotMount key={`slot:${slot.id}`} slot={slot} />)}

          {running ? (() => {
            const liveTextBlocks = liveBlocks.filter(block => block.kind === "text")
            return <div key={`live-${snapshot?.conversation.id}`} className="pi-agent-answer">
              <p role="status" className="pi-agent-message-heading">
                <AssistantAvatar className="size-6" />
                <span>WorkPi</span>
                <span className="pi-agent-status">{liveTextBlocks.length > 0 ? "正在生成" : "正在处理…"}</span>
              </p>
              {liveTextBlocks.map(block => <StreamingMarkdown key={block.index} text={block.text} />)}
            </div>
          })() : null}

          {generationFailure === undefined ? null : <GenerationFailureNotice key={generationFailure.message} {...generationFailure} />}
          {compactionFailure === undefined ? null : <CompactionFailureNotice key={compactionFailure} message={compactionFailure} />}

          {empty || running || changes.summary === undefined ? null : (
            <ChangeSummaryCard
              key={`${snapshot?.conversation.id}:${changes.summary.submissionId}:${changes.round}`}
              summary={changes.summary}
              touchedPaths={touchedPaths}
              onOpenFile={onOpenFile}
              onEdited={onEdited}
              onRevert={onRevert}
              round={changes.round}
              rounds={changes.rounds}
              onRoundChange={changes.setRound}
              loadDiff={changes.loadDiff}
            />
          )}

          {queued.length === 0 ? null : (
            <section aria-label="排队消息" className="pi-agent-queue flex flex-col items-end gap-2">
              <p className="flex items-center gap-1.5 px-1 text-[11px] text-tertiary">
                <Icon name="clock" className="size-3.5" />等待处理 · {queued.length} 条
              </p>
              <ul className="flex max-w-[85%] min-w-0 flex-col items-end gap-2">
                {queued.map((item) => {
                  const selected = preview?.id === item.id ? item.images[preview.index] : undefined
                  const text = item.text === "" && item.mode === "write" && item.images.length === 0 ? "（记录）" : item.text
                  return (
                    <li key={item.id} data-queued-id={item.id} className="flex max-w-full min-w-0 flex-col items-end gap-2">
                      {item.images.length === 0 ? null : (
                        <div className="flex flex-wrap justify-end gap-2" aria-label={`排队消息图片 ${item.images.length} 张`}>
                          {item.images.map((image, index) => (
                            <button key={index} type="button" aria-label={`查看排队消息的图片 ${index + 1}`} className="size-20 shrink-0 overflow-hidden rounded-xl border border-divider bg-subtle" onClick={() => setPreview({ id: item.id, index })}>
                              <img src={imageDataUrl(image)} alt={`排队消息的图片 ${index + 1}`} className="size-full object-cover" />
                            </button>
                          ))}
                        </div>
                      )}
                      {text === "" ? null : (
                        <p className="pi-agent-user-bubble max-h-40 max-w-full overflow-y-auto whitespace-pre-wrap break-words px-4 py-2.5 text-[13px] leading-6 text-secondary">
                          {item.mode === "steer" ? <span className="mr-1.5 text-[11px] text-tertiary">插话</span> : null}
                          {text}
                        </p>
                      )}
                      {selected === undefined ? null : <ImagePreview image={selected} onClose={() => setPreview(null)} />}
                    </li>
                  )
                })}
              </ul>
            </section>
          )}
        </div>
      </div>

      {/* 只有用户离开底部时才出现；点一下回到最新并恢复跟随。 */}
      {stuck ? null : (
        <button
          aria-label="回到最新"
          type="button"
          className="absolute bottom-5 left-1/2 flex -translate-x-1/2 items-center gap-1.5 rounded-full border border-divider bg-surface px-3 py-1.5 text-[12px] text-secondary hover:bg-subtle hover:text-primary"
          onClick={follow}
        >
          <Icon name="arrow-up" className="size-3 rotate-180" />
          回到最新
        </button>
      )}
    </div>
  )
}
