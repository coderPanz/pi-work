import Markdown, { type Components } from "react-markdown"
import remarkGfm from "remark-gfm"
import { openFenceAtEnd, rehypeCodeHighlight } from "../lib/codeHighlight.ts"
import { CodeBlock } from "./CodeBlock.tsx"

const components: Components = {
  img: () => null,
  ul: ({ children }) => <ul className="list-disc space-y-1 pl-5">{children}</ul>,
  ol: ({ children }) => <ol className="list-decimal space-y-1 pl-5">{children}</ol>,
  pre: ({ children, node }) => {
    const value = node?.properties?.["data-lang"]
    return <CodeBlock language={typeof value === "string" ? value : undefined}>{children}</CodeBlock>
  },
  table: ({ children }) => <div className="my-4 overflow-x-auto"><table className="w-full border-collapse text-left text-[13px]">{children}</table></div>,
  th: ({ children }) => <th className="border border-divider bg-subtle px-3 py-2 font-semibold">{children}</th>,
  td: ({ children }) => <td className="border border-divider px-3 py-2 align-top">{children}</td>,
  a: ({ children, href }) => <a href={href} className="underline underline-offset-2">{children}</a>,
}

export function KnowledgeMarkdown({ content }: { readonly content: string }) {
  return <div className="pi-markdown min-w-0 break-words text-[14px] leading-6 text-primary"><Markdown remarkPlugins={[remarkGfm]} rehypePlugins={[[rehypeCodeHighlight, { openFence: openFenceAtEnd(content) }]]} skipHtml components={components}>{content}</Markdown></div>
}
