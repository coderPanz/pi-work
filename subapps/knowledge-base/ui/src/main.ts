import type {
  ChatImage,
  ImageMimeType,
  KnowledgeCard,
  KnowledgeDocument,
  KnowledgeFolder,
  KnowledgeItem,
  KnowledgeOrganizeJob,
  KnowledgeSearchItem,
  SubappKnowledgeClient,
  SubappKnowledgeOrganizerState,
} from "@pi/shared-types"
import { createRichTextEditor, type EditorCommand, type RichTextEditor } from "@workpi/capability-editor/v1"

import "./styles.css"

declare const piSubapp: {
  knowledge: SubappKnowledgeClient
  system: { onLifecycle(listener: (event: { type: "shown" | "hidden" }) => void): () => void }
  browser: { open(url: string): Promise<void> }
}

type EditingDocument = {
  id?: string
  revision?: string
  folderId?: string
  title: string
  content: string
  originalTitle: string
  originalContent: string
  version: number
}

// SubApp UI 源码快照不能引用宿主 @pi/shared-types 运行时值；与 KNOWLEDGE_LIMITS 保持同值。
const KNOWLEDGE_UI_LIMITS = {
  documentBytes: 128 * 1024,
  maxImageBytes: 5 * 1024 * 1024,
  maxPastedImagesBytes: 10 * 1024 * 1024,
  maxTitleChars: 200,
  maxFolderNameChars: 100,
  maxOrganizerDailyTokens: 100_000_000,
} as const

type PageMode = "home" | "document" | "cards" | "organizer" | "editor"
type ImageReference = { path: string; width?: number }

const element = <T extends HTMLElement = HTMLElement>(id: string): T => {
  const found = document.getElementById(id)
  if (found === null) throw new Error(`UI 节点不存在：${id}`)
  return found as T
}

const make = <K extends keyof HTMLElementTagNameMap>(tag: K, className = "", text?: string): HTMLElementTagNameMap[K] => {
  const node = document.createElement(tag)
  if (className) node.className = className
  if (text !== undefined) node.textContent = text
  return node
}

const button = (label: string, action: () => void, className = "kb-button"): HTMLButtonElement => {
  const node = make("button", className, label)
  node.type = "button"
  node.addEventListener("click", action)
  return node
}

const tree = element<HTMLElement>("knowledge-tree")
const breadcrumb = element<HTMLElement>("breadcrumb")
const pageActions = element<HTMLElement>("page-actions")
const pageContent = element<HTMLElement>("page-content")
const pageStatus = element<HTMLElement>("page-status")
const sidebarStatus = element<HTMLElement>("sidebar-status")
const searchInput = element<HTMLInputElement>("search")
const importInput = element<HTMLInputElement>("import-file")
const imageInput = element<HTMLInputElement>("image-file")

let items: readonly KnowledgeItem[] = []
let folders: readonly KnowledgeFolder[] = []
let nextOffset: number | null = null
let searchResults: readonly KnowledgeSearchItem[] = []
let searchTruncated = false
let current: KnowledgeDocument | undefined
let currentHash: string | undefined
let editing: EditingDocument | undefined
let editor: RichTextEditor | undefined
let editorCleanup: (() => void) | undefined
let pageMode: PageMode = "home"
let listGeneration = 0
let searchGeneration = 0
let renderGeneration = 0
let searchTimer: number | undefined
let saveTimer: number | undefined
let saveTask: Promise<boolean> | undefined
let pendingImageUploads = 0
let organizerState: SubappKnowledgeOrganizerState | undefined
let organizerJobs: readonly KnowledgeOrganizeJob[] = []
let cardItems: readonly KnowledgeCard[] = []
let cardsNextOffset: number | null = null
const expandedSections = new Set(["documents", "folders", "wiki", "sources"])
const expandedFolders = new Set<string>()
const supportedImageTypes = new Set<ImageMimeType>(["image/png", "image/jpeg", "image/gif", "image/webp"])

function setStatus(message: string, state = ""): void {
  pageStatus.textContent = message
  pageStatus.dataset["state"] = state
}

function setSidebarStatus(message: string): void {
  sidebarStatus.textContent = message
}

function isDirty(value = editing): boolean {
  return value !== undefined && (value.title !== value.originalTitle || value.content !== value.originalContent)
}

function clearRichEditor(): void {
  editorCleanup?.()
  editorCleanup = undefined
  editor?.destroy()
  editor = undefined
}

