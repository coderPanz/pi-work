export const KNOWLEDGE_STATUSES = ["verified", "proposed", "deprecated", "superseded"] as const
export type KnowledgeStatus = (typeof KNOWLEDGE_STATUSES)[number]

export const KNOWLEDGE_TYPES = ["project", "module", "standard", "experience", "adr", "workflow"] as const
export type KnowledgeType = (typeof KNOWLEDGE_TYPES)[number]

export const ADR_STATUSES = ["proposed", "accepted", "rejected", "deprecated", "superseded"] as const
export type AdrStatus = (typeof ADR_STATUSES)[number]

export type KnowledgeMeta = {
  readonly id: string
  readonly title: string
  readonly type: KnowledgeType
  readonly status: KnowledgeStatus
  readonly adr_status?: AdrStatus
  readonly source: readonly string[]
  readonly related_modules?: readonly string[]
  readonly related_files?: readonly string[]
  readonly created_at: string
  readonly updated_at: string
  readonly verified_at?: string
  readonly supersedes?: readonly string[]
  readonly superseded_by?: string
  readonly tags?: readonly string[]
}

export type KnowledgeDoc = {
  readonly meta: KnowledgeMeta
  readonly body: string
  /** 相对项目根目录的 POSIX 路径。 */
  readonly path: string
}

export type ModuleKind = "package" | "extension" | "app"

export type ModuleEntry = {
  readonly id: string
  readonly name: string
  readonly path: string
  readonly kind: ModuleKind
  readonly description?: string
}

export type Manifest = {
  readonly schema_version: 1
  readonly project: {
    readonly name: string
    readonly description?: string
  }
  readonly modules: readonly ModuleEntry[]
  readonly settings: {
    readonly stale_days: number
    readonly context_budget_chars: number
  }
}

export type ProjectScan = {
  readonly root: string
  readonly name: string
  readonly version?: string
  readonly description?: string
  readonly packageManager?: string
  readonly scripts: Readonly<Record<string, string>>
  readonly topLevel: readonly string[]
  readonly modules: readonly ModuleEntry[]
  readonly dependencies: readonly { readonly from: string; readonly to: string }[]
  readonly agentsFiles: readonly string[]
  readonly readmeTitle?: string
  readonly git: {
    readonly available: boolean
    readonly branch?: string
    readonly changedFiles: readonly string[]
    readonly lastCommits: readonly { readonly hash: string; readonly subject: string }[]
  }
  readonly scannedAt: string
}

export const SEVERITIES = ["error", "warning", "info"] as const
export type Severity = (typeof SEVERITIES)[number]

export type ValidationIssue = {
  readonly severity: Severity
  readonly code: string
  readonly path: string
  readonly message: string
  readonly evidence?: string
  readonly suggestion?: string
}

export type ValidationReport = {
  readonly ok: boolean
  readonly checked: number
  readonly errors: number
  readonly warnings: number
  readonly issues: readonly ValidationIssue[]
}

export type KnowledgeSummary = {
  readonly id: string
  readonly title: string
  readonly type: KnowledgeType
  readonly status: KnowledgeStatus
  readonly adr_status?: AdrStatus
  readonly path: string
  readonly related_modules: readonly string[]
  readonly updated_at: string
  readonly verified_at?: string
}

export type ContextDocument = {
  readonly id: string
  readonly title: string
  readonly type: KnowledgeType
  readonly status: KnowledgeStatus
  readonly path: string
  readonly reason: string
  readonly content: string
}

export type TaskContext = {
  readonly task: string
  readonly taskType: string
  readonly modules: readonly string[]
  readonly documents: readonly ContextDocument[]
  readonly truncated: boolean
  readonly budgetChars: number
  readonly usedChars: number
  readonly liveState: {
    readonly branch?: string
    readonly changedFiles: readonly string[]
    readonly lastCommits: readonly { readonly hash: string; readonly subject: string }[]
  }
  readonly text: string
}

export type KnowledgeProposal = {
  readonly id: string
  readonly title: string
  readonly createdAt: string
  readonly status: "pending" | "applied" | "rejected" | "rolled_back"
  readonly summary: string
  readonly changes: readonly {
    readonly path: string
    readonly action: "create" | "update" | "delete"
    readonly before?: string
    readonly after?: string
  }[]
}
