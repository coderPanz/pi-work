/** 工作区解析：合并会话配置、任务目录与工作区级目录授权。 */
import path from "node:path"

import type { Context } from "@earendil-works/chord"
import type { ConversationId, DocumentReader } from "@earendil-works/pi-durable"
import type { WorkspaceGrant, WorkspaceTrust } from "@pi/shared-types"

import { AppWorkspaceConfigDoc } from "./workspace-config.ts"
import { AppWorkspaceGrantsDoc } from "./workspace-grants.ts"

export type ResolvedWorkspace = {
  readonly root: string
  readonly kind: "task" | "project" | "legacy"
  readonly trust: WorkspaceTrust
  readonly grants: readonly WorkspaceGrant[]
  readonly hasConfig: boolean
}

export const taskWorkspacePath = (legacyWorkspace: string, conversationId: ConversationId): string =>
  path.join(path.resolve(legacyWorkspace), "tasks", String(conversationId))

export function normalizeWorkspaceGrants(value: unknown): WorkspaceGrant[] {
  if (!Array.isArray(value)) return []
  return value.slice(0, 100).flatMap(item => {
    if (typeof item !== "object" || item === null || Array.isArray(item)) return []
    const record = item as Record<string, unknown>
    const rawPath = typeof record["path"] === "string" ? record["path"].trim() : ""
    if (rawPath === "" || !path.isAbsolute(rawPath)) return []
    const scope = record["scope"] === "workspace" ? "workspace" : "session"
    return [{
      path: path.resolve(rawPath),
      read: record["read"] === true,
      write: record["write"] === true,
      delete: record["delete"] === true,
      scope,
    }]
  })
}

export async function resolveWorkspace(
  reader: DocumentReader,
  conversationId: ConversationId,
  context: Context,
  legacyWorkspace: string,
): Promise<ResolvedWorkspace> {
  const legacy = path.resolve(legacyWorkspace)
  const config = await reader.snapshot(AppWorkspaceConfigDoc, conversationId, context).catch(() => undefined)
  const sessionGrants = normalizeWorkspaceGrants(config?.grants)
  let root: string
  let kind: ResolvedWorkspace["kind"]
  let trust: WorkspaceTrust
  if (config === undefined) {
    root = legacy
    kind = "legacy"
    trust = "trusted"
  } else if (config.root.trim() === "") {
    root = taskWorkspacePath(legacy, conversationId)
    kind = "task"
    trust = config.trust === "restricted" ? "restricted" : "trusted"
  } else {
    root = path.resolve(config.root)
    kind = root === legacy ? "legacy" : "project"
    trust = config.trust === "restricted" ? "restricted" : "trusted"
  }
  const workspaceDoc = config === undefined ? undefined : await reader.snapshot(AppWorkspaceGrantsDoc, context).catch(() => undefined)
  const workspaceGrants = normalizeWorkspaceGrants(workspaceDoc?.byRoot?.[root])
  // 任务工作区默认允许读写主工作区的 subapps 源码目录，避免修改/调试已安装 SubApp 时被隔离切断。
  const taskSubappsGrant: WorkspaceGrant[] = kind === "task"
    ? [{ path: path.join(legacy, "subapps"), read: true, write: true, delete: true, scope: "session", locked: true }]
    : []
  return { root, kind, trust, grants: [...sessionGrants, ...workspaceGrants, ...taskSubappsGrant], hasConfig: config !== undefined }
}