function imageReference(value: string): ImageReference | undefined {
  const match = /^\.\.\/assets\/([a-f0-9]{64})\.(png|jpg|gif|webp)(?:#width=([1-9][0-9]{0,3}))?$/.exec(value)
  if (match === null) return undefined
  const width = match[3] === undefined ? undefined : Number(match[3])
  if (width !== undefined && width > 4096) return undefined
  return {
    path: `../assets/${match[1]}.${match[2]}`,
    ...(width === undefined ? {} : { width }),
  }
}

function imageDataUrl(image: ChatImage): string {
  return `data:${image.mimeType};base64,${image.data}`
}

const richTextImages = {
  parseMarkdown(reference: string) {
    const parsed = imageReference(reference)
    return parsed === undefined ? undefined : { src: parsed.path, width: parsed.width }
  },
  renderMarkdown(attributes: { src?: string; alt?: string; title?: string; width?: number }) {
    const src = attributes.src ?? ""
    const parsed = imageReference(src)
    const width = attributes.width
    const reference = parsed !== undefined && typeof width === "number" && Number.isInteger(width) && width >= 1 && width <= 4096
      ? `${parsed.path}#width=${width}`
      : src
    return { reference, alt: attributes.alt, title: attributes.title }
  },
  canLoad(src: string): boolean {
    return src.startsWith("blob:") || imageReference(src) !== undefined
  },
  async load(src: string, signal: AbortSignal): Promise<string | undefined> {
    if (src.startsWith("blob:")) return src
    const parsed = imageReference(src)
    if (parsed === undefined || signal.aborted) return undefined
    const result = await piSubapp.knowledge.readImage(parsed.path)
    return signal.aborted ? undefined : imageDataUrl(result.image)
  },
  onOpen(src: string): void {
    void showImage(src)
  },
}

function safeReadError(error: unknown, fallback: string): string {
  return error instanceof Error && error.message.trim() !== "" ? error.message : fallback
}

function itemName(item: KnowledgeItem): string {
  return item.title || "未命名资料"
}

function renderItem(item: KnowledgeItem, nested = false): HTMLButtonElement {
  const row = make("button", `kb-tree-item${nested ? " is-nested" : ""}`)
  row.type = "button"
  row.title = itemName(item)
  row.setAttribute("aria-current", current?.kind === item.kind && current.id === item.id ? "page" : "false")
  const icon = make("span", "kb-item-icon", item.kind === "wiki" ? "✦" : item.kind === "source" ? "▧" : "▤")
  icon.setAttribute("aria-hidden", "true")
  const name = make("span", "kb-item-name", itemName(item))
  row.append(icon, name)
  if (item.stale) {
    const stale = make("span", "kb-stale-dot", "!")
    stale.title = "来源已过期"
    row.append(stale)
  }
  row.addEventListener("click", () => { void openItem(item) })
  return row
}

function knowledgeKindLabel(kind: KnowledgeItem["kind"]): string {
  if (kind === "wiki") return "文档 Wiki"
  if (kind === "source") return "原始资料"
  return "文档"
}

function renderHomeItem(item: KnowledgeItem): HTMLButtonElement {
  const row = make("button", "kb-home-item")
  row.type = "button"
  row.setAttribute("aria-label", `打开${knowledgeKindLabel(item.kind)}：${itemName(item)}`)
  const icon = make("span", `kb-home-item-icon is-${item.kind}`, item.kind === "wiki" ? "✦" : item.kind === "source" ? "▧" : "▤")
  icon.setAttribute("aria-hidden", "true")
  const copy = make("span", "kb-home-item-copy")
  copy.append(
    make("strong", "kb-home-item-title", itemName(item)),
    make("span", "kb-home-item-meta", item.stale ? `${knowledgeKindLabel(item.kind)} · 来源已过期` : knowledgeKindLabel(item.kind)),
  )
  const arrow = make("span", "kb-home-item-arrow", "↗")
  arrow.setAttribute("aria-hidden", "true")
  row.append(icon, copy, arrow)
  row.addEventListener("click", () => { void openItem(item) })
  return row
}

function renderSection(title: string, key: string, parent: HTMLElement, rows: readonly HTMLElement[], emptyText?: string, onAdd?: () => void): void {
  const section = make("section", "kb-tree-section")
  const header = make("div", "kb-tree-section-header")
  const toggle = button(`${expandedSections.has(key) ? "⌄" : "›"} ${title}`, () => {
    if (expandedSections.has(key)) expandedSections.delete(key)
    else expandedSections.add(key)
    renderTree()
  }, "kb-tree-toggle")
  toggle.setAttribute("aria-expanded", String(expandedSections.has(key)))
  header.append(toggle)
  if (onAdd !== undefined) {
    const add = button("＋", onAdd, "kb-tree-add")
    add.setAttribute("aria-label", `新建${title}`)
    header.append(add)
  }
  section.append(header)
  if (expandedSections.has(key)) {
    if (rows.length > 0) section.append(...rows)
    else if (emptyText !== undefined) section.append(make("p", "kb-tree-empty", emptyText))
  }
  parent.append(section)
}

function renderTree(): void {
  tree.replaceChildren()
  tree.setAttribute("aria-busy", "false")
  const query = searchInput.value.trim()
  if (query !== "") {
    const section = make("section", "kb-tree-section")
    section.append(make("p", "kb-tree-caption", `搜索结果${searchResults.length ? ` · ${searchResults.length}` : ""}`))
    if (searchResults.length === 0) section.append(make("p", "kb-tree-empty", "没有找到相关内容。"))
    else section.append(...searchResults.map(item => renderItem(item)))
    if (searchTruncated) section.append(make("p", "kb-tree-empty", "结果较多，请继续缩小搜索范围。"))
    tree.append(section)
    return
  }

  const folderIds = new Set(folders.map(folder => folder.id))
  const rootDocuments = items.filter(item => item.kind === "document" && (item.folderId === undefined || !folderIds.has(item.folderId)))
  const documentRows: HTMLElement[] = []
  if (rootDocuments.length > 0) documentRows.push(...rootDocuments.map(item => renderItem(item)))
  for (const folder of folders) {
    const contents = items.filter(item => item.kind === "document" && item.folderId === folder.id)
    const row = make("div", "kb-folder-row")
    const toggle = button(`${expandedFolders.has(folder.id) ? "⌄" : "›"}  ${folder.name}  ·  ${contents.length}`, () => {
      if (expandedFolders.has(folder.id)) expandedFolders.delete(folder.id)
      else expandedFolders.add(folder.id)
      renderTree()
    }, "kb-folder-toggle")
    toggle.setAttribute("aria-expanded", String(expandedFolders.has(folder.id)))
    row.append(toggle)
    const add = button("＋", () => { void newDocument(folder.id) }, "kb-tree-add")
    add.setAttribute("aria-label", `在${folder.name}中新建文档`)
    row.append(add)
    documentRows.push(row)
    if (expandedFolders.has(folder.id)) documentRows.push(...contents.map(item => renderItem(item, true)))
  }
  renderSection("文档", "documents", tree, documentRows, "还没有文档。", () => { void newDocument() })
  renderSection("文档 Wiki", "wiki", tree, items.filter(item => item.kind === "wiki").map(item => renderItem(item)), "整理文档后，知识页面会出现在这里。")
  renderSection("原始资料", "sources", tree, items.filter(item => item.kind === "source").map(item => renderItem(item)), "导入文件或让 Agent 读取资料后会出现在这里。")
  if (nextOffset !== null) {
    const more = button("加载更多", () => { void loadMore() }, "kb-load-more")
    tree.append(more)
  }
}

async function refreshList(): Promise<void> {
  const generation = ++listGeneration
  tree.setAttribute("aria-busy", "true")
  try {
    const [page, folderResult] = await Promise.all([piSubapp.knowledge.list(0), piSubapp.knowledge.folders()])
    if (generation !== listGeneration) return
    items = page.items
    folders = folderResult.folders
    nextOffset = page.nextOffset
    renderTree()
    if (pageMode === "home") renderHome()
    setSidebarStatus(`${items.length}${nextOffset === null ? "" : "+"} 条本机资料`)
    if (searchInput.value.trim() !== "") await runSearch(searchInput.value)
  } catch (error) {
    if (generation !== listGeneration) return
    tree.setAttribute("aria-busy", "false")
    setSidebarStatus("无法读取知识库")
    setStatus(safeReadError(error, "读取知识库失败。"), "error")
  }
}

async function loadMore(): Promise<void> {
  const offset = nextOffset
  if (offset === null) return
  tree.setAttribute("aria-busy", "true")
  try {
    const page = await piSubapp.knowledge.list(offset)
    const byKey = new Map(items.map(item => [`${item.kind}:${item.id}`, item]))
    for (const item of page.items) byKey.set(`${item.kind}:${item.id}`, item)
    items = [...byKey.values()]
    nextOffset = page.nextOffset
    renderTree()
    setSidebarStatus(`${items.length}${nextOffset === null ? "" : "+"} 条本机资料`)
  } catch (error) {
    tree.setAttribute("aria-busy", "false")
    setStatus(safeReadError(error, "加载更多资料失败。"), "error")
  }
}

async function runSearch(value: string): Promise<void> {
  const query = value.trim()
  const generation = ++searchGeneration
  if (query === "") {
    searchResults = []
    searchTruncated = false
    renderTree()
    return
  }
  tree.setAttribute("aria-busy", "true")
  try {
    const result = await piSubapp.knowledge.search(query)
    if (generation !== searchGeneration) return
    searchResults = result.results
    searchTruncated = result.truncated
    renderTree()
  } catch (error) {
    if (generation !== searchGeneration) return
    tree.setAttribute("aria-busy", "false")
    setStatus(safeReadError(error, "搜索知识库失败。"), "error")
  }
}

async function openItem(item: KnowledgeItem, hash?: string): Promise<void> {
  if (!(await saveAndCloseEditor())) return
  const generation = ++renderGeneration
  pageMode = "document"
  currentHash = hash
  setStatus("正在读取…")
  try {
    const documentValue = await piSubapp.knowledge.read({ kind: item.kind, id: item.id, ...(hash === undefined ? {} : { hash }) })
    if (generation !== renderGeneration) return
    current = documentValue
    await renderDocument(documentValue, generation)
    void refreshList()
  } catch (error) {
    if (generation !== renderGeneration) return
    setStatus(safeReadError(error, "无法读取这份资料。"), "error")
  }
}

function pageHeading(title: string, label = "知识库"): HTMLElement {
  const heading = make("div", "kb-document-heading")
  heading.append(make("p", "kb-eyebrow", label), make("h1", "kb-document-title", title))
  return heading
}

function renderRelated(documentValue: KnowledgeDocument): HTMLElement | undefined {
  const related = documentValue.related ?? []
  const citations = documentValue.citations ?? []
  if (related.length === 0 && citations.length === 0) return undefined
  const section = make("section", "kb-related")
  section.append(make("h2", "kb-section-title", citations.length > 0 ? "引用与关联" : "关联内容"))
  for (const citation of citations) {
    const source: KnowledgeItem = { kind: "source", id: citation.sourceId, title: citation.title, stale: false }
    const row = button(`${citation.title} · ${citation.path}${citation.startLine === undefined ? "" : ` · 第 ${citation.startLine} 行`}`, () => { void openItem(source, citation.hash) }, "kb-related-item")
    section.append(row)
  }
  for (const link of related) {
    const target: KnowledgeItem = { kind: link.kind, id: link.id, title: link.title, stale: link.stale }
    section.append(button(`${link.direction === "incoming" ? "← " : "→ "}${link.title}${link.stale ? " · 来源已过期" : ""}`, () => { void openItem(target) }, "kb-related-item"))
  }
  if (documentValue.relatedTruncated) section.append(make("p", "kb-muted", "关联较多，列表已截断。"))
  return section
}

async function renderDocument(documentValue: KnowledgeDocument, generation: number): Promise<void> {
  clearRichEditor()
  breadcrumb.textContent = documentValue.title
  pageActions.replaceChildren()
  pageContent.replaceChildren()
  setStatus(documentValue.stale ? "来源已过期" : "只读资料")

  if (documentValue.kind === "document") {
    pageActions.append(
      button("整理为知识", () => { void enqueueOrganization(documentValue.id) }, "kb-button kb-button-secondary"),
      button("编辑", () => beginEdit(documentValue), "kb-button kb-button-primary"),
      button("更多操作", () => { void showDocumentActions(documentValue) }, "kb-button"),
    )
  }

  const page = make("article", "kb-page")
  page.append(pageHeading(documentValue.title, documentValue.kind === "wiki" ? "文档 Wiki" : documentValue.kind === "source" ? "原始资料" : "文档"))
  const metadata = make("div", "kb-metadata")
  metadata.textContent = `${documentValue.updatedAt ? `更新于 ${new Date(documentValue.updatedAt).toLocaleString()}` : "本机资料"}${documentValue.stale ? " · 来源已过期或已移除" : ""}`
  page.append(metadata)
  if (documentValue.sourcePath !== undefined) page.append(make("p", "kb-source-path", documentValue.sourcePath))
  if (documentValue.hash !== undefined) page.append(make("p", "kb-source-path", `版本 ${documentValue.hash.slice(0, 12)}`))

  if (documentValue.kind === "source") {
    const source = make("pre", "kb-source-content", documentValue.content)
    page.append(source)
  } else {
    const mount = make("div", "kb-rich-content")
    page.append(mount)
    try {
      const instance = createRichTextEditor(mount, {
        label: documentValue.kind === "wiki" ? "知识页面" : "文档正文",
        document: documentValue.content,
        contentType: "markdown",
        image: richTextImages,
        className: "kb-rich-editor",
      })
      if (generation !== renderGeneration) { instance.destroy(); return }
      editor = instance
      editor.setEditable(false)
      mount.addEventListener("click", event => {
        const target = event.target
        if (!(target instanceof Element)) return
        const anchor = target.closest("a")
        const href = anchor?.getAttribute("href")
        const wiki = href === undefined || href === null ? null : /^wiki\/([a-f0-9]{32})$/.exec(href)
        if (wiki !== null) {
          event.preventDefault()
          void openItem({ kind: "wiki", id: wiki[1]!, title: "知识页面", stale: false })
          return
        }
        if (href !== null && /^https?:\/\//i.test(href)) {
          event.preventDefault()
          void piSubapp.browser.open(href).catch(error => setStatus(safeReadError(error, "无法打开链接。"), "error"))
        }
      })
    } catch {
      mount.replaceChildren(make("pre", "kb-source-content", documentValue.content))
      setStatus("富文本预览不可用，已显示 Markdown 源文。", "error")
    }
  }

  const related = renderRelated(documentValue)
  if (related !== undefined) page.append(related)
  pageContent.append(page)
}

function renderHome(): void {
  clearRichEditor()
  pageMode = "home"
  current = undefined
  currentHash = undefined
  breadcrumb.textContent = "知识工作区"
  pageActions.replaceChildren()
  pageContent.replaceChildren()
  setStatus("本机资料")
  const home = make("div", "kb-home")
  const hero = make("section", "kb-home-hero")
  const copy = make("div", "kb-home-copy")
  copy.append(make("p", "kb-home-kicker", "你的本地知识空间"))
  const title = make("h1", "kb-home-title")
  title.append(make("span", "", "把值得记住的，"), make("span", "kb-home-title-accent", "留在自己的知识空间。"))
  copy.append(title, make("p", "kb-home-description", "笔记、资料与整理出的知识都收在这里。存放于本机，也能在授权范围内与 Agent 一起检索。"))
  const actions = make("div", "kb-home-actions")
  actions.append(
    button("＋ 写一则笔记", () => { void newDocument() }, "kb-button kb-button-primary"),
    button("↑ 导入已有资料", () => importInput.click(), "kb-button kb-button-secondary"),
  )
  const reassurance = make("div", "kb-home-reassurance")
  reassurance.append(make("span", "kb-home-reassurance-dot"), make("span", "", "资料保存在本机"), make("span", "kb-home-reassurance-separator"), make("span", "", "卸载应用也不会删除资料"))
  copy.append(actions, reassurance)

  const art = make("div", "kb-home-art")
  art.setAttribute("aria-hidden", "true")
  art.append(make("span", "kb-home-art-orbit"))
  const backPaper = make("div", "kb-home-paper kb-home-paper-back")
  const paper = make("div", "kb-home-paper")
  const paperTop = make("div", "kb-home-paper-top")
  paperTop.append(make("span", "", "知识摘录"), make("span", "kb-home-paper-index", "01"))
  const paperTitle = make("strong", "kb-home-paper-title", items[0] === undefined ? "一则值得保存的想法" : itemName(items[0]))
  const paperLines = make("div", "kb-home-paper-lines")
  paperLines.append(make("span"), make("span"), make("span"))
  const paperFoot = make("div", "kb-home-paper-foot")
  paperFoot.append(make("span", "kb-home-paper-dot"), make("span", "", "已收进知识库"))
  paper.append(paperTop, paperTitle, paperLines, paperFoot)
  const artTag = make("div", "kb-home-art-tag")
  artTag.append(make("span", "", "✦"), make("span", "", "记录 · 连接 · 回想"))
  art.append(backPaper, paper, artTag)
  hero.append(copy, art)
  home.append(hero)

  const counts = [
    { kind: "document" as const, label: "文档", detail: "想法与笔记", icon: "▤" },
    { kind: "wiki" as const, label: "知识 Wiki", detail: "整理后的知识", icon: "✦" },
    { kind: "source" as const, label: "原始资料", detail: "导入与引用来源", icon: "▧" },
  ]
  const overview = make("section", "kb-home-overview")
  const overviewHeader = make("div", "kb-home-section-heading")
  overviewHeader.append(make("h2", "", "知识概览"), make("p", "", "不同来源的内容，在同一处沉淀与查找。"))
  overview.append(overviewHeader)
  const statGrid = make("div", "kb-home-stats")
  for (const entry of counts) {
    const loadedCount = items.filter(item => item.kind === entry.kind).length
    const count = `${loadedCount}${nextOffset === null ? "" : "+"}`
    const stat = make("article", "kb-home-stat")
    const icon = make("span", `kb-home-stat-icon is-${entry.kind}`, entry.icon)
    const detail = make("span", "kb-home-stat-copy")
    detail.append(make("span", "kb-home-stat-label", entry.label), make("span", "kb-home-stat-detail", entry.detail))
    stat.append(icon, detail, make("strong", "kb-home-stat-count", count))
    statGrid.append(stat)
  }
  overview.append(statGrid)
  home.append(overview)

  const library = make("section", "kb-home-library")
  const libraryHeader = make("div", "kb-home-section-heading kb-home-library-heading")
  const libraryTitle = make("div")
  libraryTitle.append(make("h2", "", "资料架"), make("p", "", "选择一份内容继续阅读或整理。"))
  const itemCount = `${items.length}${nextOffset === null ? "" : "+"} 项资料`
  libraryHeader.append(libraryTitle, make("span", "kb-home-library-count", itemCount))
  library.append(libraryHeader)
  if (items.length === 0) {
    const empty = make("div", "kb-home-empty")
    empty.append(make("span", "kb-home-empty-mark", "知"), make("strong", "", "你的资料架还空着"), make("span", "", "从一条笔记或一份现有文件开始，慢慢搭起自己的知识脉络。"))
    library.append(empty)
  } else {
    const list = make("div", "kb-home-items")
    list.append(...items.slice(0, 6).map(renderHomeItem))
    library.append(list)
    if (nextOffset !== null) library.append(make("p", "kb-home-more", "更多资料可在左侧目录中加载。"))
  }
  home.append(library)
  pageContent.append(home)
}

function beginEdit(documentValue?: KnowledgeDocument, folderId?: string): void {
  clearRichEditor()
  pageMode = "editor"
  editing = documentValue?.kind === "document" ? {
    id: documentValue.id,
    revision: documentValue.revision,
    folderId: documentValue.folderId,
    title: documentValue.title,
    content: documentValue.content,
    originalTitle: documentValue.title,
    originalContent: documentValue.content,
    version: 0,
  } : {
    ...(folderId === undefined ? {} : { folderId }),
    title: "",
    content: "",
    originalTitle: "",
    originalContent: "",
    version: 0,
  }
  current = documentValue
  breadcrumb.textContent = editing.title || "新建文档"
  pageActions.replaceChildren()
  const saveButton = button("保存", () => { void saveEditor() }, "kb-button kb-button-primary")
  saveButton.id = "save-document"
  pageActions.append(
    button("返回阅读", () => { void closeEditor() }, "kb-button"),
    saveButton,
  )
  renderEditor()
}

function renderEditor(): void {
  if (editing === undefined) return
  pageContent.replaceChildren()
  const page = make("section", "kb-edit-page")
  const label = make("label", "kb-title-label", "文档标题")
  const title = make("input", "kb-title-input")
  title.type = "text"
  title.maxLength = KNOWLEDGE_UI_LIMITS.maxTitleChars
  title.placeholder = "未命名文档"
  title.value = editing.title
  title.addEventListener("input", () => {
    if (editing === undefined) return
    editing.title = title.value
    breadcrumb.textContent = title.value || "新建文档"
    markChanged()
  })
  label.append(title)
  page.append(label)

  const toolbar = make("div", "kb-toolbar")
  toolbar.setAttribute("role", "toolbar")
  toolbar.setAttribute("aria-label", "文档格式工具栏")
  const commands: readonly { label: string; command: EditorCommand }[] = [
    { label: "粗体", command: "bold" }, { label: "斜体", command: "italic" },
    { label: "删除线", command: "strike" }, { label: "行内代码", command: "code" },
    { label: "标题 1", command: "heading1" }, { label: "标题 2", command: "heading2" },
    { label: "项目列表", command: "bulletList" }, { label: "编号列表", command: "orderedList" },
    { label: "待办列表", command: "taskList" }, { label: "引用", command: "blockquote" },
    { label: "代码块", command: "codeBlock" }, { label: "插入表格", command: "insertTable" },
    { label: "撤销", command: "undo" }, { label: "重做", command: "redo" },
  ]
  for (const item of commands) {
    const control = button(item.label, () => { editor?.run(item.command); refreshToolbar(toolbar) }, "kb-tool-button")
    control.setAttribute("aria-label", item.label)
    control.dataset["command"] = item.command
    toolbar.append(control)
  }
  const imageButton = button("图片", () => imageInput.click(), "kb-tool-button")
  imageButton.setAttribute("aria-label", "插入图片")
  toolbar.append(imageButton)
  page.append(toolbar)

  const mount = make("div", "kb-editor-mount")
  page.append(mount, make("p", "kb-edit-hint", "编辑内容会自动保存到本机。图片以本机附件形式保存；单张不超过 5 MiB。"))
  pageContent.append(page)
  const state = editing
  const instance = createRichTextEditor(mount, {
    label: "文档正文",
    placeholder: "开始输入，使用工具栏整理你的想法…",
    document: state.content,
    contentType: "markdown",
    className: "kb-rich-editor",
    image: richTextImages,
    onChange: () => {
      if (editing !== state) return
      state.content = instance.getMarkdown()
      markChanged()
    },
    onSelectionChange: () => refreshToolbar(toolbar),
  })
  editor = instance
  const handlePaste = (event: ClipboardEvent): void => {
    if (editing !== state || event.clipboardData === null) return
    const files = Array.from(event.clipboardData.items).filter(item => item.kind === "file" && item.type.startsWith("image/"))
      .flatMap(item => { const file = item.getAsFile(); return file === null ? [] : [file] })
    if (files.length === 0) return
    const error = validateImageFiles(files)
    if (error !== undefined) {
      setStatus(error, "error")
      if (!event.clipboardData.types.includes("text/plain")) { event.preventDefault(); event.stopPropagation() }
      return
    }
    event.preventDefault()
    event.stopPropagation()
    const text = event.clipboardData.getData("text/plain")
    if (text) instance.insertText(text)
    for (const file of files) void insertImageFile(file, instance)
  }
  mount.addEventListener("paste", handlePaste, true)
  editorCleanup = () => mount.removeEventListener("paste", handlePaste, true)
  refreshToolbar(toolbar)
  title.focus()
}

function refreshToolbar(toolbar: HTMLElement): void {
  for (const control of toolbar.querySelectorAll<HTMLButtonElement>("button[data-command]")) {
    const command = control.dataset["command"] as EditorCommand | undefined
    if (command === undefined || editor === undefined) continue
    control.setAttribute("aria-pressed", String(editor.isActive(command)))
    control.disabled = !editor.canRun(command)
  }
}

function markChanged(): void {
  if (editing === undefined) return
  editing.version += 1
  setStatus(pendingImageUploads > 0 ? "正在保存图片…" : "等待自动保存", "pending")
  if (saveTimer !== undefined) window.clearTimeout(saveTimer)
  if (pendingImageUploads === 0) saveTimer = window.setTimeout(() => { void saveEditor() }, 700)
}

async function saveEditor(): Promise<boolean> {
  const state = editing
  if (state === undefined) return true
  if (pendingImageUploads > 0) { setStatus("正在保存图片…", "pending"); return false }
  if (!isDirty(state)) { setStatus("已保存", "success"); return true }
  if (saveTask !== undefined) {
    const previous = await saveTask
    if (!previous) return false
    return editing === state && isDirty(state) ? await saveEditor() : previous
  }
  const version = state.version
  const title = state.title.trim() || "未命名文档"
  const content = state.content
  if (new TextEncoder().encode(content).byteLength > KNOWLEDGE_UI_LIMITS.documentBytes) {
    setStatus("文档正文超过 128 KiB，无法保存。", "error")
    return false
  }
  setStatus("正在保存到本机知识库…", "pending")
  const task = (async (): Promise<boolean> => {
    try {
      const saved = await piSubapp.knowledge.saveDocument({
        ...(state.id === undefined ? {} : { id: state.id }),
        ...(state.revision === undefined ? {} : { revision: state.revision }),
        ...(state.folderId === undefined ? {} : { folderId: state.folderId }),
        title,
        content,
      })
      if (editing !== state) return true
      state.id = saved.id
      state.revision = saved.revision
      state.originalTitle = title
      state.originalContent = content
      current = saved
      if (state.version === version) setStatus("已保存到本机", "success")
      await refreshList()
      if (state.version !== version) setStatus("新修改等待保存", "pending")
      void refreshOrganizerIfOpen()
      return true
    } catch (error) {
      setStatus(safeReadError(error, "保存失败，请重试。"), "error")
      return false
    }
  })()
  saveTask = task
  try { return await task }
  finally {
    if (saveTask === task) saveTask = undefined
    if (editing === state && isDirty(state) && pendingImageUploads === 0) {
      if (saveTimer !== undefined) window.clearTimeout(saveTimer)
      saveTimer = window.setTimeout(() => { void saveEditor() }, 250)
    }
  }
}

async function saveAndCloseEditor(): Promise<boolean> {
  if (editing === undefined) return true
  if (!(await saveEditor())) return false
  editing = undefined
  if (saveTimer !== undefined) window.clearTimeout(saveTimer)
  saveTimer = undefined
  clearRichEditor()
  return true
}

async function closeEditor(): Promise<void> {
  if (!(await saveAndCloseEditor())) return
  if (current !== undefined) {
    const generation = ++renderGeneration
    pageMode = "document"
    await renderDocument(current, generation)
  } else renderHome()
}

async function newDocument(folderId?: string): Promise<void> {
  if (!(await saveAndCloseEditor())) return
  current = undefined
  currentHash = undefined
  beginEdit(undefined, folderId)
}

function validateImageFiles(files: readonly File[]): string | undefined {
  if (files.length > 4) return "一次最多粘贴 4 张图片。"
  if (files.some(file => !supportedImageTypes.has(file.type as ImageMimeType))) return "仅支持 PNG、JPEG、GIF 和 WebP 图片。"
  if (files.some(file => file.size === 0 || file.size > KNOWLEDGE_UI_LIMITS.maxImageBytes)) return "图片不能为空，单张不能超过 5 MiB。"
  if (files.reduce((total, file) => total + file.size, 0) > KNOWLEDGE_UI_LIMITS.maxPastedImagesBytes) return "一次粘贴的图片总大小不能超过 10 MiB。"
  return undefined
}

function fileBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onerror = () => reject(new Error("无法读取图片，请重试。"))
    reader.onload = () => {
      const prefix = `data:${file.type};base64,`
      if (typeof reader.result !== "string" || !reader.result.startsWith(prefix)) reject(new Error("图片格式无效。"))
      else resolve(reader.result.slice(prefix.length))
    }
    reader.readAsDataURL(file)
  })
}

