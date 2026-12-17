import { EntryKind, entryImages, entryText, imageDataUrl } from "@pi/shared-types"
import type { ChatImage, ViewEntry } from "@pi/shared-types"
import { useRef, useState } from "react"
import { createPortal } from "react-dom"

import { useDialogFocus } from "../hooks/useDialogFocus.ts"
import { AssistantAvatar } from "./AssistantAvatar.tsx"
import { Icon } from "./Icon.tsx"
import { MarkdownText } from "./Markdown.tsx"

/** 条目的类型与内容都来自已提交副本；分隔线只对应真实上下文边界。 */
export function MessageRow({ entry, path, onOpenFile, onCopyPath }: {
  readonly entry: ViewEntry
  /** 这次工具结果对应的文件路径；没有就不提供文件动作。 */
  readonly path: string | undefined
  readonly onOpenFile: (path: string) => void
  readonly onCopyPath: (path: string) => void
}) {
  if (entry.kind === EntryKind.reset || entry.kind === EntryKind.compaction) {
    const handoff = entry.kind === EntryKind.reset ? entryText(entry) : ""
    return (
      <div className="pi-agent-context flex items-center gap-4 py-2 text-[11px] text-secondary">
        <span className="h-px min-w-4 flex-1 bg-divider" />
        <p className="max-w-[80%] text-center">{entry.kind === EntryKind.reset ? "上下文已重置" : "上下文已压缩"}{handoff === "" ? "" : `：${handoff}`}</p>
        <span className="h-px min-w-4 flex-1 bg-divider" />
      </div>
    )
  }

  if (entry.kind === EntryKind.toolResult) {
    const text = entryText(entry)
    return (
      <details className="pi-agent-disclosure pi-agent-tool-result min-w-0">
        <summary className="pi-agent-disclosure-heading">
          <Icon name="tool" className="text-tertiary" /><span>工具结果</span>
          <Icon name="chevron" className="pi-agent-chevron ml-auto size-3 text-secondary" />
        </summary>
        <div className="pi-agent-tool-detail">
          {path === undefined ? null : (
            <div className="mb-2 flex items-center gap-2">
              <span className="min-w-0 flex-1 truncate font-mono text-[11px] text-tertiary" data-tooltip={path}>{path}</span>
              <button type="button" className="pi-agent-action" onClick={() => onCopyPath(path)}>复制路径</button>
              <button type="button" className="pi-agent-action" onClick={() => onOpenFile(path)}>打开文件</button>
            </div>
          )}
          <pre className="max-h-64 overflow-auto font-mono text-[12px] leading-6 whitespace-pre-wrap break-words text-secondary">{text === "" ? "（没有输出）" : text}</pre>
        </div>
      </details>
    )
  }

  if (entry.kind === EntryKind.user) {
    return <UserMessage entry={entry} />
  }

  return (
    <div className="pi-agent-answer min-w-0">
      <div className="pi-agent-message-heading">
        <AssistantAvatar className="size-6" /><span>WorkPi</span>
      </div>
      <MarkdownText text={entryText(entry)} />
    </div>
  )
}

function UserMessage({ entry }: { readonly entry: ViewEntry }) {
  const [preview, setPreview] = useState<number | null>(null)
  const text = entryText(entry)
  const images = entryImages(entry)
  const selected = preview === null ? undefined : images[preview]
  return (
    <div className="pi-agent-user-message flex justify-end">
      <div className="flex max-w-[85%] min-w-0 flex-col items-end gap-2">
        {images.length === 0 ? null : (
          <div className="flex flex-wrap justify-end gap-2">
            {images.map((image, index) => (
              <button key={index} type="button" aria-label={`查看发送的图片 ${index + 1}`} className="size-20 shrink-0 overflow-hidden rounded-xl border border-divider bg-subtle" onClick={() => setPreview(index)}>
                <img src={imageDataUrl(image)} alt={`发送的图片 ${index + 1}`} className="size-full object-cover" />
              </button>
            ))}
          </div>
        )}
        {text === "" ? null : <p className="pi-agent-user-bubble max-w-full whitespace-pre-wrap break-words px-4 py-3 text-[14px] leading-6 text-primary">{linkify(text)}</p>}
      </div>
      {selected === undefined ? null : <ImagePreview image={selected} onClose={() => setPreview(null)} />}
    </div>
  )
}

export function ImagePreview({ image, onClose }: { readonly image: ChatImage; readonly onClose: () => void }) {
  const dialog = useRef<HTMLElement>(null)
  const closeButton = useRef<HTMLButtonElement>(null)
  useDialogFocus(dialog, closeButton, onClose)
  return createPortal(
    <div className="fixed inset-0 z-[100] flex items-center justify-center bg-black/70 p-6" onMouseDown={event => { if (event.target === event.currentTarget) onClose() }}>
      <section ref={dialog} role="dialog" aria-modal="true" aria-label="图片预览" tabIndex={-1} className="relative flex max-h-full max-w-full items-center justify-center">
        <img src={imageDataUrl(image)} alt="发送图片的原图" className="max-h-[calc(100dvh-48px)] max-w-full rounded-lg object-contain" />
        <button ref={closeButton} type="button" aria-label="关闭图片预览" className="absolute right-2 top-2 rounded-full border border-divider bg-surface p-2 text-primary hover:bg-subtle" onClick={onClose}>
          <Icon name="close" />
        </button>
      </section>
    </div>,
    document.body,
  )
}

function linkify(text: string) {
  const parts = text.split(/(https?:\/\/[^\s<>()，。！？、；]+)/g)
  return parts.map((part, index) => /^https?:\/\//.test(part)
    ? <a key={index} href={part} className="text-accent underline underline-offset-2">{part}</a>
    : part)
}
