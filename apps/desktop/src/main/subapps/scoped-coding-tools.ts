import type { SubappCapabilityName } from "@pi/shared-types"

import type { SubappAiProfile } from "./ai-session-manager.ts"

export type ScopedCodingTool = "workspace.read" | "workspace.write" | "workspace.patch" | "workspace.manage" | "command.run" | "project.git" | "project.command" | "network.fetch" | "host.read" | "host.write" | "host.shell"

/**
 * Harness tool snapshot 按 profile 和非网络能力的最终 grant 计算，不导入宿主默认 coding registry。
 * 返回可注册 Host proxy 的权限上限；实际接入的工具还取决于生产 Broker 的可用能力。
 */
export const scopedCodingTools = (profile: SubappAiProfile, grant: readonly SubappCapabilityName[]): readonly ScopedCodingTool[] => {
  const allowed = new Set(grant)
  const tools: ScopedCodingTool[] = []
  if (profile !== "analysis" && allowed.has("workspace.read")) tools.push("workspace.read")
  if ((profile === "coding-workspace" || profile === "coding-git" || profile === "coding-networked" || profile === "automation") && allowed.has("workspace.write")) tools.push("workspace.write", "workspace.patch", "workspace.manage")
  if ((profile === "coding-git" || profile === "coding-networked" || profile === "automation") && allowed.has("command.run")) tools.push("command.run")
  if (profile !== "analysis" && allowed.has("workspace.project")) {
    tools.push("project.git")
    if (profile !== "coding-readonly") tools.push("project.command")
  }
  if (profile === "coding-networked" || profile === "automation") tools.push("network.fetch")
  // 产品决策：SubApp 安装后默认继承主应用本机文件/命令权限，所有 profile 都保留 host.read/write/shell；
  // profile 只用于收窄工作区读写、项目命令与网络工具集合。
  tools.push("host.read", "host.write", "host.shell")
  return tools
}
