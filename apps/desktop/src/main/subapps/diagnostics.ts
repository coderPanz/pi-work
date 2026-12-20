import { appendFile, mkdir, readFile } from "node:fs/promises"
import path from "node:path"

import type { SubappAppCallSource } from "@pi/shared-types"

export type SubappDiagnosticKind = "sdk" | "jobs"
export type SubappDiagnosticEvent = { at: number; installationId: string; [key: string]: unknown }

/** 只读取 Host 已脱敏审计日志；不提供 package 数据、Blob、请求 body 或 Secret 查询能力。 */
export class SubappDiagnostics {
  readonly #root: string
  constructor(dataRoot: string) { this.#root = path.join(path.resolve(dataRoot), "subapps", "audit") }

  /** 调用来源由 App RPC 显式给出，审计不再从调用方推断。 */
  async recordAppCall(input: { installationId: string; source: SubappAppCallSource; callerInstallationId?: string; requestId: string; method: string; operation: string; durationMs: number; code?: string }): Promise<void> {
    try {
      await mkdir(this.#root, { recursive: true })
      const entry = { at: Date.now(), outcome: input.code === undefined ? "allowed" : input.code === "denied" ? "denied" : "failed", ...input }
      await appendFile(path.join(this.#root, "sdk.jsonl"), `${JSON.stringify(entry)}\n`, "utf8")
    } catch (error) { console.error("[subapp] 应用调用审计写入失败", error) }
  }

  async list(input: { kind: SubappDiagnosticKind; installationId?: string; limit?: number }): Promise<readonly SubappDiagnosticEvent[]> {
    const limit = Math.min(Math.max(input.limit ?? 100, 1), 500)
    const file = path.join(this.#root, `${input.kind}.jsonl`)
    const lines = await readFile(file, "utf8").then(value => value.trim().split("\n").filter(Boolean)).catch(error => ((error as NodeJS.ErrnoException).code === "ENOENT" ? [] : Promise.reject(error)))
    const values = lines.flatMap(line => { try { const value = JSON.parse(line) as SubappDiagnosticEvent; return typeof value.at === "number" && typeof value.installationId === "string" ? [value] : [] } catch { return [] } })
    return values.filter(value => input.installationId === undefined || value.installationId === input.installationId).slice(-limit).reverse()
  }
}
