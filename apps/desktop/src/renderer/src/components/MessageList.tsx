/**
 * 消息列表只画已提交条目与 live 文本；最终回答与同内容的流式片段不重复显示。
 */
import { useEffect, useId } from "react"

import { EntryKind } from "@pi/shared-types"
import type { ChangeSummaryView, SubappInstallation, ViewEntry, ViewSnapshot } from "@pi/shared-types"

import type { QueuedItem, ToolSlot } from "../docs.ts"
import { useStickToBottom } from "../hooks/useStickToBottom.ts"
import { conversationTimeline, liveAssistantBlocks } from "../lib/conversationTimeline.ts"
import { subappProgress } from "../lib/subappProgress.ts"
import { AssistantAvatar } from "./AssistantAvatar.tsx"
import { Icon } from "./Icon.tsx"
import { ChangeSummaryCard } from "./ChangeSummaryCard.tsx"
import { MessageRow } from "./MessageRow.tsx"
import { StreamingMarkdown } from "./StreamingMarkdown.tsx"
import { SubappCreationProgress } from "./SubappCreationProgress.tsx"
import { ThinkingDisclosure, ToolTimeline } from "./ToolTimeline.tsx"
import "../styles/agent-timeline.css"

const SUGGESTIONS = [
  { icon: "folder", title: "梳理项目", description: "了解结构与启动方式", prompt: "请查看当前工作区的目录结构和项目说明，概括项目的用途、主要模块和启动方式。" },
  { icon: "search", title: "定位问题", description: "检查项目，找到原因", prompt: "请查看当前项目的检查与构建脚本，运行合适的检查，帮我定位发现的问题并提出修复建议。" },
  { icon: "file", title: "整理文档", description: "写一份清晰的使用指南", prompt: "请阅读当前工作区的项目说明，整理一份简明的使用指南，包含启动步骤、常用命令和注意事项。" },
] as const

export type MessageListProps = {
  readonly snapshot: ViewSnapshot | undefined
  readonly running: boolean
  readonly tools: readonly ToolSlot[]
  readonly queued: readonly QueuedItem[]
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
  /** 将建议填入输入草稿；共享聊天可不提供此能力。 */
  readonly onPrompt?: (prompt: string) => void
}

