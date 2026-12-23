import { useId, useState } from "react"
import type { ComponentProps } from "react"

import type { TimelineProcessItem, TimelineTool } from "../lib/conversationTimeline.ts"
import { Icon } from "./Icon.tsx"
import { MarkdownText } from "./Markdown.tsx"

const STATUS: Record<TimelineTool["status"], string> = {
  pending: "等待中", running: "执行中", success: "成功", failed: "失败", cancelled: "已取消", unknown: "状态未知",
}

const TOOL_ICONS: Readonly<Record<string, ComponentProps<typeof Icon>["name"]>> = {
  read: "file", write: "pencil", edit: "pencil", list_dir: "folder",
  glob: "search", grep: "search", apply_patch: "changes", git_commit: "branch",
  web_search: "globe", yach_search_documents: "search", yach_read_document: "file", yach_list_schedule: "clock",
}

const STATUS_ICONS: Record<TimelineTool["status"], ComponentProps<typeof Icon>["name"]> = {
  pending: "clock", running: "tool", success: "check", failed: "alert", cancelled: "stop", unknown: "thinking",
}

function title(tool: TimelineTool): string {
  const args = tool.args
  const path = typeof args?.["path"] === "string" ? args["path"] : undefined
  const command = typeof args?.["command"] === "string" ? args["command"] : undefined
  if ((tool.name === "bash" || tool.name === "powershell") && command !== undefined) return command
  if (tool.name === "yach_search_documents" && typeof args?.["query"] === "string") return `搜索知音楼文档：${args["query"]}`
  if (tool.name === "web_search") {
    const query = typeof args?.["query"] === "string" ? args["query"] : Array.isArray(args?.["queries"]) && typeof args["queries"][0] === "string" ? args["queries"][0] : undefined
    if (query) return `搜索网页：${query}`
  }
  const names: Record<string, string> = {
    read: "读取文件", write: "写入文件", edit: "编辑文件", list_dir: "查看目录",
    glob: "查找文件", grep: "搜索内容", apply_patch: "修改文件", git_commit: "提交更改",
    bash: "执行命令", powershell: "执行命令",
    web_search: "搜索网页", yach_search_documents: "搜索知音楼文档", yach_read_document: "读取知音楼文档", yach_list_schedule: "查询知音楼日程",
  }
  const label = names[tool.name] ?? tool.name
  return path === undefined ? label : `${label}：${path}`
}

export function ToolTimeline({ tools, onOpenFile, onCopyPath }: {
  readonly tools: readonly TimelineTool[]
  readonly onOpenFile: (path: string) => void
  readonly onCopyPath: (path: string) => void
}) {
  const commands = tools.every(tool => tool.name === "bash" || tool.name === "powershell")
  const active = tools.some(tool => tool.status === "pending" || tool.status === "running")
  const executing = tools.some(tool => tool.status === "running")
  const failed = tools.some(tool => tool.status === "failed")
  // 执行过程始终默认收起；状态变化不抢占用户的手动展开或折叠选择。
  const [open, setOpen] = useState(false)
  const status = executing ? "执行中" : active ? "等待中" : failed ? "有失败" : tools.some(tool => tool.status === "cancelled") ? "有取消" : tools.some(tool => tool.status === "unknown") ? "状态未知" : "已完成"
  if (tools.length === 0) return null
  return (
    <details open={open} onToggle={event => setOpen(event.currentTarget.open)} className="pi-agent-disclosure pi-agent-execution min-w-0" aria-label={commands ? "命令执行过程" : "工具执行过程"}>
      <summary className="pi-agent-disclosure-heading">
        <Icon name="tool" />
        <span className="pi-agent-disclosure-title">执行过程</span>
        <span className="pi-agent-disclosure-meta">{tools.length} {commands ? "条命令" : "项操作"}</span>
        <span className={`pi-agent-status ml-auto ${failed ? "pi-agent-status-emphasis" : ""}`}>{status}</span>
        <Icon name="chevron" className="pi-agent-chevron size-3.5" />
      </summary>
      <div className="pi-agent-tool-list">
        {tools.map(tool => <ToolTimelineRow key={tool.id} tool={tool} onOpenFile={onOpenFile} onCopyPath={onCopyPath} />)}
      </div>
    </details>
  )
}

