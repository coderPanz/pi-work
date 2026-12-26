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
    models(): Promise<{ models: readonly { id: string; name: string }[]; modelId?: string }>
    run(sessionName: string, profile: string, prompt: string, options?: { outputSchema?: Record<string, unknown>; modelId?: string; projectBindingId?: string; conversationId?: string; toolContext?: unknown }): Promise<{ output: string }>
  }
  tools?: {
    handle(name: string, handler: (args: unknown, context?: { runId?: string; sessionName?: string; profile?: string; conversationId?: string; toolContext?: unknown }) => unknown): void
  }
}

declare const piSubapp: PiSubappSdk
interface Window { piSubapp: PiSubappSdk }
