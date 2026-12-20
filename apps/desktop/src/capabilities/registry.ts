import type { SubappPackageManifest } from "@pi/shared-types"

export interface SharedCapability {
  id: string
  name: string
  category: string
  description: string
  keywords: readonly string[]
  version: `${number}.${number}.${number}`
  environment: "local-web-ui"
  specifier: string
  entry: string
  stylesheet: string
  types: string
  exports: readonly string[]
  dependencies: Readonly<Record<string, string>>
  documentation: string
  example: string
}

export const richTextCapability = {
  id: "editor.rich-text",
  name: "Tiptap 富文本编辑器",
  category: "editor",
  description: "面向本地 SubApp 和主窗口的 DOM 编辑器，提供标题、列表、任务列表、表格、代码块、链接、图片、撤销重做和 Markdown 往返。",
  keywords: ["tiptap", "富文本", "编辑", "周报", "文档", "markdown", "表格", "任务列表", "图片", "rich text", "wysiwyg", "prosemirror"],
  version: "1.1.0",
  environment: "local-web-ui",
  specifier: "@workpi/capability-editor/v1",
  entry: "editor/v1/editor.js",
  stylesheet: "editor/v1/editor.css",
  types: "editor/v1/editor.d.ts",
  exports: ["createRichTextEditor"],
  dependencies: { Tiptap: "3.35.2" },
  documentation: "在 manifest 使用 formatVersion: 4 或 5 并声明 sharedModules，最低版本可填 1.0.0，宿主会解析到 1.1.0。在 ui/index.html 使用 <script type=\"module\" src=\"./app.js\"></script>。按需导入编辑器，样式随模块挂载并限定在编辑器内。每个 DOM 容器对应独立实例；使用 getJSON 保存、setEditable 切换预览、getMarkdown 导出、setMarkdown 整体替换内容（失败返回 false 且不改原文）。命令含标题 1–3、任务列表、代码块、插入表格及增删行列。链接只允许 HTTP 和 HTTPS。图片默认不启用，需通过 image 回调解析、加载和授权打开；insertText、insertImage、replaceImageSource、removeImage 支持宿主自行处理粘贴上传。可将返回的 types 源码写入 ui/src/workpi-editor.d.ts 供 TypeScript 使用。",
  example: `import { createRichTextEditor } from "@workpi/capability-editor/v1"
const editor = createRichTextEditor(document.querySelector<HTMLElement>("#editor")!, { label: "正文" })
editor.run("bold")
const json = editor.getJSON()
editor.run("insertTable")
editor.setEditable(false)`,
} as const satisfies SharedCapability

const capabilities: readonly SharedCapability[] = [richTextCapability]
export const sharedCapabilityPrefix = "/__pi_host/capabilities/"

export function findSharedCapabilities(query: string, environment?: string): readonly SharedCapability[] {
  const terms = query.trim().toLowerCase().split(/\s+/u).filter(Boolean)
  return capabilities.filter(capability => {
    if (environment !== undefined && capability.environment !== environment) return false
    const text = [capability.id, capability.name, capability.description, ...capability.keywords].join(" ").toLowerCase()
    return terms.length === 0 || terms.some(term => text.includes(term))
  })
}

const versionPattern = /^(0|[1-9]\d{0,5})\.(0|[1-9]\d{0,5})\.(0|[1-9]\d{0,5})$/
const idPattern = /^[a-z][a-z0-9-]*(?:\.[a-z][a-z0-9-]*)+$/

export function resolveSharedCapabilities(manifest: SubappPackageManifest): readonly SharedCapability[] {
  const requirements = manifest.sharedModules
  if (requirements === undefined) return []
  if (manifest.formatVersion < 4 || manifest.externalUi !== undefined || !Array.isArray(requirements) || requirements.length > 32)
    throw new Error("sharedModules 仅适用于 v4 起的本地 Subapp UI，最多 32 项。")
  const seen = new Set<string>()
  return requirements.map(requirement => {
    if (requirement === null || typeof requirement !== "object" || typeof requirement.id !== "string" ||
        requirement.id.length > 80 || !idPattern.test(requirement.id) ||
        typeof requirement.minimumVersion !== "string" || !versionPattern.test(requirement.minimumVersion) || seen.has(requirement.id))
      throw new Error("共享能力声明重复或版本无效；minimumVersion 必须是完整的稳定版本。")
    const capability = capabilities.find(item => item.id === requirement.id && item.version.split(".")[0] === requirement.minimumVersion.split(".")[0])
    if (capability === undefined || requirement.minimumVersion.localeCompare(capability.version, "en", { numeric: true }) > 0)
      throw new Error(`当前宿主未提供兼容的共享能力 ${requirement.id}@${requirement.minimumVersion}。`)
    seen.add(requirement.id)
    return capability
  })
}
