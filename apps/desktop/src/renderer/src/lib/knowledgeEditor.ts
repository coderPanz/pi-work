import { Editor } from "@tiptap/react"
import StarterKit from "@tiptap/starter-kit"
import { Markdown } from "@tiptap/markdown"
import { TableKit } from "@tiptap/extension-table"
import TaskList from "@tiptap/extension-task-list"
import TaskItem from "@tiptap/extension-task-item"
import Placeholder from "@tiptap/extension-placeholder"
import { unified } from "unified"
import remarkParse from "remark-parse"
import remarkGfm from "remark-gfm"

export const knowledgeEditorExtensions = [
  StarterKit.configure({ underline: false, link: { openOnClick: false } }),
  TableKit.configure({ table: { resizable: false } }),
  TaskList,
  TaskItem.configure({ nested: true }),
  Placeholder.configure({ placeholder: "开始输入，使用工具栏整理你的想法…" }),
  Markdown,
]

const markdownParser = unified().use(remarkParse).use(remarkGfm)

function markdownTree(value: string): string {
  return JSON.stringify(markdownParser.parse(value), (key, item: unknown) => key === "position" || key === "data" ? undefined : item)
}

/** 不支持的 Markdown 只能用源码编辑，避免打开后覆盖原文。 */
export function canEditVisually(content: string): boolean {
  if (!content.trim()) return true
  let editor: Editor | undefined
  try {
    editor = new Editor({ element: null, extensions: knowledgeEditorExtensions, content, contentType: "markdown" })
    return markdownTree(content) === markdownTree(editor.getMarkdown())
  } catch { return false }
  finally { editor?.destroy() }
}
