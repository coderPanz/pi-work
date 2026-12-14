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
}

export type KnowledgeFolder = { readonly id: string; readonly name: string }
