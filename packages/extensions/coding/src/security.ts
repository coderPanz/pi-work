import type { Context } from "@earendil-works/chord"
import type { DocumentReader, ToolHookCall } from "@earendil-works/pi-durable"
import { AppSecurityPolicyDoc } from "@pi/shared-docs"
import { matchSecurityRule, type SecurityRule } from "@pi/shared-types"

export type SecurityPolicy = {
  rules: SecurityRule[]
  disabledTools: string[]
}

export async function securityPolicyOf(reader: DocumentReader, context: Context): Promise<SecurityPolicy> {
  const doc = await reader.snapshot(AppSecurityPolicyDoc, context).catch(() => undefined)
  return {
    rules: Array.isArray(doc?.rules) ? doc.rules : [],
    disabledTools: Array.isArray(doc?.disabledTools) ? doc.disabledTools : [],
  }
}

export type SecurityMatch = { rule: SecurityRule; kind: string; target: string }

function stringsOf(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : []
}

export function securityMatchForCall(policy: SecurityPolicy, call: ToolHookCall, cwd: string): SecurityMatch | undefined {
  const args = call.arguments
  const fileTargets: { target: string; operation: "read" | "write" | "delete" }[] = []
  const addFile = (raw: unknown, operation: "read" | "write" | "delete"): void => {
    if (typeof raw !== "string" || raw.trim() === "") return
    const target = raw.startsWith("/") ? raw : `${cwd.replace(/\/$/, "")}/${raw}`
    fileTargets.push({ target, operation })
  }
  if (call.name === "read" || call.name === "list_dir" || call.name === "grep" || call.name === "glob") {
    addFile(typeof args["path"] === "string" ? args["path"] : ".", "read")
  } else if (call.name === "write" || call.name === "edit") {
    addFile(args["path"], "write")
  } else if (call.name === "apply_patch" && Array.isArray(args["patches"])) {
    for (const patch of args["patches"]) {
      if (typeof patch === "object" && patch !== null && !Array.isArray(patch)) addFile((patch as Record<string, unknown>)["path"], "write")
    }
  } else if (call.name === "git_commit") {
    for (const raw of stringsOf(args["paths"])) addFile(raw, "write")
  } else if (call.name === "delete_file") {
    addFile(args["path"], "delete")
  }

  // 规则顺序即优先级；tool / command / file 中第一条命中生效。
  for (const rule of policy.rules) {
    if (rule.kind === "tool" && matchSecurityRule([rule], "tool", call.name) !== undefined) {
      return { rule, kind: "tool", target: call.name }
    }
    if (rule.kind === "command" && call.name === "bash" && typeof args["command"] === "string") {
      if (matchSecurityRule([rule], "command", args["command"]) !== undefined) return { rule, kind: "command", target: args["command"] }
    }
    if (rule.kind === "file") {
      for (const item of fileTargets) {
        if (matchSecurityRule([rule], "file", item.target, item.operation) !== undefined) return { rule, kind: "file", target: item.target }
      }
    }
  }
  return undefined
}


