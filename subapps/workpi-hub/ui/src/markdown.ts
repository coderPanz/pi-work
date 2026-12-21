import { marked } from "./vendor/marked.esm.js"

export interface MarkdownHeading {
  id: string
  text: string
  level: number
}

export interface RenderedMarkdown {
  html: string
  headings: MarkdownHeading[]
}

const allowedTags = new Set([
  "a", "blockquote", "br", "code", "del", "em", "h1", "h2", "h3", "h4", "h5", "h6", "hr", "input", "li", "ol", "p", "pre", "span", "strong", "table", "tbody", "td", "th", "thead", "tr", "ul",
])

const escapeHtml = (value: string): string => value.replace(/[&<>"']/g, character => ({
  "&": "&amp;",
  "<": "&lt;",
  ">": "&gt;",
  '"': "&quot;",
  "'": "&#39;",
})[character] ?? character)

const normalizeDocTarget = (href: string, currentPath: string): { path: string; hash: string } | undefined => {
  const hashIndex = href.indexOf("#")
  const rawPath = (hashIndex < 0 ? href : href.slice(0, hashIndex)).split("?", 1)[0] ?? ""
  const rawHash = hashIndex < 0 ? "" : href.slice(hashIndex + 1)
  if (rawPath === "") return rawHash === "" ? undefined : { path: currentPath, hash: rawHash }

  let decoded: string
  try { decoded = decodeURIComponent(rawPath) }
  catch { return undefined }
  if (decoded.startsWith("/") || decoded.includes("\\") || /^[a-z][a-z\d+.-]*:/i.test(decoded)) return undefined

  const segments = decoded.startsWith("docs/") ? [] : currentPath.split("/").slice(0, -1)
  for (const segment of decoded.split("/")) {
    if (segment === "" || segment === ".") continue
    if (segment === "..") {
      if (segments.length === 0) return undefined
      segments.pop()
      continue
    }
    segments.push(segment)
  }
  const path = segments.join("/")
  if (!path.startsWith("docs/") || !path.toLowerCase().endsWith(".md")) return undefined
  return { path, hash: rawHash }
}

const safeSlug = (value: string): string => value
  .normalize("NFKC")
  .toLocaleLowerCase("zh-CN")
  .trim()
  .replace(/[^\p{L}\p{N}_-]+/gu, "-")
  .replace(/^-+|-+$/g, "") || "section"

const allowedAttributes = (element: Element): Set<string> => {
  const tag = element.tagName.toLowerCase()
  if (tag === "a") return new Set(["href", "title"])
  if (tag === "ol") return new Set(["start"])
  if (tag === "td" || tag === "th") return new Set(["align"])
  if (tag === "code" || tag === "ul" || tag === "li" || tag === "span") return new Set(["class"])
  if (tag === "input") return new Set(["checked", "disabled", "type"])
  return new Set()
}

export function renderMarkdown(source: string, currentPath: string): RenderedMarkdown {
  const renderer = new marked.Renderer()
  renderer.html = ({ text }) => escapeHtml(text)
  renderer.image = ({ text, title }) => {
    const description = title === null ? "" : ` title="${escapeHtml(title)}"`
    return `<span class="md-image-placeholder"${description}>[图片：${escapeHtml(text)}]</span>`
  }
  const compiled = marked.parse(source, { async: false, breaks: false, gfm: true, renderer })
  const template = document.createElement("template")
  template.innerHTML = compiled

  const headings: MarkdownHeading[] = []
  const slugCounts = new Map<string, number>()
  for (const node of [...template.content.querySelectorAll("*")]) {
    const tag = node.tagName.toLowerCase()
    if (!allowedTags.has(tag)) {
      node.replaceWith(document.createTextNode(node.textContent ?? ""))
      continue
    }

    const allowed = allowedAttributes(node)
    for (const attribute of [...node.attributes]) {
      if (!allowed.has(attribute.name)) node.removeAttribute(attribute.name)
    }

    if (tag === "a") {
      const href = node.getAttribute("href") ?? ""
      const local = normalizeDocTarget(href, currentPath)
      if (local !== undefined) {
        node.setAttribute("href", "#")
        node.setAttribute("data-doc-path", local.path)
        if (local.hash !== "") node.setAttribute("data-doc-hash", local.hash)
      } else if (/^https?:\/\//i.test(href)) {
        node.setAttribute("href", href)
        node.setAttribute("target", "_blank")
        node.setAttribute("rel", "noopener noreferrer")
      } else {
        node.removeAttribute("href")
        node.classList.add("link-inert")
      }
    }

    if (tag === "ol") {
      const start = node.getAttribute("start")
      if (start !== null && !/^\d{1,6}$/.test(start)) node.removeAttribute("start")
    }
    if (tag === "td" || tag === "th") {
      const align = node.getAttribute("align")
      if (align !== null && !["left", "center", "right"].includes(align)) node.removeAttribute("align")
    }
    if (tag === "code") {
      const className = node.getAttribute("class") ?? ""
      const safeClass = className.split(/\s+/).filter(name => /^language-[a-zA-Z0-9_+-]{1,40}$/.test(name))
      if (safeClass.length > 0) node.setAttribute("class", safeClass.join(" "))
      else node.removeAttribute("class")
    }
    if (tag === "input") {
      if (node.getAttribute("type") !== "checkbox") node.replaceWith(document.createTextNode(""))
      else {
        node.setAttribute("disabled", "")
        node.setAttribute("aria-hidden", "true")
        ;(node as HTMLInputElement).tabIndex = -1
      }
    }

    if (/^h[1-6]$/.test(tag)) {
      const text = node.textContent?.trim() ?? ""
      const base = safeSlug(text)
      const seen = slugCounts.get(base) ?? 0
      slugCounts.set(base, seen + 1)
      const id = seen === 0 ? base : `${base}-${seen + 1}`
      node.setAttribute("id", id)
      headings.push({ id, text, level: Number(tag.slice(1)) })
    }
  }

  return { html: template.innerHTML, headings }
}
