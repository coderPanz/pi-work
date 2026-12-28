/**
 * UI 异常态的展示
 */

export type IpcErrorCode =
  /** 参数错误 */
  | "INVALID_ARGUMENT"
  /** （会话、条目、文档）not found */
  | "NOT_FOUND"
  /** 会话正忙 */
  | "BUSY"
  /** session 错误 */
  | "SESSION_FAILED"
  /** 未知错误 */
  | "UNKNOWN"

export type IpcErrorPayload = {
  readonly code: IpcErrorCode
  readonly message: string
}

/** 主进程内部的错误类型；发给界面前会压成 `IpcErrorPayload`。 */
export class IpcError extends Error {
  readonly code: IpcErrorCode

  constructor(code: IpcErrorCode, message: string) {
    super(message)
    this.name = "IpcError"
    this.code = code
  }

  toPayload(): IpcErrorPayload {
    return { code: this.code, message: this.message }
  }
}

/**
 * 任意异常类型转为 UI 渲染类型
 */
export function toIpcErrorPayload(error: unknown): IpcErrorPayload {
  if (error instanceof IpcError) return error.toPayload()
  const message = error instanceof Error ? error.message : String(error)
  if (error instanceof Error && error.name === "UserError") {
    return { code: "INVALID_ARGUMENT", message }
  }
  if (error instanceof Error && error.name === "SessionFailed") {
    return { code: "SESSION_FAILED", message }
  }
  return { code: "UNKNOWN", message }
}

const stripRemoteErrorPrefix = (raw: string): string => {
  let text = raw.trim()
  while (true) {
    const next = text
      .replace(/^Error invoking remote method '[^']+':\s*/i, "")
      .replace(/^Error:\s*/i, "")
      .trim()
    if (next === text) return text
    text = next
  }
}

type ProviderPayload = {
  readonly status?: string
  readonly message: string
  readonly code: string
  readonly type: string
}

const parseProviderPayload = (text: string): ProviderPayload | undefined => {
  const jsonStart = text.indexOf("{")
  const head = jsonStart >= 0 ? text.slice(0, jsonStart) : text
  const status = /(?:^|\s)(\d{3})(?:\s|[:：])*$/.exec(head)?.[1] ?? /^HTTP\s+(\d{3})\b/i.exec(head)?.[1]
  if (jsonStart < 0) return undefined
  try {
    const parsed: unknown = JSON.parse(text.slice(jsonStart))
    if (typeof parsed !== "object" || parsed === null) return undefined
    const record = parsed as Record<string, unknown>
    const error = typeof record["error"] === "object" && record["error"] !== null ? record["error"] as Record<string, unknown> : record
    const message = typeof error["message"] === "string" ? error["message"].trim() : ""
    const code = typeof error["code"] === "string" ? error["code"] : ""
    const type = typeof error["type"] === "string" ? error["type"] : ""
    return { ...(status === undefined ? {} : { status }), message, code, type }
  } catch {
    return { ...(status === undefined ? {} : { status }), message: "", code: "", type: "" }
  }
}

const truncateMessage = (value: string, max = 180): string => {
  const chars = [...value]
  return chars.length <= max ? value : `${chars.slice(0, max).join("")}…`
}

const providerHints: ReadonlyArray<readonly [RegExp, string]> = [
  [/insufficient_quota|quota[\s_-]*(?:exceed|exhaust|used)|配额|额度已用尽/i, "当前模型的可用配额已用尽，请切换到其他模型（例如非 max 模型），或联系管理员提高配额。"],
  [/invalid[\s_-]*api[\s_-]*key|unauthor|authentication|\b401\b|鉴权失败|凭据无效/i, "模型凭据无效或已过期，请在宿主模型设置中检查 API Key 后重试。"],
  [/rate[\s_-]*limit|too many requests|\b429\b|请求过于频繁/i, "模型请求过于频繁，请稍后重试。"],
  [/context[\s_-]*(?:length|window)|maximum context|too many tokens|上下文.*(?:超|长度)/i, "当前对话内容超过模型上下文长度，请新建会话或压缩上下文后重试。"],
  [/model.*(?:not (?:found|available|exist)|unsupported)|unknown model|no such model|模型.*不可用/i, "当前所选模型不可用，请在模型选择中切换其他模型。"],
  [/timeout|timed out|fetch failed|failed to fetch|network|econn|enotfound|socket hang up|网络异常/i, "模型请求超时或网络异常，请检查网络后重试。"],
]

/** 把 IPC / 模型网关返回的原始错误压成用户能看懂的一句话。 */
export function userFacingErrorMessage(error: unknown, fallback = "AI 请求失败，请稍后重试。"): string {
  const raw = error instanceof Error ? error.message : typeof error === "string" ? error : ""
  const cleaned = stripRemoteErrorPrefix(raw)
  if (cleaned === "") return fallback
  if (/Subapp AI 并发 run|已有运行中的请求/i.test(cleaned) || cleaned.includes("ai_quota_exceeded") && /并发|运行中/i.test(cleaned))
    return "当前应用已有 AI 请求正在处理中，请稍后重试。"
  if (/Subapp AI run 超过时长配额/i.test(cleaned)) return "当前应用的 AI 请求超过时长限制，请稍后重试。"
  const payload = parseProviderPayload(cleaned)
  if (payload !== undefined) {
    const haystack = `${payload.code} ${payload.type} ${payload.message}`
    for (const [pattern, hint] of providerHints) if (pattern.test(haystack)) return hint
    if (payload.message !== "") return `模型服务返回错误${payload.status === undefined ? "" : `（HTTP ${payload.status}）`}：${truncateMessage(payload.message, 160)}`
    return `模型服务返回错误${payload.status === undefined ? "" : `（HTTP ${payload.status}）`}，请稍后重试或切换模型。`
  }
  for (const [pattern, hint] of providerHints) if (pattern.test(cleaned)) return hint
  const normalized = cleaned
    .replace(/^Subapp AI 模型(?:调用失败|未产生回答)[：:]\s*/, "")
    .replace(/<[^>]+>/g, "")
    .replace(/\s+/g, " ")
    .trim()
  return normalized === "" ? fallback : truncateMessage(normalized)
}
