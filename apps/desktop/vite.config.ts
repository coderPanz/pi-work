// 渲染进程构建配置。main / preload 由 build/build.ts 用 esbuild 单独构建：
//   main  → ESM（Electron ≥28 支持 ESM 主进程）
//   preload → CJS（sandbox: true 下 preload 不支持 ESM）
import { fileURLToPath } from "node:url"
import tailwindcss from "@tailwindcss/vite"
import react from "@vitejs/plugin-react"
import { defineConfig } from "vite"

const here = (relative: string) => fileURLToPath(new URL(relative, import.meta.url))

export default defineConfig({
  root: here("./src/renderer"),
  base: "./",
  resolve: {
    alias: {
      // 主窗口复用共享能力池的编辑器入口；运行时行为与 SubApp 加载的宿主产物一致。
      "@workpi/capability-editor/v1": here("./src/capabilities/editor.ts"),
    },
  },
  plugins: [react(), tailwindcss()],
  server: {
    port: 5173,
    strictPort: true,
  },
  build: {
    outDir: here("./dist/renderer"),
    emptyOutDir: true,
    sourcemap: true,
    rollupOptions: {
      output: {
        // 把首屏同步依赖里体积最大的语法高亮、编辑器与 Markdown 链路拆成独立缓存块，
        // 避免主 chunk 长期膨胀到 1.7 MB；界面行为不变，按加载顺序按需解析。
        manualChunks(id) {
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
        },
      },
    },
  },
})
