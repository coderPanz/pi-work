import { useEffect, useMemo, useState } from "react"
import Markdown, { defaultUrlTransform, type Components } from "react-markdown"
import { imageDataUrl, knowledgeImagePath, knowledgeImageReference } from "@pi/shared-types"
import remarkGfm from "remark-gfm"
import { invoke } from "../ipc.ts"
import { openFenceAtEnd, rehypeCodeHighlight } from "../lib/codeHighlight.ts"
import { CodeBlock } from "./CodeBlock.tsx"

function KnowledgeImage({ src, alt, onPreview }: { readonly src?: string; readonly alt?: string; readonly onPreview: (url: string) => void }) {
  const [url, setUrl] = useState<string>()
  const [failed, setFailed] = useState(false)
  useEffect(() => {
    let active = true
    setUrl(undefined); setFailed(false)
    const reference = src === undefined ? undefined : knowledgeImageReference(src)
    if (reference === undefined) { setFailed(true); return }
    void invoke("knowledge.readImage", { path: knowledgeImagePath(reference.digest, reference.mimeType) }).then(result => { if (active) setUrl(imageDataUrl(result.image)) }).catch(() => { if (active) setFailed(true) })
    return () => { active = false }
  }, [src])
  if (failed) return <span className="knowledge-image-error">图片无法加载{alt ? `：${alt}` : ""}</span>
  if (url === undefined) return <span className="knowledge-image-loading">正在加载图片…</span>
  const width = src === undefined ? undefined : knowledgeImageReference(src)?.width
  return <button type="button" className="knowledge-image-open" aria-label={`预览图片${alt ? `：${alt}` : ""}`} onClick={() => onPreview(url)}><img src={url} alt={alt || "文档图片"} style={width === undefined ? undefined : { width }} className="knowledge-document-image" /></button>
}

const components: Components = {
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

export function KnowledgeMarkdown({ content, onPreview, onOpenWiki }: { readonly content: string; readonly onPreview: (url: string) => void; readonly onOpenWiki?: (id: string) => void }) {
  const renderComponents = useMemo<Components>(() => ({ ...components, img: ({ src, alt }) => <KnowledgeImage src={src} alt={alt} onPreview={onPreview} />, a: ({ children, href }) => {
    const match = /^wiki\/([a-f0-9]{32})$/.exec(href ?? "")
    if (match !== null && onOpenWiki !== undefined) return <a href={href} className="underline underline-offset-2" onClick={event => { event.preventDefault(); onOpenWiki(match[1]!) }}>{children}</a>
    return <a href={href} className="underline underline-offset-2">{children}</a>
  } }), [onPreview, onOpenWiki])
  return <div className="pi-markdown min-w-0 break-words text-[14px] leading-6 text-primary"><Markdown urlTransform={value => knowledgeImageReference(value) === undefined ? defaultUrlTransform(value) : value} remarkPlugins={[remarkGfm]} rehypePlugins={[[rehypeCodeHighlight, { openFence: openFenceAtEnd(content) }]]} skipHtml components={renderComponents}>{content}</Markdown></div>
}