// 已提交历史 + 实时生成 + 实时工具状态 + 排队输入统一组织成对话区 UI 的组件
export function MessageList({ snapshot, running, tools, queued, installations, installCandidateId, onOpenFile, onCopyPath, onEdited, onRevert, changes, touchedPaths, onPrompt }: MessageListProps) {
  const emptyTitleId = useId()
  const progress = subappProgress(snapshot, tools, running, installations, installCandidateId)
  const timeline = conversationTimeline(snapshot, tools, progress.hiddenEntries, progress.hiddenCalls)
  const entries = snapshot?.entries ?? []
  // Runtime commits the final entry and removes the live partial in the same transaction.
  const liveBlocks = running ? liveAssistantBlocks(snapshot) : []
  const liveLength = liveBlocks.reduce((total, block) => total + block.text.length, 0)
  const empty = timeline.length === 0 && !running && queued.length === 0
  // 只有用户本来就在底部时才跟随流式内容；往上翻就不动，靠「回到最新」回去
  const { scroller, content, stuck, onScroll, follow, nudge } = useStickToBottom(snapshot?.conversation.id)
  const lastEntry = entries.at(-1)

  // 自己发出的消息、重置：无论之前滚到哪，都回到最新（那时用户关心的就是刚发生的事）
  useEffect(() => {
    if (lastEntry === undefined) return
    if (lastEntry.kind !== EntryKind.user && lastEntry.kind !== EntryKind.reset) return
    follow()
  }, [lastEntry?.id, lastEntry?.kind, follow])

  // 条目从流式节点变成正式消息时高度会变但不一定触发 ResizeObserver；贴底时补一次。
  useEffect(() => {
    nudge()
  }, [entries.length, liveLength, nudge])

  return (
    <div className="pi-agent-chat relative flex min-h-0 flex-1 flex-col">
      {progress.tasks.length === 0 ? null : <SubappCreationProgress key={snapshot?.conversation.id} tasks={progress.tasks} />}
      <div ref={scroller} onScroll={onScroll} aria-label="会话内容" className="min-h-0 flex-1 overflow-y-auto">
        <div ref={content} className={`pi-agent-content mx-auto w-full max-w-[var(--pi-content-max)] px-6 py-10 ${empty ? "flex min-h-full flex-col items-center justify-center" : "pi-agent-transcript"}`}>
          {empty ? (
            <section className="pi-agent-empty" aria-labelledby={emptyTitleId}>
              <span className="pi-agent-empty-mark"><Icon name="sparkles" className="size-5" /></span>
              <h2 id={emptyTitleId}>今天，想完成什么？</h2>
              <p>{snapshot === undefined ? "正在准备工作区…" : "把任务交给 WorkPi，一起把想法变成结果。"}</p>
              {onPrompt === undefined ? null : (
                <div className="pi-agent-suggestions" aria-label="任务建议">
                  {SUGGESTIONS.map(suggestion => (
                    <button key={suggestion.title} type="button" className="pi-agent-suggestion" disabled={snapshot === undefined} onClick={() => onPrompt(suggestion.prompt)}>
                      <Icon name={suggestion.icon} />
                      <span><strong>{suggestion.title}</strong><span>{suggestion.description}</span></span>
                      <Icon name="chevron" className="pi-agent-suggestion-arrow size-3.5" />
                    </button>
                  ))}
                </div>
              )}
            </section>
          ) : null}

          {timeline.map(item => {
            const key = `${snapshot?.conversation.id ?? ""}:${item.key}`
            if (item.kind === "entry") return <MessageRow key={key} entry={item.entry} path={undefined} onOpenFile={onOpenFile} onCopyPath={onCopyPath} />
            if (item.kind === "tools") return <ToolTimeline key={key} tools={item.tools} onOpenFile={onOpenFile} onCopyPath={onCopyPath} />
            if (item.kind === "thinking") return <ThinkingDisclosure key={key} text={item.text} live={item.live} />
            const entry: ViewEntry = { id: 0, conversationId: snapshot?.conversation.id ?? 0, kind: EntryKind.assistant, model: [{ role: "assistant", content: [{ type: "text", text: item.text }] }] }
            return <MessageRow key={key} entry={entry} path={undefined} onOpenFile={onOpenFile} onCopyPath={onCopyPath} />
          })}

          {liveBlocks.map(block => block.kind === "thinking"
            ? <ThinkingDisclosure key={`live-${snapshot?.conversation.id}-${block.index}`} text={block.text} live />
            : <div key={`live-${snapshot?.conversation.id}-${block.index}`} className="pi-agent-answer">
              <p className="pi-agent-message-heading"><AssistantAvatar className="size-6" /><span>WorkPi</span><span className="pi-agent-status">正在生成</span></p>
              <StreamingMarkdown text={block.text} />
            </div>)}
          {running && liveBlocks.length === 0 && !tools.some(tool => tool.status === "running" || tool.status === "pending") ? <p role="status" className="pi-agent-message-heading"><AssistantAvatar className="size-6" /><span>WorkPi</span><span className="pi-agent-status">正在处理…</span></p> : null}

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
                {queued.map((item) => (
                  <li key={item.id} className="pi-agent-user-bubble max-h-40 max-w-full overflow-y-auto whitespace-pre-wrap break-words px-4 py-2.5 text-[13px] leading-6 text-secondary">
                    {item.mode === "steer" ? <span className="mr-1.5 text-[11px] text-tertiary">插话</span> : null}
                    {item.text === "" ? "（记录）" : item.text}
                  </li>
                ))}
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
