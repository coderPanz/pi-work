import type { EditorDocument, RichTextEditor } from "@workpi/capability-editor/v1"
import type { SubappWeeklyDraft, SubappWeeklyDraftResult } from "../../../../packages/shared-types/src/subapps.ts"
import { mountAttachments } from "./attachments.ts"
import { keepDraft, reportPeriod, restoreDraft, sections, type SectionId, type WeeklyReportSections } from "./draft.ts"
import { mountSection } from "./editor-section.ts"
import { mountToolbar } from "./editor-toolbar.ts"
import { icon, type Icon } from "./icons.ts"
import "./styles.css"

declare const piSubapp: {
  system: { onLifecycle(listener: (event: { type: "shown" | "hidden" }) => void): () => void }
  yach: { saveWeeklyDraft(draft: SubappWeeklyDraft): Promise<SubappWeeklyDraftResult> }
  browser: { open(url: string): Promise<void> }
  service: { call(method: string, input: unknown, options: { signal: AbortSignal }): Promise<unknown> }
}

const get = <T extends HTMLElement>(id: string) => document.getElementById(id) as T
const reportDocument = get("report-document")
const sectionList = get("sections")
const status = get("editor-status")
const managedDraft = get<HTMLDetailsElement>("managed-draft")
const managedStatus = get("managed-draft-status")
const managedSections = get("managed-draft-sections")
const save = get<HTMLButtonElement>("save")
const edit = get<HTMLButtonElement>("edit")
const preview = get<HTMLButtonElement>("preview")
const linkDialog = get<HTMLDialogElement>("link-dialog")
const linkInput = get<HTMLInputElement>("link-address")
const linkError = get("link-error")
const removeLink = get<HTMLButtonElement>("remove-link")
const toolbar = mountToolbar(get("format-toolbar"), openLink)
const attachments = mountAttachments(get("attachments"), get<HTMLDialogElement>("attachment-dialog"), contentChanged)
let editors: ReturnType<typeof mountSection>[] = []
let period = reportPeriod()
let linkEditor: RichTextEditor | undefined
let loading = false
let visible = false
let readOnly = false
let revision = 0
let filled = 0
let saving = false
let lastSaved: number | undefined
let managedRead: AbortController | undefined

for (const element of document.querySelectorAll<HTMLElement>("[data-icon]"))
  element.replaceChildren(icon(element.dataset["icon"] as Icon))

function showPeriod(): void {
  get("period").textContent = period.range
  get("week").textContent = period.week
}

function openLink(editor: RichTextEditor): void {
  linkEditor = editor
  linkInput.value = editor.getLink()
  removeLink.hidden = linkInput.value === ""
  linkError.hidden = true
  linkDialog.showModal()
  linkInput.select()
}

linkDialog.querySelector("form")!.addEventListener("submit", event => {
  event.preventDefault()
  if (linkEditor?.run("link", linkInput.value.trim())) linkDialog.close()
  else linkError.hidden = false
})
removeLink.addEventListener("click", () => {
  linkEditor?.run("link", "")
  linkDialog.close()
})
get("cancel-link").addEventListener("click", () => linkDialog.close())
linkDialog.addEventListener("close", () => { linkEditor = undefined })
linkInput.addEventListener("input", () => { linkError.hidden = true })

