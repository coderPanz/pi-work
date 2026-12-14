import { useCallback, useEffect, useState, type ComponentType } from "react"
import { EditorContent, useEditor, type Editor } from "@tiptap/react"
import { Bold, Italic, Strikethrough, Code2, List, ListOrdered, ListTodo, Quote, SquareCode, Table2, Link2, Undo2, Redo2, ChevronDown, Rows3, Columns3, Trash2 } from "lucide-react"
import { canEditVisually, knowledgeEditorExtensions } from "../lib/knowledgeEditor.ts"
import { ActionMenu, ActionMenuItem } from "./ActionMenu.tsx"
import { KnowledgeTextDialog } from "./KnowledgeTextDialog.tsx"

type Props = { readonly content: string; readonly disabled: boolean; readonly onChange: (value: string) => void }

function ToolButton({ label, glyph: Glyph, active = false, disabled = false, onClick }: {
  readonly label: string; readonly glyph: ComponentType<{ className?: string; strokeWidth?: number }>
  readonly active?: boolean; readonly disabled?: boolean; readonly onClick: () => void
}) {
  return <button type="button" aria-label={label} aria-pressed={active} title={label} disabled={disabled} onMouseDown={event => event.preventDefault()} onClick={onClick} className={`flex size-8 shrink-0 items-center justify-center rounded-md transition-colors disabled:opacity-35 ${active ? "bg-selection text-primary" : "text-secondary hover:bg-hover hover:text-primary"}`}><Glyph className="size-4" strokeWidth={1.75} /></button>
}

