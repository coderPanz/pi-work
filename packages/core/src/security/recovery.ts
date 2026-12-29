/** 修改前备份、工作区快照与回收站：按会话保存可恢复副本，并执行保留策略。 */
import { randomUUID } from "node:crypto"
import { cp, mkdir, readFile, readdir, rename, rm, stat, writeFile } from "node:fs/promises"
import path from "node:path"

import { isSensitiveDotenvName, type RecoveryBackup, type RecoveryTrash, type RecoveryView } from "@pi/shared-types"

type Entry = RecoveryBackup | RecoveryTrash

/** 保留策略：普通备份/回收站最多 100 条、30 天；工作区快照最多 20 条、7 天。 */
const MAX_ENTRIES_PER_CONVERSATION = 100
const MAX_AGE_MS = 30 * 24 * 60 * 60 * 1000
const MAX_WORKSPACE_SNAPSHOTS = 20
const WORKSPACE_SNAPSHOT_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000
/** 工作区快照的限制，避免对超大目录做无界复制。 */
const SNAPSHOT_MAX_FILES = 20_000
const SNAPSHOT_MAX_BYTES = 1024 * 1024 * 1024
const SNAPSHOT_SKIP_DIRS = new Set(["node_modules", ".git", "dist", "build", ".next", "coverage", ".cache", "out", ".turbo"])

export class RecoveryStore {
  readonly #root: string
  #queue: Promise<void> = Promise.resolve()

  constructor(dataRoot: string) {
    this.#root = path.join(path.resolve(dataRoot), "recovery")
  }

  async backup(conversationId: number, files: readonly string[]): Promise<void> {
    for (const file of files) await this.#backupOne(conversationId, file)
    await this.#locked(async () => { await this.#prune("backups") })
  }

