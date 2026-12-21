/** Renderer 与共享聊天共用的拆包规则：把语法高亮、Markdown 与图标拆成可缓存小 chunk。 */
export function manualChunks(id: string): string | undefined {
  const normalized = id.replace(/\\/g, "/")
  if (normalized.includes("/src/capabilities/editor.ts") || normalized.includes("/node_modules/@tiptap/") || normalized.includes("/node_modules/prosemirror-") || normalized.includes("/node_modules/orderedmap/") || normalized.includes("/node_modules/rope-sequence/") || normalized.includes("/node_modules/w3c-keyname/") || normalized.includes("/node_modules/linkifyjs/") || normalized.includes("/node_modules/@popperjs/")) return "editor"
  const shikiLang = /\/node_modules\/@shikijs\/langs\/dist\/([^/]+)\.mjs$/.exec(normalized)
  if (shikiLang !== null) {
    const alias = ({ bash: "shellscript", js: "javascript", ts: "typescript" } as Readonly<Record<string, string>>)[shikiLang[1]!] ?? shikiLang[1]!
    return `shiki-lang-${alias.replace(/[^a-z0-9]/g, "-")}`
  }
  if (normalized.includes("/node_modules/shiki/") || normalized.includes("/node_modules/@shikijs/")) return "shiki"
  if (normalized.includes("/node_modules/react-markdown/") || normalized.includes("/node_modules/remark-") || normalized.includes("/node_modules/unified/") || normalized.includes("/node_modules/micromark") || normalized.includes("/node_modules/mdast-") || normalized.includes("/node_modules/hast-") || normalized.includes("/node_modules/estree-") || normalized.includes("/node_modules/vfile") || normalized.includes("/node_modules/unist-") || normalized.includes("/node_modules/property-information/") || normalized.includes("/node_modules/space-separated-tokens/") || normalized.includes("/node_modules/comma-separated-tokens/") || normalized.includes("/node_modules/decode-named-character-reference/") || normalized.includes("/node_modules/character-entities") || normalized.includes("/node_modules/devlop/") || normalized.includes("/node_modules/trim-lines/") || normalized.includes("/node_modules/longest-streak/") || normalized.includes("/node_modules/ccount/") || normalized.includes("/node_modules/escape-string-regexp/") || normalized.includes("/node_modules/markdown-table/") || normalized.includes("/node_modules/zwitch/") || normalized.includes("/node_modules/html-url-attributes/") || normalized.includes("/node_modules/inline-style-parser/") || normalized.includes("/node_modules/style-to-js/") || normalized.includes("/node_modules/style-to-object/") || normalized.includes("/node_modules/is-plain-obj/") || normalized.includes("/node_modules/is-hexadecimal/") || normalized.includes("/node_modules/parse-entities/") || normalized.includes("/node_modules/stringify-entities/") || normalized.includes("/node_modules/character-reference-invalid/") || normalized.includes("/node_modules/entities/")) return "markdown"
  if (normalized.includes("/node_modules/lucide-react/")) return "icons"
  if (normalized.includes("/node_modules/@jboltai/")) return "tokui"
  return undefined
}
