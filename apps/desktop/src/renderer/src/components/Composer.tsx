/** Enter 发送（包括粘贴的图片），Shift+Enter 换行。 */
import { useLayoutEffect, useRef, useState, useSyncExternalStore } from "react"
import type { ClipboardEvent, ReactNode } from "react"
import { imageDataUrl, isImageMimeType, MAX_CHAT_IMAGE_BYTES, MAX_CHAT_IMAGES, MAX_CHAT_IMAGES_BYTES } from "@pi/shared-types"
import type { ApprovalMode, ChatImage, ConversationId, ImageMimeType, ModelSettingsView, ModelThinkingLevel, WorkspaceGrantScope, WorkspaceTrust, WorkspaceView } from "@pi/shared-types"

import type { ChatDrafts, ImageRead } from "../lib/chatDrafts.ts"
import { Icon } from "./Icon.tsx"
import { ImagePreview } from "./MessageRow.tsx"
import { ApprovalPicker } from "./ApprovalPicker.tsx"
import { WorkspacePicker } from "./WorkspacePicker.tsx"
import { ModelPicker } from "./ModelPicker.tsx"
import { TextCaret } from "./TextCaret.tsx"
import { Button } from "./ui/Button.tsx"

export type ComposerProps = {
  readonly conversationId: ConversationId | undefined
  readonly drafts: ChatDrafts
  readonly disabled: boolean
  readonly running: boolean
  readonly modelOptions: ModelSettingsView["models"]
  readonly modelId: string | undefined
  readonly thinkingLevel: ModelThinkingLevel
  readonly modelDisabled: boolean
  readonly onModelChange: (modelId: string) => Promise<boolean>
  readonly onThinkingChange: (level: ModelThinkingLevel) => Promise<boolean>
  readonly onSend: (text: string, images: readonly ChatImage[]) => Promise<boolean>
  readonly onAbort: () => void
  /** 宿主嵌入场景可以隐藏尚未接入的附件和停止能力。 */
  readonly allowImages?: boolean
  readonly allowAbort?: boolean
  readonly allowThinking?: boolean
  readonly controls?: ReactNode
  /** 审批模式选择器；宿主嵌入场景不传就不显示。 */
  readonly approval?: {
    readonly mode: ApprovalMode
    readonly disabled: boolean
    readonly onChange: (mode: ApprovalMode) => Promise<boolean>
    readonly onOpenSecurity?: () => void
  }
  readonly workspace?: {
    readonly view: WorkspaceView
    readonly disabled: boolean
    readonly onBindProject: () => Promise<boolean>
    readonly onResetTask: () => Promise<boolean>
    readonly onSetTrust: (trust: WorkspaceTrust) => Promise<boolean>
    readonly onAddGrant: (input: { readonly read: boolean; readonly write: boolean; readonly delete: boolean; readonly scope: WorkspaceGrantScope }) => Promise<boolean>
    readonly onRemoveGrant: (path: string, scope: WorkspaceGrantScope) => Promise<boolean>
  }
  readonly placeholder?: string
  readonly maxLength?: number
}

