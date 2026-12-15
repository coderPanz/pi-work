import type { ImageMimeType } from "./images.ts"

const IMAGE_EXTENSIONS: Readonly<Record<string, ImageMimeType>> = {
  png: "image/png", jpg: "image/jpeg", gif: "image/gif", webp: "image/webp",
}

/** 文档使用相对路径引用知识库附件，禁止任意路径和远程图片。 */
export function knowledgeImageReference(value: string): { digest: string; mimeType: ImageMimeType; width?: number } | undefined {
  const match = /^\.\.\/assets\/([a-f0-9]{64})\.(png|jpg|gif|webp)(?:#width=([1-9][0-9]{0,3}))?$/.exec(value)
  if (match === null) return undefined
  const width = match[3] === undefined ? undefined : Number(match[3])
  if (width !== undefined && width > 4096) return undefined
  return { digest: match[1]!, mimeType: IMAGE_EXTENSIONS[match[2]!]!, ...(width === undefined ? {} : { width }) }
}

export function knowledgeImagePath(digest: string, mimeType: ImageMimeType): string {
  const extension = Object.keys(IMAGE_EXTENSIONS).find(key => IMAGE_EXTENSIONS[key] === mimeType)
  if (!/^[a-f0-9]{64}$/.test(digest) || extension === undefined) throw new Error("无效的图片引用。")
  return `../assets/${digest}.${extension}`
}

export type KnowledgeItem = {
  readonly kind: "source" | "wiki" | "document"
  readonly id: string
  readonly title: string
  readonly stale: boolean
  readonly updatedAt?: string
  readonly folderId?: string
}

export type KnowledgeSearchItem = KnowledgeItem & {
  readonly line: number
  readonly excerpt: string
}

export type KnowledgeCitation = {
  readonly sourceId: string
  readonly hash: string
  readonly title: string
  readonly path: string
  readonly startLine?: number
  readonly endLine?: number
}

export type KnowledgeDocument = KnowledgeItem & {
  readonly content: string
  readonly revision?: string
  readonly sourcePath?: string
  readonly hash?: string
  readonly citations: readonly KnowledgeCitation[]
  readonly related?: readonly KnowledgeRelated[]
  readonly relatedTruncated?: boolean
}

export type KnowledgeRelated = {
  readonly kind: "wiki" | "document"
  readonly id: string
  readonly title: string
  readonly stale: boolean
  readonly direction: "outgoing" | "incoming" | "both"
}

export type KnowledgeFolder = { readonly id: string; readonly name: string }

export type KnowledgeCard = {
  readonly id: string
  readonly title: string
  readonly summary: string
  readonly updatedAt: string
  readonly stale: boolean
  readonly target: { readonly kind: "document" | "source"; readonly id: string; readonly hash?: string }
}

export type KnowledgeOrganizeJob = {
  readonly documentId: string
  readonly documentTitle: string
  readonly revision: string
  readonly status: "queued" | "running" | "ready" | "failed" | "applied" | "dismissed"
  readonly updatedAt: string
  readonly model?: string
  readonly wikiId?: string
  readonly error?: string
  readonly processedParts?: number
  readonly totalParts?: number
  readonly proposal?: { readonly title: string; readonly content: string; readonly cardSummary?: string; readonly related?: readonly { readonly id: string; readonly title: string }[] }
}

/** The daily limit is a soft stop based only on provider-reported usage. */
export type KnowledgeOrganizerUsage = { readonly day: string; readonly calls: number; readonly tokens: number; readonly unknown: number }
