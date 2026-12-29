/** 安全审计日志：JSONL 持久化，只记录元数据，不记录文件正文或密钥。 */
import { randomUUID } from "node:crypto"
import { appendFile, mkdir, readFile, rename, rm, writeFile } from "node:fs/promises"
import path from "node:path"

import type { SecurityAuditEntry } from "@pi/shared-types"

export type SecurityAuditInput = Omit<SecurityAuditEntry, "id" | "at">

export class SecurityAuditLog {
  readonly #file: string
  #queue: Promise<void> = Promise.resolve()

  constructor(file: string) {
    this.#file = file
  }

  append(input: SecurityAuditInput): Promise<void> {
    const entry: SecurityAuditEntry = { id: randomUUID(), at: Date.now(), ...input }
    const line = `${JSON.stringify(entry)}\n`
    this.#queue = this.#queue.then(async () => {
      await mkdir(path.dirname(this.#file), { recursive: true })
      await appendFile(this.#file, line, "utf8")
    }).catch(() => undefined)
    return this.#queue
  }

  async list(limit = 200, conversationId?: number): Promise<SecurityAuditEntry[]> {
    await this.#queue
    const entries = await this.#readAll()
    const filtered = conversationId === undefined ? entries : entries.filter(entry => entry.conversationId === conversationId)
    return filtered.slice(-Math.max(1, Math.min(limit, 500))).reverse()
  }

  async clear(conversationId?: number): Promise<void> {
    await this.#locked(async () => {
      if (conversationId === undefined) {
        await rm(this.#file, { force: true })
        return
      }
      const entries = (await this.#readAll()).filter(entry => entry.conversationId !== conversationId)
      if (entries.length === 0) {
        await rm(this.#file, { force: true })
        return
      }
      const temp = `${this.#file}.${randomUUID()}.tmp`
      await writeFile(temp, `${entries.map(entry => JSON.stringify(entry)).join("\n")}\n`, "utf8")
      await rename(temp, this.#file)
    })
  }

  /** 只保留最近 maxEntries 条，避免审计文件无限增长。 */
  async trim(maxEntries = 5000): Promise<void> {
    await this.#locked(async () => {
      const entries = await this.#readAll()
      if (entries.length <= maxEntries) return
      const kept = entries.slice(-maxEntries)
      const temp = `${this.#file}.${randomUUID()}.tmp`
      await writeFile(temp, `${kept.map(entry => JSON.stringify(entry)).join("\n")}\n`, "utf8")
      await rename(temp, this.#file)
    })
  }

  async #readAll(): Promise<SecurityAuditEntry[]> {
    const raw = await readFile(this.#file, "utf8").catch(() => "")
    const entries: SecurityAuditEntry[] = []
    for (const line of raw.split("\n")) {
      if (line.trim() === "") continue
      try {
        const value = JSON.parse(line) as SecurityAuditEntry
        if (typeof value === "object" && value !== null && typeof value.id === "string" && typeof value.at === "number") entries.push(value)
      } catch { /* 忽略损坏行。 */ }
    }
    return entries
  }

  async #locked<T>(operation: () => Promise<T>): Promise<T> {
    const previous = this.#queue
    let release!: () => void
    this.#queue = new Promise<void>(resolve => { release = resolve })
    await previous
    try { return await operation() } finally { release() }
  }
}
