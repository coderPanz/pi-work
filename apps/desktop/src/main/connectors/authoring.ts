import type { JsonValue } from "@earendil-works/chord"
import { defineExtension, defineTool, type Extension, type ToolRegistration } from "@earendil-works/pi-durable"
import { Type } from "typebox"

import type { ConnectorService } from "./service.ts"

/** 连接器创建 Agent 的专用工具与场景提示；复用宿主主 Harness，不新建 Agent Runtime。 */
export function createConnectorAuthoringExtension(service: ConnectorService): Extension<ToolRegistration> {
  return defineExtension({
    name: "connector-authoring",
    sections: [{
      key: "connector_authoring",
      render: () => [
        "当用户要求创建连接器、接入本地 CLI 或外部工具时，你负责先把需求整理成可审阅的连接器草稿。",
        "工作流程：",
        "1. 先确认目标程序是否已安装；需要时使用现有本机命令工具查看 --help / --version，理解真实命令和参数。",
        "2. 不要暴露整个 CLI；只声明业务需要的明确工具，每个工具必须有清晰描述、JSON Schema 参数、read/write 权限和 argv 参数模板。",
        "3. 参数模板使用 {{字段名}} 占位符，不经 shell；不要在模板里写 bash -c 或拼接任意命令。",
        "4. 调用 prepare_connector 创建草稿；草稿只保存不启用，用户需要在连接器页面确认后才会生效。",
        "5. 向用户说明连接器工具、读写权限、参数限制和使用范围，不要声称已经授权给某个 SubApp。",
        "示例需求：我在本地安装了 yach-cli，我的研发周报 SubApp 需要调用 yach-cli 的能力，通过知音楼保存周报，帮我创建这个连接器。",
        "对于 yach-cli，应只开放明确工具（例如搜索文档、读取文档、查询日程、读取周报草稿、保存周报草稿），不要提供通用任意命令执行工具。",
      ].join("\n"),
    }],
    tools: [defineTool({
      name: "prepare_connector",
      description: "校验并保存一个本地 CLI 连接器草稿。草稿不会立即启用，用户需要在连接器页面确认后才能调用。",
      parameters: Type.Object({
        definition: Type.Any({ description: "连接器定义：{ id, name, description, runtime: 'local-cli', executable, tools: [{ name, description, parameters, effect, args, timeoutMs?, maxResultBytes? }] }" }),
      }),
      replay: "unsafe",
      executionMode: "sequential",
      async execute({ definition }) {
        try {
          const saved = await service.prepare(definition)
          return {
            output: [{ type: "text" as const, text: `已创建连接器草稿「${saved.name}」（${saved.id}），包含 ${saved.tools.length} 个工具。请在连接器页面核对权限后确认启用。` }],
            structuredOutput: JSON.parse(JSON.stringify({ ok: true, connector: saved })) as JsonValue,
          }
        } catch (error) {
          return { isError: true, output: [{ type: "text" as const, text: error instanceof Error ? error.message : "连接器草稿创建失败。" }] }
        }
      },
    })],
  })
}