export function ToolTimelineRow({ tool, onOpenFile, onCopyPath }: {
  readonly tool: TimelineTool
  readonly onOpenFile: (path: string) => void
  readonly onCopyPath: (path: string) => void
}) {
  // 失败只突出状态，不自动展开参数与输出；详情始终由用户主动打开。
  const [open, setOpen] = useState(false)
  const detailId = useId()
  const path = typeof tool.args?.["path"] === "string" && tool.args["path"].trim() !== "" ? tool.args["path"] : undefined
  const command = (tool.name === "bash" || tool.name === "powershell") && typeof tool.args?.["command"] === "string" ? tool.args["command"] : undefined
  const dropped = tool.droppedBytes !== undefined || tool.droppedLines !== undefined
  return (
    <div className="pi-agent-tool-row min-w-0" data-tool-call-id={tool.id}>
      <button type="button" aria-expanded={open} aria-controls={detailId} onClick={() => setOpen(value => !value)} className="pi-agent-tool-heading flex w-full min-w-0 items-center gap-2.5 text-left text-[13px] text-secondary">
        <Icon name={TOOL_ICONS[tool.name] ?? "tool"} className="size-3.5" />
        <span className={`min-w-0 flex-1 truncate ${command === undefined ? "" : "font-mono text-[12px]"}`} title={title(tool)}>{title(tool)}</span>
        <span className={`pi-agent-status ${tool.status === "failed" ? "pi-agent-status-emphasis" : ""}`}><Icon name={STATUS_ICONS[tool.status]} className="size-3" />{STATUS[tool.status]}</span>
        <Icon name="chevron" className={`size-3 text-tertiary transition-transform ${open ? "rotate-90" : ""}`} />
      </button>
      {open ? <div id={detailId} className="pi-agent-tool-detail text-[12px] text-secondary">
        <div className="flex items-center gap-2 text-[11px] font-medium text-secondary">
          <span>{command === undefined ? tool.name : tool.name === "powershell" ? "PowerShell" : "Shell"}</span>
          <span className="ml-auto">{command === undefined ? "调用参数与结果" : "命令与输出"}</span>
        </div>
        {command === undefined ? null : <pre className="mt-3 max-h-40 overflow-auto whitespace-pre-wrap break-all font-mono leading-5 text-primary">$ {command}</pre>}
        {command !== undefined || tool.args === undefined ? null : <pre className="mt-3 max-h-40 overflow-auto whitespace-pre-wrap break-all font-mono leading-5 text-tertiary">{JSON.stringify(tool.args, null, 2)}</pre>}
        {path === undefined ? null : <div className="mt-2 flex flex-wrap items-center gap-2">
          <button type="button" onClick={() => onCopyPath(path)} className="pi-agent-action">复制路径</button>
          <button type="button" onClick={() => onOpenFile(path)} className="pi-agent-action">打开文件</button>
        </div>}
        <pre className="pi-agent-tool-output mt-3 max-h-72 overflow-auto whitespace-pre-wrap break-words font-mono leading-5">{tool.output === "" ? tool.status === "running" || tool.status === "pending" ? "等待输出…" : "（没有输出）" : tool.output}</pre>
        {dropped ? <p className="mt-2 text-[11px] text-tertiary">实时输出已截断：省略 {tool.droppedLines ?? 0} 行 / {tool.droppedBytes ?? 0} 字节</p> : null}
      </div> : null}
    </div>
  )
}

function FailureNotice({ ariaLabel, title, message, children }: {
  readonly ariaLabel: string
  readonly title: string
  readonly message: string
  readonly children?: React.ReactNode
}) {
  const [open, setOpen] = useState(true)
  return <details open={open} onToggle={event => setOpen(event.currentTarget.open)} className="pi-agent-disclosure pi-agent-execution min-w-0" aria-label={ariaLabel}>
    <summary className="pi-agent-disclosure-heading">
      <Icon name="alert" />
      <span className="pi-agent-disclosure-title">{title}</span>
      <span className="pi-agent-disclosure-meta min-w-0 truncate">{message}</span>
      <span className="pi-agent-status ml-auto pi-agent-status-emphasis">失败</span>
      <Icon name="chevron" className="pi-agent-chevron size-3.5" />
    </summary>
    <div className="pi-agent-tool-list">
      <div className="pi-agent-tool-row min-w-0" role="alert">
        <div className="pi-agent-tool-heading flex w-full min-w-0 items-center gap-2.5 text-left text-[13px] text-secondary">
          <Icon name="alert" className="size-3.5" />
          <span className="min-w-0 flex-1 whitespace-pre-wrap break-words">{message}</span>
          {children}
        </div>
      </div>
    </div>
  </details>
}

