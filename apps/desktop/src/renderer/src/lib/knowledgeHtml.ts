import { Editor } from "@tiptap/react"
import { knowledgeEditorExtensions } from "./knowledgeEditor.ts"

/** Parse in an inert template, then discard active content before Tiptap sees it. */
export function htmlToKnowledgeMarkdown(html: string): string {
  const template = document.createElement("template")
  template.innerHTML = html
  for (const element of template.content.querySelectorAll("title,script,style,link,meta,base,iframe,object,embed,svg,math,form,input,button,textarea,select,video,audio,canvas,noscript")) element.remove()
  for (const element of template.content.querySelectorAll("*")) {
    for (const attribute of [...element.attributes]) {
      if (!["href", "src", "alt", "title", "colspan", "rowspan"].includes(attribute.name.toLowerCase())) element.removeAttribute(attribute.name)
    }
    for (const name of ["href", "src"]) {
      const value = element.getAttribute(name)
      if (value !== null && /^(?:javascript|data|vbscript):/i.test([...value].filter(char => char.charCodeAt(0) > 32).join(""))) element.removeAttribute(name)
    }
  }
  const editor = new Editor({ element: null, extensions: knowledgeEditorExtensions, content: template.innerHTML, contentType: "html" })
  try { return editor.getMarkdown() }
  finally { editor.destroy() }
}