async function insertImageFile(file: File, target = editor): Promise<void> {
  if (target === undefined || !supportedImageTypes.has(file.type as ImageMimeType)) return
  const error = validateImageFiles([file])
  if (error !== undefined) { setStatus(error, "error"); return }
  const mimeType = file.type as ImageMimeType
  const objectUrl = URL.createObjectURL(file)
  if (!target.insertImage({ src: objectUrl, alt: file.name || "文档图片" })) { URL.revokeObjectURL(objectUrl); return }
  pendingImageUploads += 1
  setStatus("正在保存图片…", "pending")
  try {
    const path = (await piSubapp.knowledge.saveImage({ type: "image", mimeType, data: await fileBase64(file) })).path
    if (editor === target) target.replaceImageSource(objectUrl, path)
  } catch (error) {
    target.removeImage(objectUrl)
    setStatus(safeReadError(error, "图片保存失败，请重试。"), "error")
  } finally {
    URL.revokeObjectURL(objectUrl)
    pendingImageUploads = Math.max(0, pendingImageUploads - 1)
    if (pendingImageUploads === 0 && editing !== undefined && isDirty()) {
      setStatus("等待自动保存", "pending")
      if (saveTimer !== undefined) window.clearTimeout(saveTimer)
      saveTimer = window.setTimeout(() => { void saveEditor() }, 250)
    }
  }
}

