import type { SubappWeeklyDraftAttachment } from "../../../../packages/shared-types/src/subapps.ts"
import { icon } from "./icons.ts"

const maxAttachments = 10

function readAttachment(value: unknown): SubappWeeklyDraftAttachment | undefined {
  if (typeof value !== "object" || value === null) return undefined
  const { name, url } = value as Record<string, unknown>
  if (typeof name !== "string" || !name.trim() || name.length > 255 || [...name].some(character => character.charCodeAt(0) < 32)) return undefined
  if (typeof url !== "string" || url.length > 2048) return undefined
  const address = URL.parse(url)
  if (!address || !["http:", "https:"].includes(address.protocol) || address.username || address.password || address.href.length > 2048) return undefined
  return { name: name.trim(), url: address.href }
}

export function mountAttachments(section: HTMLElement, dialog: HTMLDialogElement, onChange: () => void) {
  const list = section.querySelector<HTMLUListElement>("#attachment-list")!
  const empty = section.querySelector<HTMLElement>("#attachments-empty")!
  const add = section.querySelector<HTMLButtonElement>("#add-attachment")!
  const form = dialog.querySelector<HTMLFormElement>("form")!
  const name = dialog.querySelector<HTMLInputElement>("#attachment-name")!
  const url = dialog.querySelector<HTMLInputElement>("#attachment-url")!
  const error = dialog.querySelector<HTMLElement>("#attachment-error")!
  let items: readonly SubappWeeklyDraftAttachment[] = []

  function render(): void {
    list.replaceChildren(...items.map((item, index) => {
      const row = document.createElement("li")
      const link = document.createElement("a")
      link.href = item.url
      link.textContent = item.name
      const remove = document.createElement("button")
      remove.type = "button"
      remove.className = "tool remove-attachment"
      remove.title = "移除附件"
      remove.setAttribute("aria-label", `移除附件 ${item.name}`)
      remove.append(icon("close"))
      remove.addEventListener("click", () => {
        items = items.filter((_, position) => position !== index)
        render()
        add.focus()
        onChange()
      })
      row.append(link, remove)
      return row
    }))
    list.hidden = items.length === 0
    empty.hidden = items.length > 0
    add.disabled = items.length >= maxAttachments
    add.title = add.disabled ? `最多添加 ${maxAttachments} 个附件` : "添加附件链接"
  }

  add.addEventListener("click", () => {
    form.reset()
    error.hidden = true
    dialog.showModal()
  })
  dialog.querySelector("#cancel-attachment")!.addEventListener("click", () => dialog.close())
  form.addEventListener("input", () => { error.hidden = true })
  form.addEventListener("submit", event => {
    event.preventDefault()
    const item = readAttachment({ name: name.value, url: url.value.trim() })
    if (!item || items.length >= maxAttachments) {
      error.hidden = false
      return
    }
    items = [...items, item]
    dialog.close()
    render()
    onChange()
  })

  return {
    items: () => items,
    restore(stored: unknown): void {
      if (dialog.open) dialog.close()
      items = Array.isArray(stored) ? stored.slice(0, maxAttachments).flatMap(value => readAttachment(value) ?? []) : []
      render()
    },
  }
}
