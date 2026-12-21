export type EventBusRpcMessage =
  | { kind: "call"; id: string; method: string; args: unknown[] }
  | { kind: "response"; id: string; ok: true; value?: unknown }
  | { kind: "response"; id: string; ok: false; error: { name: string; message: string } }
  | { kind: "notify"; method: string; args: unknown[] }
