export type JobRpcError = { name: string; message: string }

export type JobRpcMessage =
  | { kind: "call"; id: string; method: string; args: unknown[] }
  | { kind: "response"; id: string; ok: true; value?: unknown }
  | { kind: "response"; id: string; ok: false; error: JobRpcError }
  | { kind: "notify"; method: string; args: unknown[] }