async function showImage(src: string): Promise<void> {
  let url = src
  if (!src.startsWith("blob:") && !src.startsWith("data:")) {
    const parsed = imageReference(src)
    if (parsed === undefined) return
    try { url = imageDataUrl((await piSubapp.knowledge.readImage(parsed.path)).image) }
    catch (error) { setStatus(safeReadError(error, "图片无法加载。"), "error"); return }
  }
  const dialog = make("dialog", "kb-dialog kb-image-dialog")
  const close = button("关闭", () => dialog.close(), "kb-button")
  const image = make("img", "kb-preview-image")
  image.src = url
  image.alt = "知识库图片预览"
  dialog.append(close, image)
  dialog.addEventListener("close", () => dialog.remove(), { once: true })
  document.body.append(dialog)
  dialog.showModal()
}

async function showDocumentActions(documentValue: KnowledgeDocument): Promise<void> {
  const action = await showChoiceDialog("文档操作", "选择要执行的操作。", ["重命名", "复制", "移动到文件夹", "删除"])
  if (action === "重命名") beginEdit(documentValue)
  else if (action === "复制") await copyDocument(documentValue)
  else if (action === "移动到文件夹") await moveDocument(documentValue)
  else if (action === "删除") await deleteDocument(documentValue)
}

async function copyDocument(documentValue: KnowledgeDocument): Promise<void> {
  const copy = await piSubapp.knowledge.saveDocument({
    title: `${documentValue.title} 副本`.slice(0, KNOWLEDGE_UI_LIMITS.maxTitleChars),
    content: documentValue.content,
    ...(documentValue.folderId === undefined ? {} : { folderId: documentValue.folderId }),
  })
  current = copy
  await refreshList()
  const generation = ++renderGeneration
  await renderDocument(copy, generation)
  setStatus("已复制文档", "success")
}

