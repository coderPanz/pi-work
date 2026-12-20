declare module "@workpi/capability-editor/v1" {
  export interface EditorDocument {
    type: string
    attrs?: Record<string, unknown>
    content?: EditorDocument[]
    marks?: { type: string; attrs?: Record<string, unknown> }[]
    text?: string
  }

  export type EditorCommand = "bold" | "italic" | "strike" | "code" | "heading" | "paragraph"
    | "heading1" | "heading2" | "heading3" | "bulletList"
    | "orderedList" | "taskList" | "blockquote" | "horizontalRule" | "codeBlock" | "link"
    | "insertTable" | "addTableRow" | "addTableColumn" | "deleteTable" | "undo" | "redo"

  /** 图片引用仅在宿主返回的 allowed 值内解析；未授权的引用保持无法加载。 */
  export interface RichTextImageOptions {
    parseMarkdown?(reference: string): { src?: string; alt?: string; title?: string; width?: number } | undefined
    renderMarkdown?(attributes: { src?: string; alt?: string; title?: string; width?: number }): { reference: string; alt?: string; title?: string; width?: number } | undefined
    load?(src: string, signal: AbortSignal): Promise<string | undefined>
    canLoad?(src: string): boolean
    onOpen?(src: string): void
  }

  export interface RichTextEditor {
    getJSON(): EditorDocument
    getText(): string
    getMarkdown(): string
    setMarkdown(markdown: string): boolean
    getLink(): string
    isEmpty(): boolean
    isActive(command: EditorCommand): boolean
    canRun(command: EditorCommand): boolean
    run(command: EditorCommand, value?: string): boolean
    insertText(text: string): boolean
    insertImage(attributes: { src: string; alt?: string }): boolean
    replaceImageSource(previousSrc: string, nextSrc: string): boolean
    removeImage(src: string): boolean
    setEditable(editable: boolean): void
    /** 当前光标所在标题级别；0 表示正文。 */
    currentHeadingLevel(): 0 | 1 | 2 | 3
    destroy(): void
  }

  export function createRichTextEditor(element: HTMLElement, options: {
    label: string
    placeholder?: string
    document?: EditorDocument | string
    contentType?: "json" | "markdown" | "html"
    className?: string
    loadStylesheet?: boolean
    onChange?: () => void
    onSelectionChange?: () => void
    image?: RichTextImageOptions
  }): RichTextEditor
}