reportDocument.addEventListener("click", event => {
  if (!(event.target instanceof Element)) return
  const link = event.target.closest("a")
  if (link === null) return
  event.preventDefault()
  if ((readOnly || link.closest("#attachments") !== null) && /^https?:\/\//i.test(link.href))
    void piSubapp.browser.open(link.href).catch(() => { status.hidden = false; status.textContent = "无法打开链接。" })
})

function setFeedback(message: string, state = ""): void {
  const node = get("save-status")
  node.textContent = message
  node.dataset["state"] = state
  get("save-label").textContent = saving ? "正在保存…" : state === "error" ? "重试保存" : "保存草稿"
  get("save-icon").replaceChildren(icon(saving ? "spinner" : "save"))
  save.toggleAttribute("aria-busy", saving)
}

function displaySaved(): void {
  if (lastSaved === undefined) { setFeedback(""); return }
  const formatted = new Intl.DateTimeFormat("zh-CN", { hour: "2-digit", minute: "2-digit" }).format(lastSaved)
  setFeedback(`已保存到知音楼草稿 · ${formatted}`, "success")
}

function refresh(): void {
  const metrics = editors.map(section => section.measure())
  filled = metrics.filter(section => section.filled).length
  get("sections-count").textContent = `${filled} / ${sections.length} 项已填写`
  get("character-count").textContent = `${metrics.reduce((sum, section) => sum + section.characters, 0)} 字`
  save.disabled = saving || loading || editors.length === 0 || (filled === 0 && attachments.items().length === 0)
}

function persist(): void {
  const localStatus = get("local-status")
  try {
    const documents: Partial<Record<SectionId, EditorDocument>> = {}
    for (const { id, editor } of editors) documents[id] = editor.getJSON()
    keepDraft(period.key, { documents, attachments: attachments.items(), savedAt: lastSaved })
    localStatus.textContent = "草稿已保留在此设备"
  } catch {
    localStatus.textContent = "本机自动保存失败，请将内容保存到知音楼"
  }
}

function contentChanged(): void {
  revision += 1
  if (lastSaved !== undefined) {
    lastSaved = undefined
    if (!saving) setFeedback("内容已修改，待保存。")
  }
  toolbar.refresh()
  refresh()
  persist()
}

function setPreview(previewMode: boolean): void {
  readOnly = previewMode
  for (const { editor } of editors) editor.setEditable(!previewMode)
  reportDocument.dataset["mode"] = previewMode ? "preview" : "edit"
  edit.setAttribute("aria-pressed", String(!previewMode))
  preview.setAttribute("aria-pressed", String(previewMode))
  toolbar.refresh()
}

async function readManagedDraft(): Promise<void> {
  managedRead?.abort()
  if (!managedDraft.open || !visible) return
  const controller = new AbortController()
  managedRead = controller
  managedStatus.textContent = "正在读取本周托管草稿…"
  managedSections.replaceChildren()
  try {
    const { item } = await piSubapp.service.call("read_managed_draft", { weekStart: period.key }, { signal: controller.signal }) as {
      item?: { sections: WeeklyReportSections }
    }
    if (controller.signal.aborted) return
    managedStatus.textContent = item === undefined ? "本周暂无托管草稿。" : ""
    if (item === undefined) return
    for (const { id, title } of sections) {
      const text = item.sections[id]
      if (!text.trim()) continue
      const section = document.createElement("section")
      section.className = "report-section"
      const heading = document.createElement("h2")
      heading.textContent = title
      const content = document.createElement("p")
      content.textContent = text
      section.append(heading, content)
      managedSections.append(section)
    }
  } catch {
    if (!controller.signal.aborted) managedStatus.textContent = "无法读取托管草稿。请折叠后重新展开。"
  } finally {
    if (managedRead === controller) managedRead = undefined
  }
}

managedDraft.addEventListener("toggle", () => { void readManagedDraft() })

async function loadEditors(force = false): Promise<void> {
  if (loading || saving) return
  const current = reportPeriod()
  if (!force && current.key === period.key && editors.length > 0) return
  loading = true
  edit.disabled = preview.disabled = save.disabled = true
  if (linkDialog.open) linkDialog.close()
  toolbar.setEditor(undefined)
  reportDocument.hidden = true
  attachments.restore([])
  for (const { editor } of editors) editor.destroy()
  editors = []
  sectionList.replaceChildren()
  if (current.key !== period.key) {
    managedRead?.abort()
    managedDraft.open = false
    managedStatus.textContent = ""
    managedSections.replaceChildren()
  }
  period = current
  showPeriod()
  status.hidden = false
  status.textContent = "正在加载编辑器…"
  get("local-status").textContent = "草稿自动保留在此设备"
  const created: typeof editors = []
  try {
    const { createRichTextEditor } = await import("@workpi/capability-editor/v1")
    let draft: ReturnType<typeof restoreDraft> = { documents: {}, attachments: [] }
    try { draft = restoreDraft(period.key) }
    catch { get("local-status").textContent = "无法读取本机草稿" }
    lastSaved = typeof draft.savedAt === "number" && Number.isFinite(draft.savedAt) ? draft.savedAt : undefined
    for (const section of sections)
      created.push(mountSection(section, createRichTextEditor, draft.documents[section.id], contentChanged, toolbar.refresh, toolbar.setEditor))
    editors = created
    sectionList.replaceChildren(...editors.map(section => section.element))
    attachments.restore(draft.attachments)
    setPreview(false)
    toolbar.setEditor(editors[0]?.editor)
    displaySaved()
    edit.disabled = preview.disabled = false
    status.hidden = true
    reportDocument.hidden = false
  } catch {
    for (const { editor } of created) editor.destroy()
    editors = []
    status.textContent = "编辑器加载失败。 "
    const retry = document.createElement("button")
    retry.type = "button"
    retry.className = "action secondary"
    retry.textContent = "重试加载"
    retry.addEventListener("click", () => void loadEditors(true))
    status.append(retry)
  } finally {
    loading = false
    refresh()
  }
}

edit.addEventListener("click", () => setPreview(false))
preview.addEventListener("click", () => setPreview(true))
save.addEventListener("click", async () => {
  if (save.disabled) return
  if (reportPeriod().key !== period.key) { await loadEditors(); return }
  saving = true
  refresh()
  setFeedback("正在保存到知音楼…")
  const sentRevision = revision
  let result: SubappWeeklyDraftResult
  try {
    const contents: WeeklyReportSections = { work: "", results: "", next: "", risks: "" }
    for (const { id, editor } of editors) contents[id] = editor.getMarkdown()
    const attachmentLinks = attachments.items().map(({ name, url }) => `- ${name}: ${url}`).join("\n")
    if (attachmentLinks) contents.results = [contents.results, `相关链接：\n${attachmentLinks}`].filter(Boolean).join("\n\n")
    const draft: SubappWeeklyDraft = { weekStart: period.key, ...contents }
    result = await piSubapp.yach.saveWeeklyDraft(draft)
  } catch { result = { ok: false, message: "保存草稿失败，请检查应用授权和草稿大小后重试。" } }
  saving = false
  if (result.ok && sentRevision === revision) {
    lastSaved = Date.now()
    persist()
    displaySaved()
  } else if (result.ok) {
    setFeedback("已保存发送的版本。当前修改待保存。", "success")
  } else {
    setFeedback(result.message, "error")
  }
  refresh()
})

showPeriod()
refresh()
const unsubscribe = piSubapp.system.onLifecycle(({ type }) => {
  visible = type === "shown"
  if (visible) void loadEditors().then(readManagedDraft)
  else managedRead?.abort()
})
const weekTimer = setInterval(() => {
  if (visible && period.key !== reportPeriod().key) void loadEditors()
}, 30_000)
window.addEventListener("pagehide", () => {
  clearInterval(weekTimer)
  managedRead?.abort()
  unsubscribe()
  for (const { editor } of editors) editor.destroy()
}, { once: true })
