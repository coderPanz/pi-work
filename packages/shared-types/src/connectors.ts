/** 宿主级连接器：统一管理外部 CLI / 工具，并向 SubApp 和宿主 Agent 暴露受控工具。 */

/** 连接器授予宿主主 Agent 时使用的内置 consumer 标识。 */
export const HOST_CONNECTOR_CONSUMER = "host" as const

export interface ConnectorToolDefinition {
  readonly name: string
  readonly description: string
  readonly parameters: Record<string, unknown>
  readonly effect: "read" | "write"
  readonly args: readonly string[]
  readonly timeoutMs?: number
  readonly maxResultBytes?: number
}

export interface ConnectorDefinition {
  readonly id: string
  readonly name: string
  readonly description: string
  readonly runtime: "local-cli"
  readonly executable: string
  readonly icon?: string
  readonly tools: readonly ConnectorToolDefinition[]
  readonly status: "draft" | "active" | "disabled"
  readonly createdAt: number
  readonly updatedAt: number
}

export interface ConnectorGrant {
  readonly installationId: string
  readonly connectorId: string
  readonly tools: readonly string[]
}

export interface ConnectorAuditRecord {
  readonly at: number
  readonly connectorId: string
  readonly toolName: string
  readonly installationId?: string
  readonly outcome: "allowed" | "denied" | "failed"
  readonly durationMs?: number
  readonly exitCode?: number
}

export interface ConnectorInvokeResult {
  readonly exitCode: number
  readonly stdout: string
  readonly stderr: string
  readonly json?: unknown
}

export type ConnectorIpcMap = {
  "connectors.list": { readonly request: Record<string, never>; readonly response: readonly ConnectorDefinition[] }
  "connectors.prepare": { readonly request: ConnectorDefinition; readonly response: ConnectorDefinition }
  "connectors.confirm": { readonly request: { readonly connectorId: string }; readonly response: ConnectorDefinition }
  "connectors.setEnabled": { readonly request: { readonly connectorId: string; readonly enabled: boolean }; readonly response: ConnectorDefinition }
  "connectors.remove": { readonly request: { readonly connectorId: string }; readonly response: Record<string, never> }
  "connectors.grants": { readonly request: Record<string, never>; readonly response: readonly ConnectorGrant[] }
  "connectors.grant": { readonly request: ConnectorGrant; readonly response: readonly ConnectorGrant[] }
  "connectors.audit": { readonly request: { readonly limit?: number }; readonly response: readonly ConnectorAuditRecord[] }
  "connectors.test": { readonly request: { readonly connectorId: string; readonly toolName: string; readonly input: unknown }; readonly response: ConnectorInvokeResult }
  "connectors.createSession": { readonly request: Record<string, never>; readonly response: { readonly conversationId: number } }
}