async function moveDocument(documentValue: KnowledgeDocument): Promise<void> {
  const folderId = await showFolderDialog(folders, documentValue.folderId)
  if (folderId === undefined) return
  try {
    const moved = await piSubapp.knowledge.saveDocument({
      id: documentValue.id,
      ...(documentValue.revision === undefined ? {} : { revision: documentValue.revision }),
      title: documentValue.title,
      content: documentValue.content,
      folderId,
    })
    current = moved
    await refreshList()
    const generation = ++renderGeneration
    await renderDocument(moved, generation)
    setStatus("已移动文档", "success")
  } catch (error) { setStatus(safeReadError(error, "移动文档失败。"), "error") }
}

async function deleteDocument(documentValue: KnowledgeDocument): Promise<void> {
  const confirmed = await showConfirmDialog("删除文档", `确定删除「${documentValue.title}」？Wiki 引用的历史快照会保留。`)
  if (!confirmed || documentValue.revision === undefined) return
  try {
    await piSubapp.knowledge.deleteDocument(documentValue.id, documentValue.revision)
    current = undefined
    currentHash = undefined
    await refreshList()
    renderHome()
    setStatus("文档已删除", "success")
  } catch (error) { setStatus(safeReadError(error, "删除文档失败。"), "error") }
}

async function createFolder(): Promise<void> {
  const name = await showTextDialog("新建文件夹", "文件夹名称", "")
  if (name === undefined || name.trim() === "") return
  try {
    await piSubapp.knowledge.createFolder(name.trim())
    await refreshList()
    setStatus("文件夹已创建", "success")
  } catch (error) { setStatus(safeReadError(error, "创建文件夹失败。"), "error") }
}