export function Composer({ conversationId, drafts, disabled, running, modelOptions, modelId, thinkingLevel, modelDisabled, onModelChange, onThinkingChange, onSend, onAbort, allowImages = true, allowAbort = true, allowThinking = true, controls, approval, workspace, placeholder, maxLength }: ComposerProps) {
  const { text: draft, images, sending, imageError } = useSyncExternalStore(drafts.subscribe, () => drafts.get(conversationId))
  const textarea = useRef<HTMLTextAreaElement>(null)
  const fileInput = useRef<HTMLInputElement>(null)
  const dragDepth = useRef(0)
  const [dragging, setDragging] = useState(false)
  const [preview, setPreview] = useState<ChatImage | null>(null)

  useLayoutEffect(() => {
    const input = textarea.current
    if (input === null) return
    input.style.height = "auto"
    input.style.height = `${input.scrollHeight}px`
  }, [draft])

  const addImages = (files: readonly File[]): void => {
    if (files.length === 0) return
    const current = drafts.get(conversationId)
    if (current.sending || disabled || conversationId === undefined) return
    if (current.images.length + files.length > MAX_CHAT_IMAGES) {
      drafts.update(conversationId, value => ({ ...value, imageError: `一次最多添加 ${MAX_CHAT_IMAGES} 张图片。` }))
      return
    }
    if (files.some(file => !isImageMimeType(file.type))) {
      drafts.update(conversationId, value => ({ ...value, imageError: "仅支持 PNG、JPEG、GIF 和 WebP 图片。" }))
      return
    }
    if (files.some(file => file.size === 0 || file.size > MAX_CHAT_IMAGE_BYTES)) {
      drafts.update(conversationId, value => ({ ...value, imageError: "图片不能为空，单张不能超过 5 MB。" }))
      return
    }
    if (current.images.reduce((sum, image) => sum + image.size, 0) + files.reduce((sum, file) => sum + file.size, 0) > MAX_CHAT_IMAGES_BYTES) {
      drafts.update(conversationId, value => ({ ...value, imageError: "图片总大小不能超过 10 MB。" }))
      return
    }
    const additions = files.map(file => {
      const id = crypto.randomUUID()
      const result = readImage(file, file.type as ImageMimeType)
      void result.then(read => {
        drafts.update(conversationId, value => ({ ...value, images: value.images.map(image => image.id !== id ? image : "image" in read ? { ...image, preview: read.image } : { ...image, error: read.error }) }), true)
      })
      return { id, size: file.size, result }
    })
    drafts.update(conversationId, value => ({ ...value, images: [...value.images, ...additions], imageError: undefined }))
  }

  const paste = (event: ClipboardEvent<HTMLTextAreaElement>): void => {
    if (!allowImages) return
    const files = Array.from(event.clipboardData.items)
      .filter(item => item.kind === "file" && item.type.startsWith("image/"))
      .map(item => item.getAsFile())
      .filter((file): file is File => file !== null)
    if (files.length === 0) return
    // 有纯文本时保留浏览器的文字粘贴行为；图片单独加入草稿。
    if (!event.clipboardData.types.includes("text/plain")) event.preventDefault()
    addImages(files)
  }

  const send = async (): Promise<void> => {
    const current = drafts.get(conversationId)
    const text = current.text.trim()
    const attachments = current.images
    if ((text === "" && attachments.length === 0) || disabled || current.sending || conversationId === undefined) return
    drafts.update(conversationId, value => ({ ...value, sending: true }))
    try {
      const results = await Promise.all(attachments.map(image => image.result))
      const failed = results.find(result => "error" in result)
      if (failed !== undefined && "error" in failed) {
        drafts.update(conversationId, value => ({ ...value, imageError: failed.error }), true)
        return
      }
      const ready = results.flatMap(result => "image" in result ? [result.image] : [])
      if (await onSend(text, ready)) {
        drafts.update(conversationId, value => ({ ...value, text: "", images: [], imageError: undefined }), true)
      }
    } finally {
      drafts.update(conversationId, value => ({ ...value, sending: false }), true)
    }
  }

  return (
    <div className="pi-composer-workspace shrink-0 px-4 pt-3 pb-4 sm:px-6 sm:pb-5">
      <div className="mx-auto w-full max-w-[var(--pi-content-max)]">
        <div className={`pi-composer relative border border-control-border bg-surface px-4 pt-3 pb-3 transition-[border-color,box-shadow] duration-150 hover:border-black/20 focus-within:border-black/30 ${dragging ? "is-dragging" : ""}`}
          onDragEnter={event => {
            if (!allowImages || disabled || sending || !event.dataTransfer.types.includes("Files")) return
            event.preventDefault(); dragDepth.current += 1; setDragging(true)
          }}
          onDragOver={event => {
            if (!event.dataTransfer.types.includes("Files")) return
            event.preventDefault(); event.dataTransfer.dropEffect = allowImages && !disabled && !sending ? "copy" : "none"
          }}
          onDragLeave={event => {
            if (!event.dataTransfer.types.includes("Files")) return
            event.preventDefault(); dragDepth.current = Math.max(0, dragDepth.current - 1)
            if (dragDepth.current === 0) setDragging(false)
          }}
          onDrop={event => {
            if (!event.dataTransfer.types.includes("Files")) return
            event.preventDefault(); dragDepth.current = 0; setDragging(false)
            if (allowImages && !disabled && !sending) addImages(Array.from(event.dataTransfer.files))
          }}>
          {dragging ? <div className="pi-composer-drop" aria-live="polite"><Icon name="upload" className="size-5" /><span>松开以添加图片</span><span className="text-[11px] text-tertiary">PNG、JPEG、GIF、WebP</span></div> : null}
          {images.length === 0 ? null : <div className="mb-2 flex flex-wrap gap-2" aria-label="待发送的图片">
            {images.map((image, index) => <div key={image.id} className="relative h-20 w-20 rounded-lg border border-divider bg-subtle">
              {image.preview === undefined ? <span className="flex h-full items-center justify-center text-[11px] text-tertiary">{image.error === undefined ? "读取中…" : "读取失败"}</span> : <button type="button" aria-label={`预览待发送图片 ${index + 1}`} disabled={sending} onClick={() => setPreview(image.preview!)} className="block size-full overflow-hidden rounded-lg"><img src={imageDataUrl(image.preview)} alt={`待发送图片 ${index + 1}`} className="size-full object-cover" /></button>}
              <button type="button" aria-label={`移除图片 ${index + 1}`} disabled={sending} onClick={() => drafts.update(conversationId, value => ({ ...value, images: value.images.filter(item => item.id !== image.id), imageError: undefined }))} className="absolute -top-2 -right-2 rounded-full border border-divider bg-surface p-1 text-secondary shadow-sm hover:text-danger disabled:opacity-50"><Icon name="close" className="size-3" /></button>
            </div>)}
          </div>}
          <div className="relative">
            <textarea
              ref={textarea}
              aria-label="消息输入"
              className="block max-h-[220px] min-h-[64px] w-full resize-none overflow-y-auto bg-transparent py-1 text-[14px] leading-6 text-primary outline-none placeholder:text-tertiary"
              placeholder={disabled ? "先选一个会话…" : placeholder ?? "描述任务，交给 WorkPi…"}
              rows={1}
              maxLength={maxLength}
              value={draft}
              disabled={disabled || sending}
              onChange={(event) => drafts.update(conversationId, value => ({ ...value, text: event.target.value }))}
              onPaste={paste}
              onKeyDown={(event) => {
                if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) {
                  event.preventDefault()
                  void send()
                }
              }}
            />
            <TextCaret target={textarea} value={draft} disabled={disabled || sending} />
          </div>
          {imageError === undefined ? null : <p role="alert" className="pb-1 text-[11px] text-danger">{imageError}</p>}
          <div className="flex min-w-0 items-center gap-2 pt-1">
            {allowImages ? <><input ref={fileInput} type="file" accept="image/png,image/jpeg,image/gif,image/webp" multiple className="hidden" tabIndex={-1} disabled={disabled || sending} onChange={event => {
              addImages(Array.from(event.currentTarget.files ?? []))
              event.currentTarget.value = ""
            }} />
            <button type="button" aria-label="添加图片" data-tooltip="添加图片 · 支持粘贴或拖拽" disabled={disabled || sending} onClick={() => fileInput.current?.click()} className="flex size-8 shrink-0 items-center justify-center rounded-full bg-subtle text-secondary hover:bg-hover hover:text-primary active:bg-selection">
              <Icon name="attachment" className="size-[17px]" />
            </button></> : null}
            {workspace === undefined ? null : <WorkspacePicker view={workspace.view} disabled={workspace.disabled} onBindProject={workspace.onBindProject} onResetTask={workspace.onResetTask} onSetTrust={workspace.onSetTrust} onAddGrant={workspace.onAddGrant} onRemoveGrant={workspace.onRemoveGrant} />}
            {approval === undefined ? null : <ApprovalPicker mode={approval.mode} disabled={approval.disabled} onChange={approval.onChange} onOpenSecurity={approval.onOpenSecurity} />}
            {controls}
            <span role="status" className="pi-composer-status min-w-0 flex-1 truncate text-[11px] text-tertiary">{sending ? "正在发送…" : running ? allowAbort ? "新消息将排队" : "正在生成…" : ""}</span>
            <ModelPicker models={modelOptions} modelId={modelId} thinkingLevel={thinkingLevel} disabled={modelDisabled || sending} onModelChange={onModelChange} onThinkingChange={onThinkingChange} allowThinking={allowThinking} />
            {running && allowAbort ? <Button variant="secondary" size="icon" className="pi-composer-round" aria-label="停止生成" onClick={onAbort} data-tooltip="停止生成">
              <Icon name="stop" className="size-3.5" />
            </Button> : null}
            <Button variant="primary" size="icon" className="pi-composer-round pi-composer-send" loading={sending} aria-label={sending ? "发送中" : "发送消息"} data-tooltip={running ? "发送并排队" : "发送消息"} disabled={disabled || (draft.trim() === "" && images.length === 0)} onClick={() => { void send() }}>
              {sending ? null : <Icon name="arrow-up" className="size-5" />}
            </Button>
          </div>
        </div>
        <div className="pi-composer-footer"><span>在本机工作区中执行任务</span><span><kbd>Enter</kbd> 发送<span className="mx-2">·</span><kbd>Shift + Enter</kbd> 换行</span></div>
      </div>
      {preview === null ? null : <ImagePreview image={preview} onClose={() => setPreview(null)} />}
    </div>
  )
}

function readImage(file: File, mimeType: ImageMimeType): Promise<ImageRead> {
  return new Promise(resolve => {
    const reader = new FileReader()
    reader.onload = () => {
      const prefix = `data:${mimeType};base64,`
      if (typeof reader.result !== "string" || !reader.result.startsWith(prefix)) resolve({ error: "读取图片失败，请重新粘贴。" })
      else resolve({ image: { type: "image", mimeType, data: reader.result.slice(prefix.length) } })
    }
    reader.onerror = () => resolve({ error: "读取图片失败，请重新粘贴。" })
    reader.onabort = () => resolve({ error: "读取图片已中断，请重新粘贴。" })
    reader.readAsDataURL(file)
  })
}
