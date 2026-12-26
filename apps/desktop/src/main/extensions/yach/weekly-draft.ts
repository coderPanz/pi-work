import { RESOURCE_LIMITS } from "@pi/shared-types"
import type { SubappWeeklyDraft, SubappWeeklyDraftAttachment } from "@pi/shared-types"

import { SubappPackageError } from "../../subapps/package-store.ts"

const legacyWeeklyDraftFields = ["work", "results", "next", "risks"] as const
const weeklyDraftSections = ["completed", "plan", "userThinking", "experience", "reflection", "notes"] as const
const maxWeeklyDraftBytes = RESOURCE_LIMITS.subapp.weeklyDraftBytes

function readWeeklyDraftContent<Key extends string>(value: unknown, keys: readonly Key[]): Record<Key, string> {
  if (typeof value !== "object" || value === null || Array.isArray(value))
    throw new SubappPackageError("周报草稿参数无效。")
  const input = value as Record<string, unknown>
  return Object.fromEntries(keys.map(key => {
    const content = input[key]
    if (typeof content !== "string" || content.length > maxWeeklyDraftBytes || content.includes("\0"))
      throw new SubappPackageError("周报草稿格式无效或内容过长。")
    return [key, content.trim()]
  })) as Record<Key, string>
}

function checkWeeklyDraftSize(content: readonly string[], hasAttachments = false): void {
  const bytes = content.reduce((total, section) => total + Buffer.byteLength(section, "utf8"), 0)
  if (bytes === 0 && !hasAttachments) throw new SubappPackageError("请填写周报内容或添加附件。")
  if (bytes > maxWeeklyDraftBytes) throw new SubappPackageError("周报正文总大小须不超过 48 KiB。")
}

function readWeeklyDraftAttachments(value: unknown): SubappWeeklyDraftAttachment[] {
  if (!Array.isArray(value) || value.length > RESOURCE_LIMITS.subapp.weeklyMaxAttachments) throw new SubappPackageError("周报最多可添加 10 个附件。")
  return value.map(item => {
    if (typeof item !== "object" || item === null || Array.isArray(item)) throw new SubappPackageError("周报附件格式无效。")
    const { name, url } = item as Record<string, unknown>
    if (typeof name !== "string" || name.trim() === "" || name.length > RESOURCE_LIMITS.subapp.weeklyAttachmentNameChars || [...name].some(character => character.charCodeAt(0) < 32))
      throw new SubappPackageError("周报附件名称无效。")
    if (typeof url !== "string" || url.length > RESOURCE_LIMITS.subapp.weeklyAttachmentUrlChars) throw new SubappPackageError("周报附件链接无效。")
    const address = URL.parse(url)
    if (address === null || !["http:", "https:"].includes(address.protocol) || address.username || address.password || address.href.length > RESOURCE_LIMITS.subapp.weeklyAttachmentUrlChars)
      throw new SubappPackageError("周报附件须使用有效的 HTTP 或 HTTPS 链接。")
    return { name: name.trim(), url: address.href }
  })
}

export function parseWeeklyDraft(value: unknown): SubappWeeklyDraft {
  if (typeof value !== "object" || value === null || Array.isArray(value))
    throw new SubappPackageError("周报草稿参数无效。")
  const input = value as Record<string, unknown>
  if (typeof input["weekStart"] !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(input["weekStart"]))
    throw new SubappPackageError("周报周期无效。")
  const weekStart = input["weekStart"]
  if (Object.hasOwn(input, "sections")) {
    const sections = readWeeklyDraftContent(input["sections"], weeklyDraftSections)
    const attachments = readWeeklyDraftAttachments(input["attachments"])
    checkWeeklyDraftSize(Object.values(sections), attachments.length > 0)
    return { weekStart, sections, attachments }
  }
  const content = readWeeklyDraftContent(input, legacyWeeklyDraftFields)
  checkWeeklyDraftSize(Object.values(content))
  return { weekStart, ...content }
}
