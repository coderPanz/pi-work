import type { SubappInstallation, ViewSnapshot } from "@pi/shared-types"

import type { QueuedItem, ToolSlot } from "../docs.ts"
import { conversationTimeline, groupTimelineProcesses } from "./conversationTimeline.ts"
import type { DisplayTimelineItem } from "./conversationTimeline.ts"
import { subappProgress } from "./subappProgress.ts"

export type ConversationViewInput = {
  readonly snapshot: ViewSnapshot | undefined
  readonly tools: readonly ToolSlot[]
  readonly running: boolean
  readonly queued: readonly QueuedItem[]
  /** 会话内有失败提示时不再是空会话。 */
  readonly hasNotice: boolean
  readonly installations: readonly SubappInstallation[] | undefined
  readonly installCandidateId: string | null
}

export type ConversationView = {
  readonly progress: ReturnType<typeof subappProgress>
  readonly timeline: readonly DisplayTimelineItem[]
  /** 已提交内容、实时内容、排队与失败提示都没有：首页欢迎区据此与输入区一起居中。 */
  readonly empty: boolean
}

/** 欢迎区在输入区之上，跨分支复用同一份判断，不靠渲染后再同步状态。 */
export function conversationView(input: ConversationViewInput): ConversationView {
  const progress = subappProgress(input.snapshot, input.tools, input.running, input.installations, input.installCandidateId)
  const timeline = groupTimelineProcesses(conversationTimeline(input.snapshot, input.tools, progress.hiddenEntries, progress.hiddenCalls))
  return {
    progress,
    timeline,
    empty: timeline.length === 0 && !input.running && input.queued.length === 0 && !input.hasNotice,
  }
}
