import { defineTool } from "@earendil-works/pi-durable"
import type { ExecutionEnv } from "@earendil-works/pi-durable/env"
import { Type } from "typebox"

import type { PathGuard } from "../guard.ts"
import { toolError } from "../results.ts"
import { pathAccessOf } from "../workspace.ts"

export function createDeleteFileTool(options: {
  readonly guard: PathGuard
  readonly workspace: string
  readonly trash: (conversationId: number, absolutePath: string) => Promise<{ readonly trashPath: string }>
}) {
  return defineTool({
    name: "delete_file",
    description: "删除工作区或已授权目录中的文件/目录：移入应用回收站，可恢复，不做永久删除。",
    parameters: Type.Object({ path: Type.String({ description: "要删除的文件或目录路径。" }) }),
    replay: "unsafe",
    executionMode: "sequential",
    async execute(args, api, context) {
      const env: ExecutionEnv | undefined = api.env
      if (env === undefined) return toolError("no_environment", "没有可用的执行环境。")
      const access = await pathAccessOf(api, api.conversationId, context, options.workspace, "delete")
      const verdict = await options.guard(args.path, env, context, access)
      if (!verdict.ok) return toolError("path_outside_workspace", verdict.reason)
      try {
        const result = await options.trash(api.conversationId, verdict.absolute)
        return { output: [{ type: "text" as const, text: `已移入回收站，可恢复：${result.trashPath}` }] }
      } catch (error) {
        return toolError("write_failed", error instanceof Error ? error.message : "删除失败。")
      }
    },
  })
}
