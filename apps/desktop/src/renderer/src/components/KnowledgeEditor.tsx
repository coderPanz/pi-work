import { useCallback, useEffect, useRef, useState, type ClipboardEvent, type ComponentType } from "react"
import { EditorContent, useEditor, type Editor } from "@tiptap/react"
import { Bold, Italic, Strikethrough, Code2, List, ListOrdered, ListTodo, Quote, SquareCode, Table2, Link2, Undo2, Redo2, Rows3, Columns3, Trash2 } from "lucide-react"
import { isImageMimeType, MAX_CHAT_IMAGE_BYTES, MAX_CHAT_IMAGES, MAX_CHAT_IMAGES_BYTES } from "@pi/shared-types"
import { invoke } from "../ipc.ts"
import { canEditVisually, knowledgeEditorExtensions } from "../lib/knowledgeEditor.ts"
import { ActionMenu, ActionMenuItem } from "./ActionMenu.tsx"
import { Icon } from "./Icon.tsx"
import { Button } from "./ui/Button.tsx"
import { KnowledgeTextDialog } from "./KnowledgeTextDialog.tsx"

type Props = { readonly content: string; readonly disabled: boolean; readonly onChange: (value: string) => void; readonly onImagePendingChange: (pending: boolean) => void }

function clipboardImages(clipboard: DataTransfer): File[] {
  return Array.from(clipboard.items).filter(item => item.kind === "file" && item.type.startsWith("image/")).flatMap(item => {
    const file = item.getAsFile()
    return file === null ? [] : [file]
  })
}

function imageError(files: File[]): string | undefined {
  if (files.length > MAX_CHAT_IMAGES) return `一次最多粘贴 ${MAX_CHAT_IMAGES} 张图片。`
  if (files.some(file => !isImageMimeType(file.type))) return "仅支持 PNG、JPEG、GIF 和 WebP 图片。"
  if (files.some(file => file.size === 0 || file.size > MAX_CHAT_IMAGE_BYTES)) return "图片不能为空，单张不能超过 5 MB。"
  if (files.reduce((total, file) => total + file.size, 0) > MAX_CHAT_IMAGES_BYTES) return "一次粘贴的图片总大小不能超过 10 MB。"
  return undefined
}

async function saveImage(file: File): Promise<string> {
  if (!isImageMimeType(file.type)) throw new Error("图片格式不支持。")
  const mimeType = file.type
  const data = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader()
    reader.onerror = () => reject(new Error("无法读取图片，请重新粘贴。"))
    reader.onload = () => {
      const prefix = `data:${mimeType};base64,`
      if (typeof reader.result !== "string" || !reader.result.startsWith(prefix)) reject(new Error("无法读取图片，请重新粘贴。"))
      else resolve(reader.result.slice(prefix.length))
    }
    reader.readAsDataURL(file)
  })
  return (await invoke("knowledge.saveImage", { image: { type: "image", mimeType, data } })).path
}

function useImageUploads(onPendingChange: (pending: boolean) => void) {
  const [error, setError] = useState<string>()
  const [pending, setPending] = useState(false)
  const count = useRef(0)
  const mounted = useRef(true)
  useEffect(() => { mounted.current = true; return () => { mounted.current = false } }, [])
  const begin = (): void => { count.current += 1; setError(undefined); setPending(true); onPendingChange(true) }
  const finish = (): void => {
    count.current -= 1
    if (count.current === 0 && mounted.current) { setPending(false); onPendingChange(false) }
  }
  const report = (cause: unknown): void => { if (mounted.current) setError(cause instanceof Error ? cause.message : "图片保存失败，请重新粘贴。") }
  return { error, pending, begin, finish, report }
}

function ToolButton({ label, glyph: Glyph, active = false, disabled = false, onClick }: {
  readonly label: string; readonly glyph: ComponentType<{ className?: string; strokeWidth?: number }>
  readonly active?: boolean; readonly disabled?: boolean; readonly onClick: () => void
}) {
  return <Button variant="ghost" size="icon" aria-label={label} aria-pressed={active} title={label} disabled={disabled} onMouseDown={event => event.preventDefault()} onClick={onClick}><span aria-hidden="true"><Glyph className="size-4" strokeWidth={1.75} /></span></Button>
}

