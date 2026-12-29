import type { Context } from "@earendil-works/chord"
import type { ConversationId, DocumentReader } from "@earendil-works/pi-durable"
import { resolveWorkspace } from "@pi/shared-docs"
import type { WorkspaceGrant } from "@pi/shared-types"

import { permissionModeOf } from "./permission.ts"

export type PathAccess = {
  readonly workspace: string
  readonly allowOutside: boolean
  readonly grants: readonly WorkspaceGrant[]
  readonly operation: "read" | "write" | "delete"
}

export async function pathAccessOf(
  reader: DocumentReader,
  conversationId: ConversationId,
  context: Context,
  fallbackWorkspace: string,
  operation: PathAccess["operation"],
): Promise<PathAccess> {
  const [mode, resolved] = await Promise.all([
    permissionModeOf(reader, conversationId, context),
    resolveWorkspace(reader, conversationId, context, fallbackWorkspace),
  ])
  return { workspace: resolved.root, allowOutside: mode === "full", grants: resolved.grants, operation }
}
