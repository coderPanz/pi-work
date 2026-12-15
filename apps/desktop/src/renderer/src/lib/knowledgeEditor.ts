import { Editor, ResizableNodeView } from "@tiptap/react"
import StarterKit from "@tiptap/starter-kit"
import { Markdown } from "@tiptap/markdown"
import { TableKit } from "@tiptap/extension-table"
import TaskList from "@tiptap/extension-task-list"
import TaskItem from "@tiptap/extension-task-item"
import Placeholder from "@tiptap/extension-placeholder"
import Image from "@tiptap/extension-image"
import { imageDataUrl, knowledgeImagePath, knowledgeImageReference } from "@pi/shared-types"
import { invoke } from "../ipc.ts"
import { unified } from "unified"
import remarkParse from "remark-parse"
import remarkGfm from "remark-gfm"

const KnowledgeImage = Image.extend({
  parseMarkdown(token, helpers) {
    const reference = knowledgeImageReference(token.href ?? "")
    return helpers.createNode("image", {
      src: reference === undefined ? token.href : knowledgeImagePath(reference.digest, reference.mimeType),
      title: token.title,
      alt: token.text,
      width: reference?.width ?? null,
    })
  },
  renderMarkdown(node) {
    const src = typeof node.attrs?.["src"] === "string" ? node.attrs["src"] : ""
    const width = node.attrs?.["width"]
    const reference = knowledgeImageReference(src)
    const target = reference !== undefined && typeof width === "number" && Number.isInteger(width) && width >= 1 && width <= 4096 ? `${knowledgeImagePath(reference.digest, reference.mimeType)}#width=${width}` : src
    const alt = node.attrs?.["alt"] ?? ""
    const title = node.attrs?.["title"] ?? ""
    return title ? `![${alt}](${target} "${title}")` : `![${alt}](${target})`
  },
  addNodeView() {
    return ({ node, editor, getPos }) => {
      const image = document.createElement("img")
      let generation = 0
      let previousSrc: unknown
      const handles: HTMLElement[] = []
      image.tabIndex = 0
      image.setAttribute("role", "button")
      image.setAttribute("aria-label", "预览图片，拖动右下角调整大小")
      image.addEventListener("keydown", event => {
        if (event.key === "Enter" || event.key === " ") { event.preventDefault(); event.stopPropagation(); image.click() }
      })
      const update = (src: unknown, alt: unknown): void => {
        image.alt = typeof alt === "string" && alt ? alt : "文档图片"
        if (src === previousSrc) return
        previousSrc = src
        const current = ++generation
        image.removeAttribute("src")
        if (typeof src !== "string") return
        if (src.startsWith("blob:")) { image.src = src; return }
        if (knowledgeImageReference(src) === undefined) { image.alt = "不支持的图片引用"; return }
        void invoke("knowledge.readImage", { path: src }).then(result => {
          if (current === generation) image.src = imageDataUrl(result.image)
        }).catch(() => { if (current === generation) image.alt = "图片加载失败" })
      }
      update(node.attrs["src"], node.attrs["alt"])
      const commitWidth = (width: number): void => {
        const position = getPos()
        if (position === undefined || !editor.isEditable) return
        const value = Math.max(80, Math.min(4096, Math.round(width)))
        editor.view.dispatch(editor.state.tr.setNodeMarkup(position, undefined, { ...editor.state.doc.nodeAt(position)?.attrs, width: value, height: null }))
      }
      const view = new ResizableNodeView({
        element: image, editor, node, getPos,
        onResize: width => { image.style.width = `${width}px`; image.style.height = "auto" },
        onCommit: width => commitWidth(width),
        onUpdate: next => {
          if (next.type !== node.type) return false
          update(next.attrs["src"], next.attrs["alt"])
          image.style.width = typeof next.attrs["width"] === "number" ? `${next.attrs["width"]}px` : ""
          image.style.height = "auto"
          for (const handle of handles) handle.setAttribute("aria-valuenow", String(Math.round(image.getBoundingClientRect().width)))
          return true
        },
        options: {
          directions: ["bottom-right"], min: { width: 80, height: 1 }, max: { width: 4096, height: 4096 }, preserveAspectRatio: true,
          className: { container: "knowledge-image-node", wrapper: "knowledge-image-wrapper", handle: "knowledge-image-resize-handle" },
          createCustomHandle: direction => {
            const handle = document.createElement("span")
            handle.className = "knowledge-image-resize-handle"
            handle.dataset["resizeHandle"] = direction
            handle.tabIndex = 0
            handle.setAttribute("role", "slider")
            handle.setAttribute("aria-label", "调整图片宽度")
            handle.setAttribute("aria-valuemin", "80")
            handle.setAttribute("aria-valuemax", "4096")
            handle.setAttribute("aria-valuenow", String(typeof node.attrs["width"] === "number" ? node.attrs["width"] : 80))
            handle.addEventListener("keydown", event => {
              if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return
              event.preventDefault(); event.stopPropagation()
              commitWidth(image.getBoundingClientRect().width + (event.key === "ArrowLeft" ? -16 : 16))
            })
            handles.push(handle)
            return handle
          },
        },
      })
      const destroy = view.destroy.bind(view)
      view.destroy = () => { generation += 1; destroy() }
      return view
    }
  },
})

export const knowledgeEditorExtensions = [
  StarterKit.configure({ underline: false, link: { openOnClick: false } }),
  TableKit.configure({ table: { resizable: false } }),
  TaskList,
  TaskItem.configure({ nested: true }),
  KnowledgeImage,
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
