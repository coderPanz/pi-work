import type { ConnectorGrant } from "@pi/shared-types"

import type { ConnectorService } from "./service.ts"

export type ConnectorChannel = "connectors.list" | "connectors.prepare" | "connectors.confirm" | "connectors.setEnabled" | "connectors.remove" | "connectors.grants" | "connectors.grant" | "connectors.audit" | "connectors.test"

export async function handleConnectorChannel(service: ConnectorService, channel: ConnectorChannel, request: unknown): Promise<unknown> {
  if (channel === "connectors.list") return await service.list()
  if (channel === "connectors.prepare") return await service.prepare(request)
  if (channel === "connectors.confirm") {
    const id = (request as { connectorId?: unknown })?.connectorId
    if (typeof id !== "string") throw new Error("连接器 ID 无效。")
    return await service.confirm(id)
  }
  if (channel === "connectors.setEnabled") {
    const value = request as { connectorId?: unknown; enabled?: unknown }
    if (typeof value?.connectorId !== "string" || typeof value?.enabled !== "boolean") throw new Error("连接器参数无效。")
    return await service.setEnabled(value.connectorId, value.enabled)
  }
  if (channel === "connectors.remove") {
    const id = (request as { connectorId?: unknown })?.connectorId
    if (typeof id !== "string") throw new Error("连接器 ID 无效。")
    await service.remove(id)
    return {}
  }
  if (channel === "connectors.grants") return await service.grants()
  if (channel === "connectors.grant") {
    const grant = request as ConnectorGrant
    if (typeof grant?.installationId !== "string" || typeof grant?.connectorId !== "string" || !Array.isArray(grant?.tools)) throw new Error("连接器授权参数无效。")
    return await service.setGrant(grant)
  }
  if (channel === "connectors.audit") {
    const limit = (request as { limit?: unknown })?.limit
    return await service.audit(typeof limit === "number" ? limit : undefined)
  }
  const value = request as { connectorId?: unknown; toolName?: unknown; input?: unknown }
  if (typeof value?.connectorId !== "string" || typeof value?.toolName !== "string") throw new Error("连接器测试参数无效。")
  return await service.test(value.connectorId, value.toolName, value.input)
}