function VisualEditor({ content, disabled, onChange }: Props) {
  const [headingMenu, setHeadingMenu] = useState<DOMRect>()
  const [linkDialog, setLinkDialog] = useState(false)
  const editor = useEditor({
    extensions: knowledgeEditorExtensions,
    content,
    contentType: "markdown",
    editable: !disabled,
    shouldRerenderOnTransaction: true,
    editorProps: { attributes: { class: "pi-knowledge-editor pi-markdown", "aria-label": "文档正文", role: "textbox", "aria-multiline": "true" } },
    onUpdate: ({ editor: instance }) => onChange(instance.getMarkdown()),
  })
  useEffect(() => { editor?.setEditable(!disabled, false) }, [editor, disabled])
  const closeHeading = useCallback(() => setHeadingMenu(undefined), [])
  if (editor === null) return null
  const command = (fn: (instance: Editor) => void): void => { if (!disabled) fn(editor) }
  const heading = editor.isActive("heading", { level: 1 }) ? "标题 1" : editor.isActive("heading", { level: 2 }) ? "标题 2" : editor.isActive("heading", { level: 3 }) ? "标题 3" : "正文"
  return <>
    {linkDialog ? <KnowledgeTextDialog title="插入链接" label="链接地址" initial={String(editor.getAttributes("link").href ?? "")} busy={disabled} onCancel={() => setLinkDialog(false)} onSave={value => { const href = /^(https?:\/\/|mailto:)/i.test(value) ? value : `https://${value}`; editor.chain().focus().extendMarkRange("link").setLink({ href }).run(); setLinkDialog(false) }} /> : null}
    <div role="toolbar" aria-label="文档格式工具栏" className="flex items-center gap-0.5 overflow-x-auto whitespace-nowrap border-b border-divider py-2 [scrollbar-width:thin]">
      <button type="button" data-knowledge-heading="" aria-label="文本样式" aria-haspopup="menu" aria-expanded={headingMenu !== undefined} disabled={disabled} onMouseDown={event => event.preventDefault()} onClick={event => setHeadingMenu(event.currentTarget.getBoundingClientRect())} className="mr-1 flex h-8 min-w-[76px] shrink-0 items-center justify-between gap-2 rounded-md px-2 text-[12px] text-secondary hover:bg-hover hover:text-primary disabled:opacity-35">{heading}<ChevronDown className="size-3.5" /></button>
      {headingMenu ? <ActionMenu anchor={headingMenu} height={144} label="文本样式" triggerSelector="[data-knowledge-heading]" onClose={closeHeading}>
        <ActionMenuItem icon="file" label="正文" hint="正文" onClick={() => { editor.chain().focus().setParagraph().run(); closeHeading() }} />
        {([1, 2, 3] as const).map(level => <ActionMenuItem key={level} icon="file" label={`标题 ${level}`} hint={`标题 ${level}`} onClick={() => { editor.chain().focus().toggleHeading({ level }).run(); closeHeading() }} />)}
      </ActionMenu> : null}
      <span aria-hidden="true" className="mx-1 h-4 w-px bg-divider" />
      <ToolButton label="粗体" glyph={Bold} active={editor.isActive("bold")} disabled={disabled} onClick={() => command(e => { e.chain().focus().toggleBold().run() })} />
      <ToolButton label="斜体" glyph={Italic} active={editor.isActive("italic")} disabled={disabled} onClick={() => command(e => { e.chain().focus().toggleItalic().run() })} />
      <ToolButton label="删除线" glyph={Strikethrough} active={editor.isActive("strike")} disabled={disabled} onClick={() => command(e => { e.chain().focus().toggleStrike().run() })} />
      <ToolButton label="行内代码" glyph={Code2} active={editor.isActive("code")} disabled={disabled} onClick={() => command(e => { e.chain().focus().toggleCode().run() })} />
      <ToolButton label="链接" glyph={Link2} active={editor.isActive("link")} disabled={disabled || editor.state.selection.empty && !editor.isActive("link")} onClick={() => setLinkDialog(true)} />
      <span aria-hidden="true" className="mx-1 h-4 w-px bg-divider" />
      <ToolButton label="项目列表" glyph={List} active={editor.isActive("bulletList")} disabled={disabled} onClick={() => command(e => { e.chain().focus().toggleBulletList().run() })} />
      <ToolButton label="编号列表" glyph={ListOrdered} active={editor.isActive("orderedList")} disabled={disabled} onClick={() => command(e => { e.chain().focus().toggleOrderedList().run() })} />
      <ToolButton label="待办列表" glyph={ListTodo} active={editor.isActive("taskList")} disabled={disabled} onClick={() => command(e => { e.chain().focus().toggleTaskList().run() })} />
      <ToolButton label="引用" glyph={Quote} active={editor.isActive("blockquote")} disabled={disabled} onClick={() => command(e => { e.chain().focus().toggleBlockquote().run() })} />
      <ToolButton label="代码块" glyph={SquareCode} active={editor.isActive("codeBlock")} disabled={disabled} onClick={() => command(e => { e.chain().focus().toggleCodeBlock().run() })} />
      <ToolButton label="插入表格" glyph={Table2} active={editor.isActive("table")} disabled={disabled || !editor.can().insertTable({ rows: 3, cols: 3, withHeaderRow: true })} onClick={() => command(e => { e.chain().focus().insertTable({ rows: 3, cols: 3, withHeaderRow: true }).run() })} />
      {editor.isActive("table") ? <><ToolButton label="添加表格行" glyph={Rows3} disabled={disabled || !editor.can().addRowAfter()} onClick={() => command(e => { e.chain().focus().addRowAfter().run() })} /><ToolButton label="添加表格列" glyph={Columns3} disabled={disabled || !editor.can().addColumnAfter()} onClick={() => command(e => { e.chain().focus().addColumnAfter().run() })} /><ToolButton label="删除表格" glyph={Trash2} disabled={disabled} onClick={() => command(e => { e.chain().focus().deleteTable().run() })} /></> : null}
      <span aria-hidden="true" className="mx-1 h-4 w-px bg-divider" />
      <ToolButton label="撤销" glyph={Undo2} disabled={disabled || !editor.can().undo()} onClick={() => command(e => { e.chain().focus().undo().run() })} />
      <ToolButton label="重做" glyph={Redo2} disabled={disabled || !editor.can().redo()} onClick={() => command(e => { e.chain().focus().redo().run() })} />
    </div>
    <EditorContent editor={editor} className="min-h-[340px]" />
  </>
}

export function KnowledgeEditor({ content, disabled, onChange }: Props) {
  const [initiallyCompatible] = useState(() => canEditVisually(content))
  return <div className="mt-6">
    {initiallyCompatible ? <VisualEditor content={content} disabled={disabled} onChange={onChange} /> : <><p role="status" className="rounded-md bg-subtle px-3 py-2 text-[12px] leading-5 text-secondary">此文档包含编辑器暂不支持的 Markdown 内容，已保留原文编辑，避免转换时丢失内容。</p><label htmlFor="knowledge-content" className="sr-only">Markdown 正文</label><textarea id="knowledge-content" value={content} disabled={disabled} onChange={event => onChange(event.target.value)} className="mt-3 min-h-[400px] w-full resize-y rounded-lg border border-control-border bg-surface p-4 font-mono text-[13px] leading-6 text-primary outline-none focus:border-secondary" /></>}
  </div>
}
