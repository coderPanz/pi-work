import type { SubappInstallation, SubappWeeklyDraft } from "@pi/shared-types"

import type { SubappHostOperations } from "../../subapps/host-operations.ts"
import type { SubappInstallationStore } from "../../subapps/installation-store.ts"
import { SubappPackageError } from "../../subapps/package-store.ts"
import { parseWeeklyDraft } from "./weekly-draft.ts"

export { YachConnector, createYachExtension, type YachStatus } from "./connector.ts"

export const YACH_WEEKLY_DRAFT_SAVE_OPERATION = "yach.weeklyDraft.save"

/** 可选宿主扩展示例：知音楼周报草稿保存；平台核心只按 operation 名称调用注入的处理器。 */
export function createYachHostOperations(input: {
  installations: SubappInstallationStore
  saveWeeklyDraft: (draft: SubappWeeklyDraft, signal?: AbortSignal) => Promise<void>
  guards: {
    isHostUsable: () => boolean
    isPlatformClosing: () => boolean
    isInstallationBusy: (installationId: string) => boolean
    isUiVisible: (installationId: string) => boolean
  }
}): SubappHostOperations {
  const operation = {
    async handle({ installation, source, payload, signal }: { installation: SubappInstallation; source: "ui" | "service"; payload: Record<string, unknown>; signal?: AbortSignal }): Promise<unknown> {
      if (source !== "ui" || !installation.grant.capabilities.includes(YACH_WEEKLY_DRAFT_SAVE_OPERATION))
        throw new SubappPackageError("当前页面未获周报草稿保存权限。")
      const draft = parseWeeklyDraft(payload["draft"])
      const stillValid = (): boolean => signal?.aborted !== true && input.guards.isHostUsable() && !input.guards.isPlatformClosing() && !input.guards.isInstallationBusy(installation.installationId)
      const authorized = async (): Promise<boolean> => {
        if (!stillValid() || !input.guards.isUiVisible(installation.installationId)) return false
        const current = await input.installations.get(installation.installationId)
        return stillValid() && current?.state === "ready" && current.upgrade === undefined && current.packageHash === installation.packageHash && current.grant.capabilities.includes(YACH_WEEKLY_DRAFT_SAVE_OPERATION)
      }
      try {
        if (!await authorized()) return { ok: false, message: "请在当前可见且已授权的子应用中保存草稿。" }
        signal?.throwIfAborted()
        await input.saveWeeklyDraft(draft, signal)
        return { ok: true }
      } catch (error) {
        return { ok: false, message: error instanceof Error ? error.message : "周报草稿保存失败，请重试。" }
      }
    },
    isFailure: (result: unknown): boolean => typeof result === "object" && result !== null && (result as { ok?: unknown }).ok === false,
  }
  return { [YACH_WEEKLY_DRAFT_SAVE_OPERATION]: operation }
}
