// 渲染进程构建配置。main / preload 由 build/build.ts 用 esbuild 单独构建：
//   main  → ESM（Electron ≥28 支持 ESM 主进程）
//   preload → CJS（sandbox: true 下 preload 不支持 ESM）
import { fileURLToPath } from "node:url"
import tailwindcss from "@tailwindcss/vite"
import react from "@vitejs/plugin-react"
import { defineConfig } from "vite"

import { manualChunks } from "./build/manual-chunks.ts"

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
        manualChunks,
      },
    },
  },
})