  /** 工作区快照：bash 可能修改未知文件时，在执行前保存一份完整可恢复副本。 */
  async backupWorkspace(conversationId: number, workspace: string): Promise<void> {
    await this.#locked(async () => {
      const root = path.resolve(workspace)
      const info = await stat(root).catch(() => undefined)
      if (info === undefined || !info.isDirectory()) return
      const id = randomUUID()
      const target = path.join(this.#root, "backups", String(conversationId), `${id}__workspace-${path.basename(root)}`)
      const temporary = `${target}.tmp`
      try {
        await mkdir(temporary, { recursive: true })
        let files = 0
        let bytes = 0
        let truncated = false
        const copyTree = async (dir: string, relative: string): Promise<void> => {
          if (truncated) return
          const entries = await readdir(dir, { withFileTypes: true })
          for (const entry of entries) {
            if (truncated) return
            if (entry.isSymbolicLink()) continue
            if (entry.isDirectory() && SNAPSHOT_SKIP_DIRS.has(entry.name)) continue
            if (entry.isFile() && isSensitiveDotenvName(entry.name)) continue
            const source = path.join(dir, entry.name)
            const rel = relative === "" ? entry.name : path.join(relative, entry.name)
            if (entry.isDirectory()) {
              await copyTree(source, rel)
              continue
            }
            if (!entry.isFile()) continue
            const fileInfo = await stat(source)
            if (files + 1 > SNAPSHOT_MAX_FILES || bytes + fileInfo.size > SNAPSHOT_MAX_BYTES) {
              // 快照是命令执行前的尽力保护：超过上限时保留已复制部分，不阻塞正常 bash。
              truncated = true
              return
            }
            files += 1
            bytes += fileInfo.size
            const destination = path.join(temporary, rel)
            await mkdir(path.dirname(destination), { recursive: true })
            await cp(source, destination, { force: true })
          }
        }
        await copyTree(root, "")
        await rename(temporary, target)
      } catch (error) {
        await rm(temporary, { recursive: true, force: true }).catch(() => undefined)
        throw error
      }
      const entry: RecoveryBackup = { id, conversationId, originalPath: root, backupPath: target, createdAt: Date.now(), kind: "workspace" }
      const entries = await this.#read("backups") as RecoveryBackup[]
      entries.unshift(entry)
      await this.#write("backups", entries)
      await this.#prune("backups")
    })
  }

  async trash(conversationId: number, file: string): Promise<RecoveryTrash> {
    return await this.#locked(async () => {
      const source = path.resolve(file)
      const info = await stat(source).catch(() => undefined)
      if (info === undefined) throw new Error("要删除的文件不存在。")
      const id = randomUUID()
      const target = path.join(this.#root, "trash", String(conversationId), `${id}__${path.basename(source)}`)
      await mkdir(path.dirname(target), { recursive: true })
      await cp(source, target, { recursive: true, force: true })
      await rm(source, { recursive: true, force: true })
      const entry: RecoveryTrash = { id, conversationId, originalPath: source, trashPath: target, createdAt: Date.now() }
      const entries = await this.#read("trash") as RecoveryTrash[]
      entries.unshift(entry)
      await this.#write("trash", entries)
      await this.#prune("trash")
      return entry
    })
  }

  async list(conversationId: number): Promise<RecoveryView> {
    await this.#locked(async () => {
      await this.#prune("backups")
      await this.#prune("trash")
    })
    const backups = (await this.#read("backups")).filter(entry => entry.conversationId === conversationId) as RecoveryBackup[]
    const trash = (await this.#read("trash")).filter(entry => entry.conversationId === conversationId) as RecoveryTrash[]
    return { backups, trash }
  }

  async clearTrash(conversationId: number): Promise<void> {
    await this.#locked(async () => {
      const entries = await this.#read("trash") as RecoveryTrash[]
      const removed = entries.filter(entry => entry.conversationId === conversationId)
      const kept = entries.filter(entry => entry.conversationId !== conversationId)
      await this.#write("trash", kept)
      for (const entry of removed) await rm(entry.trashPath, { recursive: true, force: true }).catch(() => undefined)
    })
  }

  async restoreBackup(conversationId: number, id: string): Promise<void> {
    await this.#locked(async () => {
      const entries = await this.#read("backups") as RecoveryBackup[]
      const entry = entries.find(item => item.id === id && item.conversationId === conversationId)
      if (entry === undefined) throw new Error("备份不存在。")
      await mkdir(path.dirname(entry.originalPath), { recursive: true })
      await cp(entry.backupPath, entry.originalPath, { recursive: true, force: true })
    })
  }

  async restoreTrash(conversationId: number, id: string): Promise<void> {
    await this.#locked(async () => {
      const entries = await this.#read("trash") as RecoveryTrash[]
      const entry = entries.find(item => item.id === id && item.conversationId === conversationId)
      if (entry === undefined) throw new Error("回收站记录不存在。")
      if (await stat(entry.originalPath).then(() => true, () => false)) throw new Error("原路径已存在文件，无法恢复。")
      await mkdir(path.dirname(entry.originalPath), { recursive: true })
      await cp(entry.trashPath, entry.originalPath, { recursive: true, force: true })
      await rm(entry.trashPath, { recursive: true, force: true })
      await this.#write("trash", entries.filter(item => item.id !== id))
    })
  }

  async #backupOne(conversationId: number, file: string): Promise<void> {
    await this.#locked(async () => {
      const source = path.resolve(file)
      const info = await stat(source).catch(() => undefined)
      if (info === undefined) return
      const id = randomUUID()
      const target = path.join(this.#root, "backups", String(conversationId), `${id}__${path.basename(source)}`)
      await mkdir(path.dirname(target), { recursive: true })
      await cp(source, target, { recursive: true, force: true })
      const entry: RecoveryBackup = { id, conversationId, originalPath: source, backupPath: target, createdAt: Date.now(), kind: "file" }
      const entries = await this.#read("backups") as RecoveryBackup[]
      entries.unshift(entry)
      await this.#write("backups", entries)
    })
  }

  /** 保留策略：普通记录超过 30 天/100 条、工作区快照超过 7 天/20 条自动清理。 */
  async #prune(kind: "backups" | "trash"): Promise<void> {
    const entries = await this.#read(kind) as Entry[]
    const now = Date.now()
    const counts = new Map<string, number>()
    const kept: Entry[] = []
    const removed: Entry[] = []
    // entries 按新到旧排列，先保留新条目。
    for (const entry of entries) {
      const workspace = "kind" in entry && entry.kind === "workspace"
      const maxAge = workspace ? WORKSPACE_SNAPSHOT_MAX_AGE_MS : MAX_AGE_MS
      const limit = workspace ? MAX_WORKSPACE_SNAPSHOTS : MAX_ENTRIES_PER_CONVERSATION
      const key = `${entry.conversationId}:${workspace ? "workspace" : "item"}`
      const count = counts.get(key) ?? 0
      if (now - entry.createdAt > maxAge || count >= limit) {
        removed.push(entry)
        continue
      }
      counts.set(key, count + 1)
      kept.push(entry)
    }
    if (removed.length === 0) return
    await this.#write(kind, kept)
    for (const entry of removed) {
      const target = "backupPath" in entry ? entry.backupPath : entry.trashPath
      await rm(target, { recursive: true, force: true }).catch(() => undefined)
    }
  }

  async #locked<T>(operation: () => Promise<T>): Promise<T> {
    const previous = this.#queue
    let release!: () => void
    this.#queue = new Promise<void>(resolve => { release = resolve })
    await previous
    try { return await operation() } finally { release() }
  }

  async #read(kind: "backups" | "trash"): Promise<Entry[]> {
    const raw = await readFile(path.join(this.#root, `${kind}.json`), "utf8").catch(() => "[]")
    try {
      const value: unknown = JSON.parse(raw)
      return Array.isArray(value) ? value as Entry[] : []
    } catch { return [] }
  }

  async #write(kind: "backups" | "trash", entries: readonly Entry[]): Promise<void> {
    await mkdir(this.#root, { recursive: true })
    const file = path.join(this.#root, `${kind}.json`)
    const temp = `${file}.${randomUUID()}.tmp`
    await writeFile(temp, `${JSON.stringify(entries)}\n`, "utf8")
    await rename(temp, file)
  }
}
