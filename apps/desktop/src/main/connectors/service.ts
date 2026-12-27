import { HOST_CONNECTOR_CONSUMER, type ConnectorAuditRecord, type ConnectorDefinition, type ConnectorGrant, type ConnectorInvokeResult, type SubappInstallation } from "@pi/shared-types"

import { invokeLocalCli } from "./runtime.ts"
import { ConnectorError, ConnectorStore, validateConnectorDefinition } from "./store.ts"

export class ConnectorService {
  readonly store: ConnectorStore
  readonly #listeners = new Set<() => void>()
  #queue: Promise<void> = Promise.resolve()

  constructor(dataRoot: string) { this.store = new ConnectorStore(dataRoot) }

  async #serial<T>(operation: () => Promise<T>): Promise<T> {
    const previous = this.#queue
    let release!: () => void
    this.#queue = new Promise<void>(resolve => { release = resolve })
    await previous
    try { return await operation() } finally { release() }
  }

  onChange(listener: () => void): () => void {
    this.#listeners.add(listener)
    return () => { this.#listeners.delete(listener) }
  }

  #changed(): void {
    for (const listener of this.#listeners) { try { listener() } catch { /* 单个监听器失败不影响主流程。 */ } }
  }

  async list(): Promise<readonly ConnectorDefinition[]> { return await this.store.list() }

  async prepare(value: unknown): Promise<ConnectorDefinition> {
    return await this.#serial(async () => {
      const existing = await this.store.list()
      const raw = typeof value === "object" && value !== null && !Array.isArray(value) ? value as Record<string, unknown> : {}
      const id = typeof raw["id"] === "string" && raw["id"].length > 0 ? raw["id"] : this.#draftId(existing)
      if (existing.some(connector => connector.id === id && connector.status !== "draft")) throw new ConnectorError("already_exists", "该连接器 ID 已存在。")
      const parsed = validateConnectorDefinition({ ...raw, id, status: "draft", createdAt: existing.find(item => item.id === id)?.createdAt ?? Date.now(), updatedAt: Date.now() })
      const next = existing.filter(connector => connector.id !== parsed.id).concat(parsed)
      await this.store.saveAll(next)
      this.#changed()
      return parsed
    })
  }

  async confirm(connectorId: string): Promise<ConnectorDefinition> {
    return await this.#serial(async () => {
      const connectors = await this.store.list()
      const current = connectors.find(item => item.id === connectorId)
      if (current === undefined) throw new ConnectorError("not_found", "连接器不存在。")
      const confirmed = validateConnectorDefinition({ ...current, status: "active", updatedAt: Date.now() })
      await this.store.saveAll(connectors.map(item => item.id === connectorId ? confirmed : item))
      this.#changed()
      return confirmed
    })
  }

  async setEnabled(connectorId: string, enabled: boolean): Promise<ConnectorDefinition> {
    return await this.#serial(async () => {
      const connectors = await this.store.list()
      const current = connectors.find(item => item.id === connectorId)
      if (current === undefined) throw new ConnectorError("not_found", "连接器不存在。")
      if (current.status === "draft") throw new ConnectorError("not_confirmed", "草稿连接器需要先确认创建。")
      const updated = validateConnectorDefinition({ ...current, status: enabled ? "active" : "disabled", updatedAt: Date.now() })
      await this.store.saveAll(connectors.map(item => item.id === connectorId ? updated : item))
      this.#changed()
      return updated
    })
  }

  async remove(connectorId: string): Promise<void> {
    await this.#serial(async () => {
      const connectors = await this.store.list()
      if (!connectors.some(item => item.id === connectorId)) throw new ConnectorError("not_found", "连接器不存在。")
      await this.store.saveAll(connectors.filter(item => item.id !== connectorId))
      const grants = await this.store.listGrants()
      await this.store.saveGrants(grants.filter(grant => grant.connectorId !== connectorId))
      this.#changed()
    })
  }

  async grants(): Promise<readonly ConnectorGrant[]> { return await this.store.listGrants() }

  async setGrant(grant: ConnectorGrant): Promise<readonly ConnectorGrant[]> {
    return await this.#serial(async () => {
      const connector = await this.store.get(grant.connectorId)
      if (connector === undefined) throw new ConnectorError("not_found", "连接器不存在。")
      const validNames = new Set(connector.tools.map(tool => tool.name))
      if (!Array.isArray(grant.tools) || grant.tools.some(tool => !validNames.has(tool))) throw new ConnectorError("invalid_grant", "授权包含连接器未声明的工具。")
      const grants = await this.store.listGrants()
      const next = grants.filter(item => !(item.installationId === grant.installationId && item.connectorId === grant.connectorId))
      if (grant.tools.length > 0) next.push({ installationId: grant.installationId, connectorId: grant.connectorId, tools: [...new Set(grant.tools)] })
      await this.store.saveGrants(next)
      this.#changed()
      return next
    })
  }

  async audit(limit?: number): Promise<readonly ConnectorAuditRecord[]> { return await this.store.audit(limit) }

  async test(connectorId: string, toolName: string, input: unknown): Promise<ConnectorInvokeResult> {
    return await this.#invoke({ connectorId, toolName, input }, { kind: "test" })
  }

  async invoke(input: {
    installation?: SubappInstallation
    host?: boolean
    connectorId: string
    toolName: string
    input: unknown
    signal?: AbortSignal
  }): Promise<ConnectorInvokeResult> {
    const consumer = input.host === true
      ? { kind: "host" as const }
      : input.installation === undefined
        ? { kind: "test" as const }
        : { kind: "installation" as const, installation: input.installation }
    return await this.#invoke(input, consumer)
  }

  async #invoke(input: {
    connectorId: string
    toolName: string
    input: unknown
    signal?: AbortSignal
  }, consumer: { kind: "test" } | { kind: "host" } | { kind: "installation"; installation: SubappInstallation }): Promise<ConnectorInvokeResult> {
    const startedAt = Date.now()
    const connector = await this.store.get(input.connectorId)
    const auditInstallationId = consumer.kind === "host" ? HOST_CONNECTOR_CONSUMER : consumer.kind === "installation" ? consumer.installation.installationId : undefined
    const auditFailure = async (outcome: "denied" | "failed"): Promise<void> => {
      await this.store.appendAudit({ at: Date.now(), connectorId: input.connectorId, toolName: input.toolName, ...(auditInstallationId === undefined ? {} : { installationId: auditInstallationId }), outcome, durationMs: Date.now() - startedAt })
    }
    if (connector === undefined || connector.status !== "active") {
      await auditFailure("denied")
      throw new ConnectorError("not_found", "连接器不存在或未启用。")
    }
    const tool = connector.tools.find(item => item.name === input.toolName)
    if (tool === undefined) {
      await auditFailure("denied")
      throw new ConnectorError("tool_not_found", "连接器未声明该工具。")
    }
    if (consumer.kind === "installation") {
      const installation = consumer.installation
      if (!installation.grant.capabilities.includes("connectors.use")) {
        await auditFailure("denied")
        throw new ConnectorError("denied", "当前应用未获 connectors.use 能力。")
      }
      const grant = (await this.store.listGrants()).find(item => item.installationId === installation.installationId && item.connectorId === connector.id)
      if (grant === undefined || !grant.tools.includes(tool.name)) {
        await auditFailure("denied")
        throw new ConnectorError("denied", "当前应用未获该连接器工具授权。")
      }
    } else if (consumer.kind === "host") {
      const grant = (await this.store.listGrants()).find(item => item.installationId === HOST_CONNECTOR_CONSUMER && item.connectorId === connector.id)
      if (grant === undefined || !grant.tools.includes(tool.name)) {
        await auditFailure("denied")
        throw new ConnectorError("denied", "WorkPi 宿主未获该连接器工具授权。")
      }
    }
    try {
      const result = await invokeLocalCli({ connector, tool, args: input.input, ...(input.signal === undefined ? {} : { signal: input.signal }) })
      await this.store.appendAudit({ at: Date.now(), connectorId: connector.id, toolName: tool.name, ...(auditInstallationId === undefined ? {} : { installationId: auditInstallationId }), outcome: result.exitCode === 0 ? "allowed" : "failed", durationMs: Date.now() - startedAt, exitCode: result.exitCode })
      return result
    } catch (error) {
      await auditFailure("failed")
      throw error
    }
  }

  #draftId(existing: readonly ConnectorDefinition[]): string {
    let index = existing.length + 1
    while (existing.some(item => item.id === `connector-${index}`)) index += 1
    return `connector-${index}`
  }
}