async function enqueueOrganization(documentId: string): Promise<void> {
  try {
    await piSubapp.knowledge.organizer.enqueue(documentId)
    setStatus("已加入知识整理队列", "success")
    if (pageMode === "organizer") await loadOrganizer()
  } catch (error) { setStatus(safeReadError(error, "无法提交知识整理任务。"), "error") }
}

async function refreshOrganizerIfOpen(): Promise<void> {
  if (pageMode === "organizer") await loadOrganizer()
}

async function openCards(): Promise<void> {
  if (!(await saveAndCloseEditor())) return
  pageMode = "cards"
  cardItems = []
  cardsNextOffset = 0
  breadcrumb.textContent = "知识卡片"
  pageActions.replaceChildren(button("刷新", () => { void loadCards(true) }, "kb-button"))
  await loadCards(true)
}

async function loadCards(reset = false): Promise<void> {
  const offset = reset ? 0 : cardsNextOffset
  if (offset === null) return
  setStatus("正在加载知识卡片…")
  try {
    const result = await piSubapp.knowledge.cards(offset)
    cardItems = reset ? result.cards : [...cardItems, ...result.cards]
    cardsNextOffset = result.nextOffset
    renderCards()
  } catch (error) { setStatus(safeReadError(error, "无法读取知识卡片。"), "error") }
}

function renderCards(): void {
  clearRichEditor()
  pageMode = "cards"
  breadcrumb.textContent = "知识卡片"
  pageContent.replaceChildren()
  setStatus(`${cardItems.length} 张卡片`)
  const page = make("section", "kb-page kb-list-page")
  page.append(pageHeading("知识卡片", "知识库 / 文档"))
  if (cardItems.length === 0) page.append(make("p", "kb-empty-state", "整理文档后，知识卡片会显示在这里。"))
  else {
    const list = make("div", "kb-card-list")
    for (const card of cardItems) {
      const target: KnowledgeItem = { kind: card.target.kind, id: card.target.id, title: card.title, stale: card.stale }
      const open = button("", () => { void openItem(target, card.target.hash) }, "kb-card")
      open.append(make("strong", "kb-card-title", card.title), make("span", "kb-card-summary", card.summary))
      open.append(make("span", "kb-card-meta", `${card.stale ? "来源已更新 · " : ""}${card.target.kind === "source" ? "查看来源快照" : "查看原文"}`))
      list.append(open)
    }
    page.append(list)
  }
  if (cardsNextOffset !== null) page.append(button("加载更多", () => { void loadCards() }, "kb-load-more"))
  pageContent.append(page)
}

async function openOrganizer(): Promise<void> {
  if (!(await saveAndCloseEditor())) return
  pageMode = "organizer"
  organizerState = undefined
  organizerJobs = []
  breadcrumb.textContent = "知识整理"
  pageActions.replaceChildren(button("刷新", () => { void loadOrganizer() }, "kb-button"))
  await loadOrganizer()
}

async function loadOrganizer(): Promise<void> {
  setStatus("正在读取整理状态…")
  try {
    organizerState = await piSubapp.knowledge.organizer.list()
    organizerJobs = organizerState.jobs
    renderOrganizer()
  } catch (error) { setStatus(safeReadError(error, "无法读取知识整理状态。"), "error") }
}

function renderOrganizer(): void {
  if (organizerState === undefined) return
  clearRichEditor()
  pageMode = "organizer"
  breadcrumb.textContent = "知识整理"
  pageContent.replaceChildren()
  setStatus(`${organizerState.usage.tokens.toLocaleString()} tokens · 今日 ${organizerState.usage.calls} 次调用`)
  const page = make("section", "kb-page kb-organizer-page")
  page.append(pageHeading("知识整理", "整理设置与任务"))
  page.append(make("p", "kb-muted", "整理会把文档内容发送给配置的模型，生成可回溯到原文的 Wiki 与卡片；可能产生模型费用。Agent 的知识检索不依赖此设置。"))

  const settings = make("section", "kb-settings-card")
  settings.append(make("h2", "kb-section-title", "整理设置"))
  const autoRow = make("label", "kb-setting-row")
  const autoToggle = make("input")
  autoToggle.type = "checkbox"
  autoToggle.checked = organizerState.enabled
  autoRow.append(autoToggle, make("span", "", "自动整理新建或修改的文档"))
  autoToggle.addEventListener("change", () => { void updateOrganizerSetting("enabled", autoToggle.checked) })
  settings.append(autoRow)

  const onDemandRow = make("label", "kb-setting-row")
  const onDemandToggle = make("input")
  onDemandToggle.type = "checkbox"
  onDemandToggle.checked = organizerState.onDemand
  onDemandRow.append(onDemandToggle, make("span", "", "允许 Agent 按需整理选中的文档"))
  onDemandToggle.addEventListener("change", () => { void updateOrganizerSetting("onDemand", onDemandToggle.checked) })
  settings.append(onDemandRow)

  const model = make("p", "kb-muted", `整理模型：${organizerState.modelId ?? "跟随默认模型"}`)
  settings.append(model)
  const limitRow = make("div", "kb-limit-row")
  const limit = make("input", "kb-limit-input")
  limit.type = "number"
  limit.min = "0"
  limit.step = "1000"
  limit.value = String(organizerState.dailyTokenLimit)
  limit.setAttribute("aria-label", "每日 Token 软限额")
  limitRow.append(make("label", "", "每日 Token 软限额"), limit, button("保存限额", () => { void saveOrganizerLimit(limit.value) }, "kb-button kb-button-secondary"))
  settings.append(limitRow)
  page.append(settings)

  const jobs = make("section", "kb-jobs-section")
  jobs.append(make("h2", "kb-section-title", `整理任务 · ${organizerJobs.length}`))
  if (organizerJobs.length === 0) jobs.append(make("p", "kb-empty-state", "暂无整理任务。打开文档后可选择「整理为知识」。"))
  for (const job of organizerJobs) jobs.append(renderOrganizerJob(job))
  page.append(jobs)
  pageContent.append(page)
}

