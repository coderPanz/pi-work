/** 模型输出仍按不可信内容处理：不启用原始 HTML；这里只定义排版。 */
import Markdown from "react-markdown"
import remarkGfm from "remark-gfm"
import { Children, createContext, useContext } from "react"
import type { ReactNode } from "react"
import type { Components, Options } from "react-markdown"

import { openFenceAtEnd, rehypeCodeHighlight } from "../lib/codeHighlight.ts"
import { rehypeStreamReveal } from "../lib/streamReveal.ts"
import type { StreamReveal } from "../lib/streamReveal.ts"
import { CodeBlock } from "./CodeBlock.tsx"
import { Icon } from "./Icon.tsx"

/**
 * 组件表放在模块级：react-markdown 把每个函数当成 React 元素类型，
 * 每次渲染新建匿名函数等于换类型，整棵 Markdown 子树会被卸载重建——
 * 那会让流式进场的动画在每个 token 到来时从头重播。
 */
type RehypePlugins = NonNullable<Options["rehypePlugins"]>
type MarkdownNode = { type?: string; value?: string; children?: MarkdownNode[]; data?: { hProperties?: Record<string, unknown> } }
type HastNode = { properties?: { className?: unknown } }

const SourceListContext = createContext(false)

const COMPONENTS: Components = {
  p: ({ children }) => isSourceHeading(children)
    ? <p className="pi-markdown-source-heading"><Icon name="attachment" className="size-3.5" /><span>{children}</span></p>
    : <p className="whitespace-pre-wrap">{children}</p>,
  a: ({ children, href }) => <a className="pi-markdown-link" href={href} target="_blank" rel="noreferrer">{children}</a>,
  ul: ({ children, node }) => {
    const sourceList = hasClass(node, "pi-markdown-source-list")
    return <SourceListContext.Provider value={sourceList}>
      <ul className={sourceList ? "pi-markdown-source-list" : "list-disc space-y-1 pl-5 marker:text-secondary"}>{children}</ul>
    </SourceListContext.Provider>
  },
  li: ({ children }) => {
    const sourceList = useContext(SourceListContext)
    return sourceList ? <li><Icon name="globe" className="size-3.5 shrink-0" /><span className="min-w-0">{children}</span></li> : <li>{children}</li>
  },
  ol: ({ children }) => <ol className="list-decimal space-y-1 pl-5 marker:text-secondary">{children}</ol>,
  code: ({ children, className }) => <code className={className}>{children}</code>,
  // 语言标签由高亮插件写到 `pre` 的 `data-lang` 上，外壳只负责显示与复制
  pre: ({ children, node }) => <CodeBlock language={languageOf(node)}>{children}</CodeBlock>,
  table: ({ children }) => (
    <div className="my-4 overflow-x-auto rounded-xl border border-divider">
      <table className="w-full border-collapse text-left text-[13px] leading-6">{children}</table>
    </div>
  ),
  th: ({ children }) => <th className="border-b border-divider bg-subtle px-3 py-2 font-semibold text-secondary">{children}</th>,
  td: ({ children }) => <td className="border-b border-divider px-3 py-2 align-top">{children}</td>,
}

function isSourceHeading(children: ReactNode): boolean {
  const text = Children.toArray(children).filter((child): child is string => typeof child === "string").join("").trim()
  return /^(?:来源|参考来源|资料来源|sources?)[:：]?$/i.test(text)
}

function hasClass(node: unknown, name: string): boolean {
  const className = (node as HastNode | undefined)?.properties?.className
  return Array.isArray(className) ? className.includes(name) : className === name
}

/** 标记“来源：”紧接着的 Markdown 列表，以便仅对引用列表使用轻量的链接样式。 */
function remarkSourceList() {
  return (tree: MarkdownNode) => {
    const nodes = tree.children ?? []
    for (let index = 0; index < nodes.length - 1; index += 1) {
      const heading = nodes[index]
      const list = nodes[index + 1]
      const text = heading?.children?.filter(child => child.type === "text").map(child => child.value ?? "").join("").trim() ?? ""
      if (!/^(?:来源|参考来源|资料来源|sources?)[:：]?$/i.test(text) || list?.type !== "list") continue
      list.data = { ...list.data, hProperties: { ...list.data?.hProperties, className: "pi-markdown-source-list" } }
    }
  }
}

/**
 * `reveal` 只给流式回答用：带上它，新到的词走「由外向内收束」的进场动画；
 * 历史消息不带，渲染与以前完全一致。
 */
export function MarkdownText({ text, reveal }: { readonly text: string; readonly reveal?: StreamReveal }) {
  // 先高亮、再逐词进场：进场插件会跳过 code/pre 子树，两者不打架
  const rehypePlugins: RehypePlugins = [[rehypeCodeHighlight, { openFence: openFenceAtEnd(text) }]]
  if (reveal !== undefined) rehypePlugins.push([rehypeStreamReveal, reveal])

  return (
    <div className="pi-markdown min-w-0 text-[15px] leading-6 break-words text-primary">
      <Markdown
        remarkPlugins={[remarkGfm, remarkSourceList]}
        rehypePlugins={rehypePlugins}
        components={COMPONENTS}
      >
        {text}
      </Markdown>
    </div>
  )
}

/** `pre` 上的 `data-lang`；没有就是没写语言标签的代码块。 */
function languageOf(node: unknown): string | undefined {
  const properties = (node as { properties?: Record<string, unknown> } | undefined)?.properties
  const value = properties?.["data-lang"]
  return typeof value === "string" && value !== "" ? value : undefined
}