function VisualEditor({ content, disabled, onChange, onImagePendingChange }: Props) {
  const [headingMenu, setHeadingMenu] = useState<DOMRect>()
  const [linkDialog, setLinkDialog] = useState(false)
  const uploads = useImageUploads(onImagePendingChange)
  const editor = useEditor({
    extensions: knowledgeEditorExtensions,
    content,
    contentType: "markdown",
    editable: !disabled,
    shouldRerenderOnTransaction: true,
    editorProps: {
      attributes: { class: "pi-knowledge-editor pi-markdown", "aria-label": "文档正文", role: "textbox", "aria-multiline": "true" },
      handlePaste: (view, event) => {
        if (event.clipboardData === null || !view.editable) return false
        const files = clipboardImages(event.clipboardData)
        if (files.length === 0) return false
        const error = imageError(files)
        if (error !== undefined) { uploads.report(new Error(error)); return !event.clipboardData.types.includes("text/plain") }
        const imageType = view.state.schema.nodes["image"]
        if (imageType === undefined) return false
        const pending = files.map(file => ({ file, url: URL.createObjectURL(file) }))
        uploads.begin()
        let transaction = view.state.tr
        const text = event.clipboardData.getData("text/plain")
        if (text) transaction = transaction.insertText(text)
        for (const item of pending) transaction = transaction.replaceSelectionWith(imageType.create({ src: item.url, alt: "粘贴的图片" }))
        view.dispatch(transaction.scrollIntoView())
        void Promise.all(pending.map(async item => {
          try {
            const path = await saveImage(item.file)
            if (!view.isDestroyed) {
              let next = view.state.tr
              view.state.doc.descendants((node, position) => {
                if (node.type === imageType && node.attrs["src"] === item.url) next = next.setNodeMarkup(position, undefined, { ...node.attrs, src: path })
              })
              if (next.docChanged) view.dispatch(next)
            }
          } catch (cause) {
            uploads.report(cause)
            if (!view.isDestroyed) {
              let position: number | undefined
              view.state.doc.descendants((node, offset) => { if (node.type === imageType && node.attrs["src"] === item.url) position = offset })
              if (position !== undefined) view.dispatch(view.state.tr.delete(position, position + 1))
            }
          } finally { URL.revokeObjectURL(item.url) }
        })).finally(uploads.finish)
        return true
      },
    },
    onUpdate: ({ editor: instance }) => onChange(instance.getMarkdown()),
  })
  useEffect(() => { editor?.setEditable(!disabled, false) }, [editor, disabled])
  const closeHeading = useCallback(() => setHeadingMenu(undefined), [])
  if (editor === null) return null
  const command = (fn: (instance: Editor) => void): void => { if (!disabled) fn(editor) }
  const heading = editor.isActive("heading", { level: 1 }) ? "标题 1" : editor.isActive("heading", { level: 2 }) ? "标题 2" : editor.isActive("heading", { level: 3 }) ? "标题 3" : "正文"
  return <>
    {linkDialog ? <KnowledgeTextDialog title="插入链接" label="链接地址" initial={String(editor.getAttributes("link").href ?? "")} busy={disabled} onCancel={() => setLinkDialog(false)} onSave={value => { const href = /^(https?:\/\/|mailto:)/i.test(value) ? value : `https://${value}`; editor.chain().focus().extendMarkRange("link").setLink({ href }).run(); setLinkDialog(false) }} /> : null}
    <div role="toolbar" aria-label="文档格式工具栏" className="knowledge-format-toolbar">
      <Button variant="ghost" size="sm" data-knowledge-heading="" aria-label="文本样式" aria-haspopup="menu" aria-expanded={headingMenu !== undefined} disabled={disabled} onMouseDown={event => event.preventDefault()} onClick={event => setHeadingMenu(event.currentTarget.getBoundingClientRect())} className="knowledge-heading-button">{heading}<Icon name="chevron" className="size-3.5 rotate-90" /></Button>
      {headingMenu ? <ActionMenu anchor={headingMenu} height={144} label="文本样式" triggerSelector="[data-knowledge-heading]" onClose={closeHeading}>
        <ActionMenuItem icon="file" label="正文" hint="正文" onClick={() => { editor.chain().focus().setParagraph().run(); closeHeading() }} />
        {([1, 2, 3] as const).map(level => <ActionMenuItem key={level} icon="file" label={`标题 ${level}`} hint={`标题 ${level}`} onClick={() => { editor.chain().focus().toggleHeading({ level }).run(); closeHeading() }} />)}
      </ActionMenu> : null}
      <span aria-hidden="true" className="knowledge-format-divider" />
      <ToolButton label="粗体" glyph={Bold} active={editor.isActive("bold")} disabled={disabled} onClick={() => command(e => { e.chain().focus().toggleBold().run() })} />
      <ToolButton label="斜体" glyph={Italic} active={editor.isActive("italic")} disabled={disabled} onClick={() => command(e => { e.chain().focus().toggleItalic().run() })} />
      <ToolButton label="删除线" glyph={Strikethrough} active={editor.isActive("strike")} disabled={disabled} onClick={() => command(e => { e.chain().focus().toggleStrike().run() })} />
      <ToolButton label="行内代码" glyph={Code2} active={editor.isActive("code")} disabled={disabled} onClick={() => command(e => { e.chain().focus().toggleCode().run() })} />
      <ToolButton label="链接" glyph={Link2} active={editor.isActive("link")} disabled={disabled || editor.state.selection.empty && !editor.isActive("link")} onClick={() => setLinkDialog(true)} />
      <span aria-hidden="true" className="knowledge-format-divider" />
      <ToolButton label="项目列表" glyph={List} active={editor.isActive("bulletList")} disabled={disabled} onClick={() => command(e => { e.chain().focus().toggleBulletList().run() })} />
      <ToolButton label="编号列表" glyph={ListOrdered} active={editor.isActive("orderedList")} disabled={disabled} onClick={() => command(e => { e.chain().focus().toggleOrderedList().run() })} />
      <ToolButton label="待办列表" glyph={ListTodo} active={editor.isActive("taskList")} disabled={disabled} onClick={() => command(e => { e.chain().focus().toggleTaskList().run() })} />
      <ToolButton label="引用" glyph={Quote} active={editor.isActive("blockquote")} disabled={disabled} onClick={() => command(e => { e.chain().focus().toggleBlockquote().run() })} />
      <ToolButton label="代码块" glyph={SquareCode} active={editor.isActive("codeBlock")} disabled={disabled} onClick={() => command(e => { e.chain().focus().toggleCodeBlock().run() })} />
      <ToolButton label="插入表格" glyph={Table2} active={editor.isActive("table")} disabled={disabled || !editor.can().insertTable({ rows: 3, cols: 3, withHeaderRow: true })} onClick={() => command(e => { e.chain().focus().insertTable({ rows: 3, cols: 3, withHeaderRow: true }).run() })} />
      {editor.isActive("table") ? <><ToolButton label="添加表格行" glyph={Rows3} disabled={disabled || !editor.can().addRowAfter()} onClick={() => command(e => { e.chain().focus().addRowAfter().run() })} /><ToolButton label="添加表格列" glyph={Columns3} disabled={disabled || !editor.can().addColumnAfter()} onClick={() => command(e => { e.chain().focus().addColumnAfter().run() })} /><ToolButton label="删除表格" glyph={Trash2} disabled={disabled} onClick={() => command(e => { e.chain().focus().deleteTable().run() })} /></> : null}
      <span aria-hidden="true" className="knowledge-format-divider" />
      <ToolButton label="撤销" glyph={Undo2} disabled={disabled || !editor.can().undo()} onClick={() => command(e => { e.chain().focus().undo().run() })} />
      <ToolButton label="重做" glyph={Redo2} disabled={disabled || !editor.can().redo()} onClick={() => command(e => { e.chain().focus().redo().run() })} />
    </div>
    {uploads.error ? <p role="alert" className="knowledge-image-feedback">{uploads.error}</p> : uploads.pending ? <p role="status" className="knowledge-image-feedback">正在保存图片…</p> : null}
    <EditorContent editor={editor} className="knowledge-rich-editor min-h-[340px]" />
  </>
}