function renderOrganizerJob(job: KnowledgeOrganizeJob): HTMLElement {
  const row = make("article", "kb-job-card")
  const statusNames: Record<KnowledgeOrganizeJob["status"], string> = {
    queued: "等待整理", running: "正在整理", ready: "待应用", failed: "整理失败", applied: "已应用", dismissed: "已忽略",
  }
  row.append(make("strong", "kb-job-title", job.documentTitle), make("span", "kb-job-status", statusNames[job.status]))
  if (job.error !== undefined) row.append(make("p", "kb-error-text", job.error))
  if (job.proposal !== undefined) {
    row.append(make("p", "kb-job-proposal-title", job.proposal.title))
    if (job.proposal.cardSummary !== undefined) row.append(make("p", "kb-muted", job.proposal.cardSummary))
  }
  const actions = make("div", "kb-job-actions")
  if (job.status === "ready") {
    actions.append(button("应用整理结果", () => { void applyOrganizerJob(job.documentId) }, "kb-button kb-button-primary"))
    actions.append(button("忽略", () => { void dismissOrganizerJob(job.documentId) }, "kb-button"))
  } else if (job.status === "failed") {
    actions.append(button("重试", () => { void enqueueOrganization(job.documentId) }, "kb-button kb-button-secondary"))
  } else if (job.status === "applied" && job.wikiId !== undefined) {
    actions.append(button("打开 Wiki", () => { void openItem({ kind: "wiki", id: job.wikiId!, title: job.proposal?.title ?? "知识页面", stale: false }) }, "kb-button kb-button-secondary"))
  }
  if (actions.childElementCount > 0) row.append(actions)
  return row
}

async function updateOrganizerSetting(key: "enabled" | "onDemand", value: boolean): Promise<void> {
  try {
    if (key === "enabled") await piSubapp.knowledge.organizer.enable(value)
    else await piSubapp.knowledge.organizer.onDemand(value)
    await loadOrganizer()
    setStatus("整理设置已更新", "success")
  } catch (error) { setStatus(safeReadError(error, "更新整理设置失败。"), "error"); await loadOrganizer() }
}

async function saveOrganizerLimit(value: string): Promise<void> {
  const limit = Number(value)
  if (!/^\d+$/.test(value) || !Number.isSafeInteger(limit) || limit < 0 || limit > KNOWLEDGE_UI_LIMITS.maxOrganizerDailyTokens) {
    setStatus("每日 Token 限额必须是 0–100,000,000 的整数。", "error")
    return
  }
  try {
    await piSubapp.knowledge.organizer.configure(organizerState?.modelId, limit)
    await loadOrganizer()
    setStatus("Token 限额已保存", "success")
  } catch (error) { setStatus(safeReadError(error, "保存 Token 限额失败。"), "error") }
}

async function applyOrganizerJob(id: string): Promise<void> {
  try {
    await piSubapp.knowledge.organizer.apply(id)
    await Promise.all([loadOrganizer(), refreshList()])
    setStatus("整理结果已应用", "success")
  } catch (error) { setStatus(safeReadError(error, "应用整理结果失败。"), "error") }
}

async function dismissOrganizerJob(id: string): Promise<void> {
  try {
    await piSubapp.knowledge.organizer.dismiss(id)
    await loadOrganizer()
    setStatus("整理结果已忽略", "success")
  } catch (error) { setStatus(safeReadError(error, "忽略整理结果失败。"), "error") }
}

async function importLocalFile(file: File): Promise<void> {
  try {
    if (file.size > KNOWLEDGE_UI_LIMITS.documentBytes) throw new Error("文件超过 128 KiB，无法通过知识库应用导入；可拆分文件，或放入工作区后让 Agent 用 kb_ingest 导入（单文件不超过 1 MiB）并整理为 Wiki。")
    const source = await file.text()
    const content = /\.html?$/i.test(file.name) ? htmlToMarkdown(source) : source
    if (new TextEncoder().encode(content).byteLength > KNOWLEDGE_UI_LIMITS.documentBytes) throw new Error("转换后的正文超过 128 KiB，无法导入；请精简内容或拆分为多篇文档。")
    const title = file.name.replace(/\.(?:md|markdown|txt|html?)$/i, "").trim() || "导入文档"
    const saved = await piSubapp.knowledge.saveDocument({ title: title.slice(0, KNOWLEDGE_UI_LIMITS.maxTitleChars), content })
    await refreshList()
    const generation = ++renderGeneration
    current = saved
    await renderDocument(saved, generation)
    setStatus("文件已导入", "success")
  } catch (error) { setStatus(safeReadError(error, "导入文件失败。"), "error") }
}

function htmlToMarkdown(html: string): string {
  const template = document.createElement("template")
  template.innerHTML = html
  for (const node of template.content.querySelectorAll("title,script,style,link,meta,base,iframe,object,embed,svg,math,form,input,button,textarea,select,video,audio,canvas,noscript,img")) node.remove()
  for (const node of template.content.querySelectorAll("*")) {
    for (const attribute of [...node.attributes]) {
      const name = attribute.name.toLowerCase()
      if (!["href", "title", "colspan", "rowspan"].includes(name)) node.removeAttribute(attribute.name)
    }
    const href = node.getAttribute("href")
    if (href !== null && !/^(?:https?:|mailto:)/i.test(href)) node.removeAttribute("href")
  }
  const converter = createRichTextEditor(make("div"), { label: "HTML 转换", document: template.innerHTML, contentType: "html", loadStylesheet: false })
  try { return converter.getMarkdown() }
  finally { converter.destroy() }
}

