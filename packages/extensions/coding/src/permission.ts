import type { Context } from "@earendil-works/chord"
import type { ConversationId, DocumentReader } from "@earendil-works/pi-durable"
import { AppApprovalModeDoc, AppPermissionModeDoc } from "@pi/shared-docs"
import { normalizePermissionMode, type PermissionMode } from "@pi/shared-types"

/** 读取会话权限模式；新文档缺省时兼容旧的 app.approval-mode。 */
export async function permissionModeOf(reader: DocumentReader, conversationId: ConversationId, context: Context): Promise<PermissionMode> {
  const current = await reader.snapshot(AppPermissionModeDoc, conversationId, context).catch(() => undefined)
  if (current !== undefined) return normalizePermissionMode(current.mode)
  const legacy = await reader.snapshot(AppApprovalModeDoc, conversationId, context).catch(() => undefined)
  return normalizePermissionMode(legacy?.mode)
}
