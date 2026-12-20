import type { EditorDocument, RichTextEditor, createRichTextEditor } from "@workpi/capability-editor/v1"
import type { sections } from "./draft.ts"

export function mountSection(
  section: (typeof sections)[number],
  createEditor: typeof createRichTextEditor,
  draft: EditorDocument | undefined,
  onChange: () => void,
  onSelectionChange: () => void,
  onFocus: (editor: RichTextEditor) => void,
) {
  const element = document.createElement("section")
  element.className = "report-section"
  element.setAttribute("aria-labelledby", `title-${section.id}`)
  element.dataset["section"] = section.id
  const title = document.createElement("h2")
  title.id = `title-${section.id}`
  title.textContent = section.title
  const body = document.createElement("div")
  body.className = "editor-mount"
  const empty = document.createElement("p")
  empty.className = "preview-empty"
  empty.textContent = "本模块暂无内容"
  element.append(title, body, empty)

  const editor = createEditor(body, {
    label: section.title,
    placeholder: "请输入",
    document: draft,
    onChange,
    onSelectionChange,
  })
  body.addEventListener("focusin", () => onFocus(editor))

  function measure() {
    const characters = Array.from(editor.getText().replace(/\s/gu, "")).length
    const filled = characters > 0 || (!editor.isEmpty() && editor.getMarkdown().trim().length > 0)
    element.dataset["filled"] = String(filled)
    return { characters, filled }
  }

  return { id: section.id, element, editor, measure }
}
