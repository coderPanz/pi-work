import type { ConnectorDefinition } from "@pi/shared-types"

import type { SubappHostOperation, SubappHostOperations } from "../subapps/host-operations.ts"

import type { ConnectorService } from "./service.ts"
import { ConnectorError } from "./store.ts"

export function createConnectorHostOperations(service: ConnectorService): SubappHostOperations {
  const listOperation: SubappHostOperation = {
    async handle({ installation }): Promise<unknown> {
      if (!installation.grant.capabilities.includes("connectors.use")) throw new ConnectorError("denied", "当前应用未获 connectors.use 能力。")
      const connectors = await service.list()
      const grants = await service.grants()
      return connectors.filter(item => item.status === "active").flatMap((connector): readonly ConnectorDefinition[] => {
        const grant = grants.find(entry => entry.installationId === installation.installationId && entry.connectorId === connector.id)
        if (grant === undefined) return []
        const tools = connector.tools.filter(tool => grant.tools.includes(tool.name))
        return tools.length === 0 ? [] : [{ ...connector, tools }]
      })
    },
  }
  const invokeOperation: SubappHostOperation = {
    async handle({ installation, payload, signal }): Promise<unknown> {
      const connectorId = payload["connectorId"]
      const toolName = payload["toolName"]
      if (typeof connectorId !== "string" || typeof toolName !== "string") throw new ConnectorError("invalid_arguments", "连接器调用参数无效。")
      return await service.invoke({ installation, connectorId, toolName, input: payload["input"], ...(signal === undefined ? {} : { signal }) })
    },
  }
  return { "connectors.list": listOperation, "connectors.invoke": invokeOperation }
}
