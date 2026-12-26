import { cp, mkdir, rm, stat } from "node:fs/promises"
import path from "node:path"
import { fileURLToPath } from "node:url"

export const DASHBOARD_PACKAGE_ID = "project-intelligence-dashboard"

/** 随 Core 包分发的 Dashboard SubApp 源码目录。 */
export const dashboardSourceDirectory = (): string => fileURLToPath(new URL("../../project-intelligence-dashboard/", import.meta.url))

export type DashboardInstallResult = {
  readonly source: string
  readonly target: string
  readonly workspace: string
  readonly nextSteps: readonly string[]
}

/** 仅把 Dashboard 源码复制到工作区 subapps/ 下，供宿主构建与本地安装；不做全局安装或分发。 */
export async function installDashboard(workspaceInput: string, options: { readonly force?: boolean } = {}): Promise<DashboardInstallResult> {
  const workspace = path.resolve(workspaceInput)
  const source = dashboardSourceDirectory()
  try {
    const info = await stat(source)
    if (!info.isDirectory()) throw new Error("Dashboard 源码目录无效。")
  } catch {
    throw new Error(`未找到 Dashboard 源码目录：${source}`)
  }
  const subapps = path.join(workspace, "subapps")
  const target = path.join(subapps, DASHBOARD_PACKAGE_ID)
  await mkdir(subapps, { recursive: true })
  const exists = await stat(target).then(() => true).catch(() => false)
  if (exists && options.force !== true) {
    throw new Error(`目标已存在：${target}。如需覆盖请加 --force。`)
  }
  if (exists) await rm(target, { recursive: true, force: true })
  await cp(source, target, { recursive: true })
  return {
    source,
    target,
    workspace,
    nextSteps: [
      "在桌面应用工作区中通过应用工坊或 Agent 的 prepare_subapp_install 构建并安装 subapps/project-intelligence-dashboard。",
      "安装时授予 workspace.project capability，用于绑定项目目录并读写 .project-intelligence 知识库。",
    ],
  }
}
