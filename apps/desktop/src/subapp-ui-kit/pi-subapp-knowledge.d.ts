/** SubApp 公共 SDK 类型声明：宿主知识库能力（通用宿主能力，不属于具体 SubApp 业务）。 */

type ImageMimeType = "image/png" | "image/jpeg" | "image/gif" | "image/webp"
type ChatImage = { readonly type: "image"; readonly data: string; readonly mimeType: ImageMimeType }

type KnowledgeItem = {
  readonly kind: "source" | "wiki" | "document"
  readonly id: string
  readonly title: string
  readonly stale: boolean
  readonly updatedAt?: string
  readonly folderId?: string
}

type KnowledgeSearchItem = KnowledgeItem & { readonly line: number; readonly excerpt: string }

type KnowledgeCitation = {
  readonly sourceId: string
  readonly hash: string
  readonly title: string
  readonly path: string
  readonly startLine?: number
  readonly endLine?: number
}

type KnowledgeRelated = {
  readonly kind: "wiki" | "document"
  readonly id: string
  readonly title: string
  readonly stale: boolean
  readonly direction: "outgoing" | "incoming" | "both"
}

type KnowledgeDocument = KnowledgeItem & {
  readonly content: string
  readonly revision?: string
  readonly sourcePath?: string
  readonly hash?: string
  readonly citations: readonly KnowledgeCitation[]
  readonly related?: readonly KnowledgeRelated[]
  readonly relatedTruncated?: boolean
}

type KnowledgeFolder = { readonly id: string; readonly name: string }

type KnowledgeCard = {
  readonly id: string
  readonly title: string
  readonly summary: string
  readonly updatedAt: string
  readonly stale: boolean
  readonly target: { readonly kind: "document" | "source"; readonly id: string; readonly hash?: string }
}

type KnowledgeOrganizeJob = {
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

type KnowledgeOrganizerUsage = { readonly day: string; readonly calls: number; readonly tokens: number; readonly unknown: number }

interface SubappKnowledgeReadInput {
  kind: "source" | "wiki" | "document"
  id: string
  hash?: string
}

interface SubappKnowledgeDocumentInput {
  id?: string
  revision?: string
  title: string
  content: string
  folderId?: string | null
}

interface SubappKnowledgeOrganizerState {
  enabled: boolean
  onDemand: boolean
  jobs: readonly KnowledgeOrganizeJob[]
  modelId?: string
  dailyTokenLimit: number
  usage: KnowledgeOrganizerUsage
}

interface SubappKnowledgeClient {
  list(offset?: number): Promise<{ items: readonly KnowledgeItem[]; nextOffset: number | null }>
  cards(offset?: number): Promise<{ cards: readonly KnowledgeCard[]; nextOffset: number | null }>
  search(query: string): Promise<{ results: readonly KnowledgeSearchItem[]; truncated: boolean }>
  read(request: SubappKnowledgeReadInput): Promise<KnowledgeDocument>
  saveDocument(input: SubappKnowledgeDocumentInput): Promise<KnowledgeDocument>
  deleteDocument(id: string, revision: string): Promise<void>
  folders(): Promise<{ folders: readonly KnowledgeFolder[] }>
  createFolder(name: string): Promise<KnowledgeFolder>
  saveImage(image: ChatImage): Promise<{ path: string }>
  readImage(path: string): Promise<{ image: ChatImage }>
  organizer: {
    list(): Promise<SubappKnowledgeOrganizerState>
    enable(enabled: boolean): Promise<void>
    onDemand(enabled: boolean): Promise<void>
    configure(modelId: string | undefined, dailyTokenLimit: number): Promise<void>
    enqueue(id: string): Promise<void>
    apply(id: string): Promise<void>
    dismiss(id: string): Promise<void>
  }
}

interface PiSubappSdk {
  knowledge: SubappKnowledgeClient
}
