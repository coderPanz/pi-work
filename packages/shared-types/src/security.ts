/** 安全中心规则与审计的共享类型和纯匹配逻辑。 */
import type { SecurityAction, SecurityRule, SecurityRuleKind } from "./domain.ts"

export type SecurityRuleInput = {
  id: string
  kind: SecurityRuleKind
  pattern: string
  action: SecurityAction
  read?: boolean
  write?: boolean
  delete?: boolean
}

function globRegex(pattern: string): RegExp {
  let source = ""
  for (const char of pattern) {
    if (char === "*") source += ".*"
    else if (char === "?") source += "."
    else source += char.replace(/[.+^${}()|[\]\\]/g, "\\$&")
  }
  return new RegExp(`^${source}$`, "i")
}

function matches(kind: SecurityRuleKind, pattern: string, target: string): boolean {
  const trimmed = pattern.trim()
  if (trimmed === "") return false
  if (trimmed.includes("*") || trimmed.includes("?")) return globRegex(trimmed).test(target)
  if (kind === "command") return target.trim().startsWith(trimmed)
  if (kind === "network") {
    if (/^https?:\/\//i.test(trimmed)) return target.toLowerCase().startsWith(trimmed.toLowerCase())
    try {
      const host = new URL(target).hostname.toLowerCase()
      const domain = trimmed.toLowerCase().replace(/^\./, "")
      return host === domain || host.endsWith(`.${domain}`)
    } catch { return target.toLowerCase().includes(trimmed.toLowerCase()) }
  }
  if (kind === "file") {
    const normalized = trimmed.replace(/[\\/]+$/, "")
    return target === normalized || target.startsWith(`${normalized}/`) || target.endsWith(trimmed)
  }
  return target === trimmed
}

export function matchSecurityRule(
  rules: readonly SecurityRule[],
  kind: SecurityRuleKind,
  target: string,
  operation?: "read" | "write" | "delete",
): SecurityRule | undefined {
  for (const rule of rules) {
    if (rule.kind !== kind) continue
    if (kind === "file" && operation !== undefined) {
      if (operation === "read" && rule.read !== true) continue
      if (operation === "write" && rule.write !== true) continue
      if (operation === "delete" && rule.delete !== true) continue
    }
    if (matches(kind, rule.pattern, target)) return rule
  }
  return undefined
}

/** 输出侧敏感内容脱敏：只处理高置信度密钥形态，避免误伤普通代码。 */
export function redactSensitiveText(input: string): string {
  return input
    .replace(/-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g, "[已脱敏私钥]")
    .replace(/\b(?:AKIA|ASIA)[A-Z0-9]{16}\b/g, "[已脱敏密钥]")
    .replace(/\bgh[pousr]_[A-Za-z0-9]{20,}\b/g, "[已脱敏令牌]")
    .replace(/\bsk-(?:ant-|proj-)?[A-Za-z0-9_-]{20,}\b/g, "[已脱敏密钥]")
}