async function showTextDialog(title: string, label: string, initial: string): Promise<string | undefined> {
  const dialog = make("dialog", "kb-dialog")
  const form = make("form", "kb-dialog-form")
  form.method = "dialog"
  form.append(make("h2", "kb-dialog-title", title))
  const field = make("label", "kb-dialog-label", label)
  const input = make("input", "kb-dialog-input")
  input.value = initial
  input.maxLength = KNOWLEDGE_UI_LIMITS.maxTitleChars
  field.append(input)
  form.append(field)
  const actions = make("div", "kb-dialog-actions")
  const cancel = make("button", "kb-button", "取消")
  cancel.type = "button"
  const submit = make("button", "kb-button kb-button-primary", "确定")
  submit.type = "submit"
  actions.append(cancel, submit)
  form.append(actions)
  dialog.append(form)
  document.body.append(dialog)
  return await new Promise(resolve => {
    let settled = false
    const finish = (value: string | undefined): void => {
      if (settled) return
      settled = true
      if (dialog.open) dialog.close()
      dialog.remove()
      resolve(value)
    }
    cancel.addEventListener("click", () => finish(undefined))
    form.addEventListener("submit", event => { event.preventDefault(); finish(input.value) })
    dialog.addEventListener("cancel", event => { event.preventDefault(); finish(undefined) }, { once: true })
    dialog.addEventListener("close", () => finish(undefined), { once: true })
    dialog.showModal()
    input.focus()
    input.select()
  })
}

async function showConfirmDialog(title: string, description: string): Promise<boolean> {
  const dialog = make("dialog", "kb-dialog")
  const form = make("form", "kb-dialog-form")
  form.method = "dialog"
  form.append(make("h2", "kb-dialog-title", title), make("p", "kb-dialog-copy", description))
  const actions = make("div", "kb-dialog-actions")
  const cancel = make("button", "kb-button", "取消")
  cancel.type = "button"
  const confirm = make("button", "kb-button kb-button-danger", "删除")
  confirm.type = "submit"
  actions.append(cancel, confirm)
  form.append(actions)
  dialog.append(form)
  document.body.append(dialog)
  return await new Promise(resolve => {
    let settled = false
    const finish = (value: boolean): void => {
      if (settled) return
      settled = true
      if (dialog.open) dialog.close()
      dialog.remove()
      resolve(value)
    }
    cancel.addEventListener("click", () => finish(false))
    form.addEventListener("submit", event => { event.preventDefault(); finish(true) })
    dialog.addEventListener("cancel", event => { event.preventDefault(); finish(false) }, { once: true })
    dialog.addEventListener("close", () => finish(false), { once: true })
    dialog.showModal()
  })
}

async function showChoiceDialog(title: string, description: string, choices: readonly string[]): Promise<string | undefined> {
  const dialog = make("dialog", "kb-dialog")
  const form = make("form", "kb-dialog-form")
  form.method = "dialog"
  form.append(make("h2", "kb-dialog-title", title), make("p", "kb-dialog-copy", description))
  const actions = make("div", "kb-dialog-actions kb-choice-actions")
  for (const choice of choices) {
    const control = make("button", choice === "删除" ? "kb-button kb-button-danger" : "kb-button", choice)
    control.type = "button"
    control.addEventListener("click", () => finish(choice))
    actions.append(control)
  }
  const cancel = make("button", "kb-button kb-choice-cancel", "取消")
  cancel.type = "button"
  cancel.addEventListener("click", () => finish(undefined))
  form.append(actions, cancel)
  dialog.append(form)
  document.body.append(dialog)
  return await new Promise(resolve => {
    let settled = false
    function finish(value: string | undefined): void {
      if (settled) return
      settled = true
      if (dialog.open) dialog.close()
      dialog.remove()
      resolve(value)
    }
    dialog.addEventListener("cancel", event => { event.preventDefault(); finish(undefined) }, { once: true })
    dialog.addEventListener("close", () => finish(undefined), { once: true })
    dialog.showModal()
  })
}

async function showFolderDialog(available: readonly KnowledgeFolder[], selected?: string): Promise<string | null | undefined> {
  const dialog = make("dialog", "kb-dialog")
  const form = make("form", "kb-dialog-form")
  form.method = "dialog"
  form.append(make("h2", "kb-dialog-title", "移动到文件夹"))
  const label = make("label", "kb-dialog-label", "目标文件夹")
  const select = make("select", "kb-dialog-input")
  const rootOption = make("option", "", "未分类")
  rootOption.value = ""
  select.append(rootOption)
  for (const folder of available) {
    const option = make("option", "", folder.name)
    option.value = folder.id
    select.append(option)
  }
  select.value = selected ?? ""
  label.append(select)
  form.append(label)
  const actions = make("div", "kb-dialog-actions")
  const cancel = make("button", "kb-button", "取消")
  cancel.type = "button"
  const submit = make("button", "kb-button kb-button-primary", "移动")
  submit.type = "submit"
  actions.append(cancel, submit)
  form.append(actions)
  dialog.append(form)
  document.body.append(dialog)
  return await new Promise(resolve => {
    let settled = false
    const finish = (value: string | null | undefined): void => {
      if (settled) return
      settled = true
      if (dialog.open) dialog.close()
      dialog.remove()
      resolve(value)
    }
    cancel.addEventListener("click", () => finish(undefined))
    form.addEventListener("submit", event => { event.preventDefault(); finish(select.value || null) })
    dialog.addEventListener("cancel", event => { event.preventDefault(); finish(undefined) }, { once: true })
    dialog.addEventListener("close", () => finish(undefined), { once: true })
    dialog.showModal()
    select.focus()
  })
}

element("new-document").addEventListener("click", () => { void newDocument() })
element("import-document").addEventListener("click", () => importInput.click())
element("refresh").addEventListener("click", () => { void refreshList() })
element("new-folder").addEventListener("click", () => { void createFolder() })
element("cards").addEventListener("click", () => { void openCards() })
element("organizer").addEventListener("click", () => { void openOrganizer() })
searchInput.addEventListener("input", () => {
  if (searchTimer !== undefined) window.clearTimeout(searchTimer)
  searchTimer = window.setTimeout(() => { void runSearch(searchInput.value) }, 220)
})
searchInput.addEventListener("keydown", event => {
  if (event.key === "Escape") { searchInput.value = ""; void runSearch("") }
})
document.addEventListener("keydown", event => {
  if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "k") {
    event.preventDefault()
    searchInput.focus()
    searchInput.select()
  }
})
importInput.addEventListener("change", () => {
  const file = importInput.files?.[0]
  importInput.value = ""
  if (file !== undefined) void importLocalFile(file)
})
imageInput.addEventListener("change", () => {
  const file = imageInput.files?.[0]
  imageInput.value = ""
  if (file !== undefined) void insertImageFile(file)
})

renderHome()
void refreshList()
const unsubscribeLifecycle = piSubapp.system.onLifecycle(({ type }) => {
  if (type === "hidden") {
    if (isDirty()) void saveEditor()
    return
  }
  void refreshList()
  if (current !== undefined && editing === undefined) void openItem(current, currentHash)
  else if (pageMode === "organizer") void loadOrganizer()
  else if (pageMode === "cards") void loadCards(true)
})
window.addEventListener("pagehide", () => {
  unsubscribeLifecycle()
  if (saveTimer !== undefined) window.clearTimeout(saveTimer)
  if (isDirty()) void saveEditor()
  clearRichEditor()
}, { once: true })
