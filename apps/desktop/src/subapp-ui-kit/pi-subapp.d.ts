/**
 * SubApp 公共 SDK 类型声明（通用能力部分）。
 * 业务扩展能力请通过本地声明或扩展模块进行接口合并，不要把宿主内部源码类型引入 SubApp。
 */

type SubappRecordCondition =
  | { collection: string; key: string; exists: false }
  | { collection: string; key: string; exists: true; value: unknown }

type SubappRecordMutation =
  | { type: "put"; collection: string; key: string; value: unknown }
  | { type: "delete"; collection: string; key: string }

type SubappConditionalBatchResult = { ok: true } | { ok: false; conflictIndex: number }

type SubappRecordTransactionResult =
  | { ok: true; results: readonly unknown[] }
  | { ok: false; conflictIndex: number }

type SubappEventTransactionResult = SubappRecordTransactionResult & { eventId?: string }

interface PiSubappSdk {
  supports(feature: string): boolean
  service: {
    handle<T = unknown>(method: string, handler: (input: T, context?: { isCancelled(): boolean; onCancel(listener: () => void): () => void }) => Promise<unknown> | unknown): void
    call<T = unknown>(method: string, input: unknown, options?: { signal?: AbortSignal; timeoutMs?: number; onProgress?: (snapshot: unknown) => void }): Promise<T>
  }
  system: {
    onLifecycle(listener: (event: { type: "shown" | "hidden" }) => void): () => void
    onTheme(listener: (theme: "light" | "dark") => void): () => void
    notify(title: string, body: string): Promise<void>
  }
  storage: {
    records: {
      get(collection: string, key: string): Promise<{ value: unknown } | null>
      put(collection: string, key: string, value: unknown): Promise<void>
      delete(collection: string, key: string): Promise<void>
      conditionalBatch(conditions: readonly SubappRecordCondition[], operations: readonly SubappRecordMutation[]): Promise<SubappConditionalBatchResult>
    }
  }
  events?: {
    transactionRecords(actions: readonly SubappRecordMutation[], topic: { name: string; apiVersion: number }, payload: unknown, conditions?: readonly SubappRecordCondition[], options?: { whenAuthorized?: boolean }): Promise<SubappEventTransactionResult>
  }
  browser: { open(url: string): Promise<void> }
  connectors?: {
    list(): Promise<readonly { id: string; name: string; description: string; tools: readonly { name: string; description: string; effect: "read" | "write" }[] }[]>
    invoke(connectorId: string, toolName: string, input: unknown, options?: { signal?: AbortSignal }): Promise<{ exitCode: number; stdout: string; stderr: string; json?: unknown }>
  }
  ai?: {
    models(): Promise<{ models: readonly { id: string; name: string; thinkingLevels?: readonly string[] }[]; modelId?: string }>
    session?: {
      open(input: { sessionKey: string; profile?: string; modelId?: string }): Promise<{ sessionId: string; sessionKey: string; profile: string; modelId?: string; thinkingLevel?: string; instructions?: string; context?: unknown; running: boolean }>
      get(sessionId: string): Promise<{ sessionId: string; sessionKey: string; profile: string; modelId?: string; thinkingLevel?: string; instructions?: string; context?: unknown; running: boolean }>
      configure(input: { sessionId: string; instructions?: string | null; context?: unknown; modelId?: string | null; thinkingLevel?: string | null }): Promise<{ sessionId: string; sessionKey: string; profile: string; modelId?: string; thinkingLevel?: string; instructions?: string; context?: unknown; running: boolean }>
      send(input: { sessionId: string; input: string; modelId?: string; projectBindingId?: string; toolContext?: unknown }): Promise<{ sessionId: string; output: string; textOutput?: string; modelId: string; chargedTokens: number; activity?: { readFiles: readonly string[]; writtenFiles: readonly string[]; gitChangedFiles: readonly string[] } }>
      abort(sessionId: string): Promise<void>
      history(sessionId: string, limit?: number): Promise<{ sessionId: string; messages: readonly { id: string; role: "user" | "assistant"; content: string }[] }>
      close(sessionId: string): Promise<void>
      subscribe(sessionId: string, listener: (event: { sessionId: string; type: "run.started" | "run.aborted" } | { sessionId: string; type: "progress"; snapshot: unknown } | { sessionId: string; type: "run.completed"; result: unknown } | { sessionId: string; type: "run.failed"; message: string }) => void): () => void
    }
  }
  tools?: {
    handle(name: string, handler: (args: unknown, context?: { runId?: string; sessionName?: string; profile?: string; conversationId?: string; toolContext?: unknown }) => unknown): void
  }
}

declare const piSubapp: PiSubappSdk
interface Window { piSubapp: PiSubappSdk }
