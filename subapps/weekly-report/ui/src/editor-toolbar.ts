import type { EditorCommand, RichTextEditor } from "@workpi/capability-editor/v1"
import { icon } from "./icons.ts"

const commands = [
  [{ id: "undo", label: "撤销" }, { id: "redo", label: "重做" }],
  [{ id: "heading", label: "标题" }],
  [{ id: "bold", label: "加粗" }, { id: "italic", label: "斜体" }, { id: "strike", label: "删除线" }, { id: "code", label: "行内代码" }],
  [{ id: "bulletList", label: "无序列表" }, { id: "orderedList", label: "有序列表" }],
  [{ id: "blockquote", label: "引用" }, { id: "horizontalRule", label: "分割线" }, { id: "link", label: "链接" }],
] as const satisfies readonly (readonly { id: EditorCommand; label: string }[])[]

const toggles = new Set<EditorCommand>(["bold", "italic", "strike", "code", "heading", "bulletList", "orderedList", "blockquote", "link"])

export function mountToolbar(element: HTMLElement, onLink: (editor: RichTextEditor) => void) {
  let activeEditor: RichTextEditor | undefined
  const buttons = new Map<EditorCommand, HTMLButtonElement>()

  function refresh(): void {
    for (const [id, button] of buttons) {
      button.disabled = !(activeEditor?.canRun(id) ?? false)
      if (toggles.has(id)) button.setAttribute("aria-pressed", String(activeEditor?.isActive(id) ?? false))
    }
  }

  for (const group of commands) {
    const groupElement = document.createElement("div")
    groupElement.className = "tool-group"
    element.append(groupElement)
    for (const { id, label } of group) {
      const button = document.createElement("button")
      button.type = "button"
      button.className = "tool"
      button.dataset["command"] = id
      button.title = label
      button.setAttribute("aria-label", label)
      button.append(icon(id))
      groupElement.append(button)
      buttons.set(id, button)
      button.addEventListener("mousedown", event => event.preventDefault())
      button.addEventListener("click", () => {
        if (activeEditor === undefined) return
        if (id === "link") onLink(activeEditor)
        else activeEditor.run(id)
        refresh()
      })
    }
  }

  return {
    setEditor(editor: RichTextEditor | undefined): void {
      activeEditor = editor
      refresh()
    },
    refresh,
  }
}