function SourceEditor({ content, disabled, onChange, onImagePendingChange }: Props) {
  const uploads = useImageUploads(onImagePendingChange)
  const paste = (event: ClipboardEvent<HTMLTextAreaElement>): void => {
    const files = clipboardImages(event.clipboardData)
    if (files.length === 0) return
    const error = imageError(files)
    if (error !== undefined) { uploads.report(new Error(error)); if (!event.clipboardData.types.includes("text/plain")) event.preventDefault(); return }
    event.preventDefault()
    const { selectionStart, selectionEnd } = event.currentTarget
    const text = event.clipboardData.getData("text/plain")
    uploads.begin()
    void Promise.allSettled(files.map(saveImage)).then(results => {
      const paths = results.flatMap(result => result.status === "fulfilled" ? [result.value] : [])
      const failed = results.find(result => result.status === "rejected")
      if (failed?.status === "rejected") uploads.report(failed.reason)
      if (text || paths.length) onChange(content.slice(0, selectionStart) + [text, ...paths.map(path => `![粘贴的图片](${path})`)].filter(Boolean).join("\n") + content.slice(selectionEnd))
    }).finally(uploads.finish)
  }
  return <><p role="status" className="knowledge-notice"><Icon name="file" className="mt-0.5 size-4" /><span>此文档包含编辑器暂不支持的 Markdown 内容，已保留原文编辑，避免转换时丢失内容。</span></p>{uploads.error ? <p role="alert" className="knowledge-image-feedback">{uploads.error}</p> : uploads.pending ? <p role="status" className="knowledge-image-feedback">正在保存图片…</p> : null}<label htmlFor="knowledge-content" className="sr-only">Markdown 正文</label><textarea id="knowledge-content" value={content} disabled={disabled || uploads.pending} onPaste={paste} onChange={event => onChange(event.target.value)} className="knowledge-source-editor" /></>
}

export function KnowledgeEditor(props: Props) {
  const { content, disabled } = props
  const [initiallyCompatible] = useState(() => canEditVisually(content))
  return <div className="knowledge-editor" aria-busy={disabled}>
    {initiallyCompatible ? <VisualEditor {...props} /> : <SourceEditor {...props} />}
  </div>
}
