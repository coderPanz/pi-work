import { Editor, ResizableNodeView, type JSONContent, type NodeViewRendererProps } from "@tiptap/core"
import { Markdown } from "@tiptap/markdown"
import StarterKit from "@tiptap/starter-kit"
import { TableKit } from "@tiptap/extension-table"
import TaskList from "@tiptap/extension-task-list"
import TaskItem from "@tiptap/extension-task-item"
import Placeholder from "@tiptap/extension-placeholder"
import Image from "@tiptap/extension-image"
import type { EditorCommand, RichTextEditor, createRichTextEditor as CreateRichTextEditor } from "@workpi/capability-editor/v1"
import { richTextCapability } from "./registry.ts"

const allowedLink = (value: string): boolean => {
  try {
    const url = new URL(value)
    return ["https:", "http:"].includes(url.protocol) && !url.username && !url.password
  } catch { return false }
}

const ensureStyle = (loadStylesheet: boolean): void => {
  if (!loadStylesheet) return
  const url = new URL(`./${richTextCapability.stylesheet.split("/").at(-1)!}`, import.meta.url).href
  if ([...document.querySelectorAll<HTMLLinkElement>('link[rel="stylesheet"]')].some(link => link.href === url)) return
  const style = document.createElement("link")
  style.rel = "stylesheet"
  style.href = url
  document.head.append(style)
}

const aborted = (signal: AbortSignal | undefined): boolean => signal?.aborted === true

/** 1.1.0 的统一扩展集：SubApp 与主窗口共用同一 schema 和 Markdown 往返行为。 */
const createExtensions = (image: NonNullable<Parameters<typeof CreateRichTextEditor>[1]>["image"]): readonly unknown[] => {
  const ReferenceImage = Image.extend({
    parseMarkdown(token, helpers): JSONContent {
      const reference = typeof token["href"] === "string" ? token["href"] : undefined
      if (reference === undefined || reference === "") return { type: "paragraph" }
      const parsed = image?.parseMarkdown?.(reference)
      if (parsed === undefined) return { type: "paragraph" }
      return helpers.createNode("image", { src: parsed.src ?? reference, title: parsed.title ?? token["title"], alt: parsed.alt ?? token["text"], width: parsed.width ?? null })
    },
    renderMarkdown(node): string {
      const attrs = node.attrs ?? {}
      const attributes = { src: typeof attrs["src"] === "string" ? attrs["src"] : undefined, alt: attrs["alt"], title: attrs["title"], width: attrs["width"] }
      const rendered = image?.renderMarkdown?.(attributes as { src?: string; alt?: string; title?: string; width?: number })
      if (rendered === undefined) return ""
      const reference = rendered.reference
      const alt = rendered.alt ?? ""
      return rendered.title === undefined ? `![${alt}](${reference})` : `![${alt}](${reference} "${rendered.title}")`
    },
    addNodeView() {
      if (image === undefined) return null
      return ({ node, editor, getPos }: NodeViewRendererProps) => {
        const imageElement = document.createElement("img")
        imageElement.tabIndex = 0
        imageElement.setAttribute("role", "button")
        imageElement.setAttribute("aria-label", "预览图片，拖动右下角调整大小")
        imageElement.addEventListener("keydown", event => {
          if (event.key === "Enter" || event.key === " ") { event.preventDefault(); event.stopPropagation(); imageElement.click() }
        })
        let generation = 0
        let previousSrc: unknown
        const handles: HTMLElement[] = []
        const commitWidth = (width: number): void => {
          const position = getPos()
          if (position === undefined || !editor.isEditable || editor.isDestroyed) return
          const value = Math.max(80, Math.min(4096, Math.round(width)))
          editor.chain().setNodeSelection(position).updateAttributes("image", { width: value, height: null }).run()
        }
        const update = (src: unknown, alt: unknown): void => {
          imageElement.alt = typeof alt === "string" && alt ? alt : "文档图片"
          if (src === previousSrc) return
          previousSrc = src
          const current = ++generation
          imageElement.removeAttribute("src")
          if (typeof src !== "string" || src === "" || image.canLoad?.(src) === false) { imageElement.alt = "不支持的图片引用"; return }
          const controller = new AbortController()
          void Promise.resolve(image.load!(src, controller.signal)).then(result => {
            if (current !== generation || aborted(controller.signal)) return
            if (typeof result !== "string") { imageElement.alt = "图片加载失败"; return }
            imageElement.src = result
          }).catch(() => {
            if (current === generation && !aborted(controller.signal)) imageElement.alt = "图片加载失败"
          })
        }
        update(node.attrs["src"], node.attrs["alt"])
        const view = new ResizableNodeView({
          element: imageElement, editor, node, getPos,
          onResize: width => { imageElement.style.width = `${width}px`; imageElement.style.height = "auto" },
          onCommit: width => commitWidth(width),
          onUpdate: next => {
            if (next.type !== node.type) return false
            update(next.attrs["src"], next.attrs["alt"])
            imageElement.style.width = typeof next.attrs["width"] === "number" ? `${next.attrs["width"]}px` : ""
            imageElement.style.height = "auto"
            for (const handle of handles) handle.setAttribute("aria-valuenow", String(Math.round(imageElement.getBoundingClientRect().width)))
            return true
          },
          options: {
            directions: ["bottom-right"], min: { width: 80, height: 1 }, max: { width: 4096, height: 4096 }, preserveAspectRatio: true,
            className: { container: "workpi-rich-text-image-node", wrapper: "workpi-rich-text-image-wrapper", handle: "workpi-rich-text-image-resize-handle" },
            createCustomHandle: direction => {
              const handle = document.createElement("span")
              handle.className = "workpi-rich-text-image-resize-handle"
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
                commitWidth(imageElement.getBoundingClientRect().width + (event.key === "ArrowLeft" ? -16 : 16))
              })
              handles.push(handle)
              return handle
            },
          },
        })
        const destroyView = view.destroy.bind(view)
        view.destroy = () => { generation += 1; destroyView() }
        imageElement.addEventListener("click", () => { if (typeof node.attrs["src"] === "string") image.onOpen?.(node.attrs["src"]) })
        return view
      }
    },
  })
  return [
    StarterKit.configure({
      heading: { levels: [1, 2, 3] },
      link: { openOnClick: false, enableClickSelection: true, isAllowedUri: allowedLink, HTMLAttributes: { target: null } },
    }),
    TableKit.configure({ table: { resizable: false } }),
    TaskList,
    TaskItem.configure({ nested: true }),
    Placeholder,
    ReferenceImage,
    Markdown,
  ]
}