export function GenerationFailureNotice({ message, retryInSeconds, onRetry, retryDisabled, retrying }: {
  readonly message: string
  readonly retryInSeconds?: number
  readonly onRetry?: () => void
  readonly retryDisabled?: boolean
  readonly retrying?: boolean
}) {
  return <FailureNotice ariaLabel="生成失败" title="生成失败" message={message}>
    {onRetry === undefined ? retryInSeconds === undefined ? null : (
      <span className="shrink-0 tabular-nums text-[11px] text-tertiary">
        {retryInSeconds === 0 ? "即将重试…" : `${retryInSeconds} 秒后重试`}
      </span>
    ) : (
      <button
        type="button"
        className="pi-agent-action pi-agent-action-confirm shrink-0"
        disabled={retryDisabled}
        onClick={onRetry}
        data-tooltip="用同样的输入重新提交"
      >
        {retrying ? "重试中…" : "重试"}
      </button>
    )}
  </FailureNotice>
}

export function CompactionFailureNotice({ message }: { readonly message: string }) {
  return <FailureNotice ariaLabel="压缩失败" title="压缩失败" message={message} />
}

export function ThinkingDisclosure({ text, live }: { readonly text: string; readonly live: boolean }) {
  return <details className="pi-agent-disclosure pi-agent-thinking min-w-0" aria-label="思考过程">
    <summary className="pi-agent-disclosure-heading">
      <Icon name="thinking" />
      <span className="pi-agent-disclosure-title">思考过程</span>
      <span className="pi-agent-status ml-auto">{live ? "正在思考" : "已结束"}</span>
      <Icon name="chevron" className="pi-agent-chevron size-3.5" />
    </summary>
    <div className="pi-agent-thinking-content max-h-72 overflow-auto"><MarkdownText text={text} /></div>
  </details>
}

export function ProcessDisclosure({ items, onOpenFile, onCopyPath }: {
  readonly items: readonly TimelineProcessItem[]
  readonly onOpenFile: (path: string) => void
  readonly onCopyPath: (path: string) => void
}) {
  const tools = items.flatMap(item => item.kind === "tools" ? item.tools : [])
  const thoughts = items.flatMap(item => item.kind === "thinking" ? [item] : [])
  const commands = tools.every(tool => tool.name === "bash" || tool.name === "powershell")
  const active = tools.some(tool => tool.status === "pending" || tool.status === "running")
  const failed = tools.some(tool => tool.status === "failed")
  const status = active ? tools.some(tool => tool.status === "running") ? "执行中" : "等待中" : failed ? "有失败" : thoughts.some(thought => thought.live) ? "正在思考" : "已完成"
  // 摘要只保留稳定的概括信息；具体命令与参数隐藏在展开后的列表里，避免每条新命令先外露再收起造成跳动。
  const processTitle = tools.length === 0 ? "思考过程" : thoughts.length === 0 ? "执行过程" : "执行与思考"
  const details = [
    tools.length === 0 ? undefined : `${tools.length} ${commands ? "条命令" : "项操作"}`,
    thoughts.length === 0 ? undefined : `${thoughts.length} 次思考`,
  ].filter((value): value is string => value !== undefined)
  if (items.length === 0) return null
  return <details className="pi-agent-disclosure pi-agent-process min-w-0" aria-label="执行与思考详情">
    <summary className="pi-agent-disclosure-heading">
      <Icon name={tools.length === 0 ? "thinking" : "tool"} />
      <span className="pi-agent-disclosure-title min-w-0 truncate">{processTitle}</span>
      <span className="pi-agent-disclosure-meta">{details.join(" · ")}</span>
      <span className={`pi-agent-status ml-auto ${failed ? "pi-agent-status-emphasis" : ""}`}>{status}</span>
      <Icon name="chevron" className="pi-agent-chevron size-3.5" />
    </summary>
    <div className="pi-agent-process-content">
      {thoughts.length === 0 ? null : <section className="pi-agent-process-section">
        <p className="pi-agent-process-section-heading"><Icon name="thinking" className="size-3.5" />思考记录 <span>{thoughts.length} 次</span></p>
        <div className="pi-agent-process-thinking-list">
          {thoughts.map(thought => <div key={thought.key} className="pi-agent-thinking-content"><MarkdownText text={thought.text} /></div>)}
        </div>
      </section>}
      {tools.length === 0 ? null : <section className="pi-agent-process-section">
        <p className="pi-agent-process-section-heading"><Icon name="tool" className="size-3.5" />执行记录 <span>{tools.length} {commands ? "条命令" : "项操作"}</span></p>
        <div className="pi-agent-tool-list">
          {tools.map(tool => <ToolTimelineRow key={tool.id} tool={tool} onOpenFile={onOpenFile} onCopyPath={onCopyPath} />)}
        </div>
      </section>}
    </div>
  </details>
}
