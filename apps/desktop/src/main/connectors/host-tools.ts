import type { JsonValue } from "@earendil-works/chord"
import { defineExtension, defineTool, type Extension, type Registry, type ToolRegistration } from "@earendil-works/pi-durable"
import { HOST_CONNECTOR_CONSUMER, type ConnectorDefinition, type ConnectorToolDefinition } from "@pi/shared-types"
import { Type } from "typebox"

import { toToolSchema } from "../subapps/agent-tools.ts"
import type { ConnectorService } from "./service.ts"

/** 将已连接给 WorkPi 宿主的连接器工具动态注册为主 Agent 可发现的 Pi 扩展。 */
export class HostConnectorTools {
  #installed: Extension<ToolRegistration> | undefined
  #task: Promise<void> = Promise.resolve()
  #closed = false

  constructor(
    private readonly registry: Registry<ToolRegistration>,
    private readonly service: ConnectorService,
    private readonly confirmWrite?: (input: { connector: ConnectorDefinition; tool: ConnectorToolDefinition; args: unknown }) => Promise<boolean>,
  ) {
    this.service.onChange(() => { void this.refresh() })
  }

  refresh(): Promise<void> {
    this.#task = this.#task.then(async () => { await this.#refresh() }, async () => { await this.#refresh() })
    return this.#task
  }

  async #refresh(): Promise<void> {
    if (this.#closed) return
    const extension = await this.#build()
    if (this.#installed !== undefined) {
      this.registry.uninstall(this.#installed)
      this.#installed = undefined
    }
    if (extension !== undefined) {
      this.registry.install(extension)
      this.#installed = extension
    }
  }

  async #build(): Promise<Extension<ToolRegistration> | undefined> {
    const connectors = await this.service.list()
    const grants = await this.service.grants()
    const hostGrants = grants.filter(grant => grant.installationId === HOST_CONNECTOR_CONSUMER)
    const tools = connectors.filter(connector => connector.status === "active").flatMap(connector => {
      const grant = hostGrants.find(item => item.connectorId === connector.id)
      if (grant === undefined) return []
      return connector.tools.filter(tool => grant.tools.includes(tool.name)).map(tool => this.#tool(connector, tool))
    })
    return tools.length === 0 ? undefined : defineExtension({ name: "connectors-host", tools })
  }

  #tool(connector: ConnectorDefinition, tool: ConnectorToolDefinition): ToolRegistration {
    const parameters = toToolSchema(tool.parameters) ?? Type.Any()
    return defineTool({
      name: `connector.${connector.id}.${tool.name}`,
      description: `${connector.name}：${tool.description}`,
      parameters,
      structuredOutputSchema: Type.Any(),
      replay: "unsafe",
      executionMode: "sequential",
      execute: async (args, _api, context) => {
        try {
          if (tool.effect === "write" && this.confirmWrite !== undefined && !await this.confirmWrite({ connector, tool, args }))
            return { isError: true, output: [{ type: "text" as const, text: "用户拒绝了本次连接器写入。" }], structuredOutput: { ok: false, code: "denied", message: "用户拒绝了本次连接器写入。" } }
          const result = await this.service.invoke({ host: true, connectorId: connector.id, toolName: tool.name, input: args, signal: context.abortSignal })
          const value = result.json ?? { exitCode: result.exitCode, stdout: result.stdout, stderr: result.stderr }
          const structuredOutput = JSON.parse(JSON.stringify({ ok: result.exitCode === 0, result: value })) as JsonValue
          return { output: [{ type: "text" as const, text: JSON.stringify(value) }], structuredOutput }
        } catch (error) {
          const message = error instanceof Error ? error.message : "连接器调用失败。"
          return { isError: true, output: [{ type: "text" as const, text: message }], structuredOutput: JSON.parse(JSON.stringify({ ok: false, code: "failed", message })) as JsonValue }
        }
      },
    })
  }

  async close(): Promise<void> {
    this.#closed = true
    await this.#task.catch(() => undefined)
    if (this.#installed !== undefined) {
      this.registry.uninstall(this.#installed)
      this.#installed = undefined
    }
  }
}