export const createRichTextEditor: typeof CreateRichTextEditor = (element, options): RichTextEditor => {
  ensureStyle(options.loadStylesheet ?? true)
  const editor = new Editor({
    element,
    content: options.document,
    contentType: options.contentType,
    // Tiptap 3.35 的严格 HTML 检查会把表格合法的 <tbody> 判为未知元素；HTML 导入先由调用方做白名单清理。
    enableContentCheck: options.contentType !== "html",
    injectCSS: false,
    extensions: createExtensions(options.image) as never,
    editorProps: { attributes: {
      class: `workpi-rich-text${options.className === undefined ? "" : ` ${options.className}`}`,
      role: "textbox",
      "aria-label": options.label,
      "aria-multiline": "true",
      "data-placeholder": options.placeholder ?? "",
    } },
    onUpdate: () => options.onChange?.(),
    onSelectionUpdate: () => options.onSelectionChange?.(),
  })

  const run = (command: EditorCommand, dryRun: boolean, value?: string): boolean => {
    if (!editor.isEditable) return false
    const chain = dryRun ? editor.can().chain() : editor.chain()
    switch (command) {
      case "bold": return chain.toggleBold().run()
      case "italic": return chain.toggleItalic().run()
      case "strike": return chain.toggleStrike().run()
      case "code": return chain.toggleCode().run()
      case "heading": return chain.toggleHeading({ level: 3 }).run()
      case "paragraph": return chain.setParagraph().run()
      case "heading1": return chain.toggleHeading({ level: 1 }).run()
      case "heading2": return chain.toggleHeading({ level: 2 }).run()
      case "heading3": return chain.toggleHeading({ level: 3 }).run()
      case "bulletList": return chain.toggleBulletList().run()
      case "orderedList": return chain.toggleOrderedList().run()
      case "taskList": return chain.toggleTaskList().run()
      case "blockquote": return chain.toggleBlockquote().run()
      case "horizontalRule": return chain.setHorizontalRule().run()
      case "codeBlock": return chain.toggleCodeBlock().run()
      case "insertTable": return chain.insertTable({ rows: 3, cols: 3, withHeaderRow: true }).run()
      case "addTableRow": return chain.addRowAfter().run()
      case "addTableColumn": return chain.addColumnAfter().run()
      case "deleteTable": return chain.deleteTable().run()
      case "undo": return chain.undo().run()
      case "redo": return chain.redo().run()
      case "link": {
        if (dryRun) return !editor.state.selection.empty || editor.isActive("link")
        if (value === "") return chain.extendMarkRange("link").unsetLink().run()
        if (value === undefined || !allowedLink(value) || (editor.state.selection.empty && !editor.isActive("link"))) return false
        return chain.extendMarkRange("link").setLink({ href: value }).run()
      }
    }
  }

  return {
    getJSON: () => editor.getJSON() as ReturnType<RichTextEditor["getJSON"]>,
    getText: () => editor.getText(),
    getMarkdown: () => editor.getMarkdown(),
    setMarkdown: markdown => {
      if (!editor.isEditable || editor.isDestroyed || typeof markdown !== "string") return false
      try {
        return editor.commands.setContent(markdown, { contentType: "markdown", emitUpdate: true, errorOnInvalidContent: true })
      } catch { return false }
    },
    getLink: () => String(editor.getAttributes("link")["href"] ?? ""),
    isEmpty: () => editor.isEmpty,
    isActive: command => editor.isActive(command),
    canRun: command => run(command, true),
    run: (command, value) => {
      if (!run(command, false, value)) return false
      // A deferred focus could pull the user back from a different editor after a toolbar action.
      if (!editor.isDestroyed && !editor.view.hasFocus()) {
        editor.view.focus()
        if (editor.view.hasFocus()) editor.commands.scrollIntoView()
      }
      return true
    },
    insertText: text => {
      if (!editor.isEditable || editor.isDestroyed || typeof text !== "string" || text === "") return false
      return editor.chain().focus().insertContent(text).run()
    },
    insertImage: attributes => {
      if (!editor.isEditable || editor.isDestroyed || typeof attributes.src !== "string" || attributes.src === "") return false
      return editor.chain().focus().setImage({ src: attributes.src, alt: attributes.alt }).run()
    },
    replaceImageSource: (previousSrc, nextSrc) => {
      if (editor.isDestroyed || previousSrc === nextSrc) return false
      let transaction = editor.state.tr
      let changed = false
      editor.state.doc.descendants((node, position) => {
        if (node.type.name !== "image" || node.attrs["src"] !== previousSrc) return
        transaction = transaction.setNodeMarkup(position, undefined, { ...node.attrs, src: nextSrc })
        changed = true
      })
      if (changed) editor.view.dispatch(transaction)
      return changed
    },
    removeImage: src => {
      if (editor.isDestroyed) return false
      let position: number | undefined
      editor.state.doc.descendants((node, offset) => {
        if (position === undefined && node.type.name === "image" && node.attrs["src"] === src) position = offset
      })
      if (position === undefined) return false
      const node = editor.state.doc.nodeAt(position)
      if (node === null) return false
      editor.view.dispatch(editor.state.tr.delete(position, position + node.nodeSize))
      return true
    },
    setEditable: editable => {
      editor.setEditable(editable, false)
      editor.view.dom.setAttribute("aria-readonly", String(!editable))
      if (!editable) editor.view.dom.removeAttribute("tabindex")
    },
    currentHeadingLevel: () => {
      for (const level of [1, 2, 3] as const) if (editor.isActive("heading", { level })) return level
      return 0
    },
    destroy: () => editor.destroy(),
  }
}
