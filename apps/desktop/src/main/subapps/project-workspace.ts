import { randomUUID } from "node:crypto"
import { spawn } from "node:child_process"
import { chmod, lstat, mkdir, readFile, readdir, realpath, rename, stat, unlink, writeFile, rm } from "node:fs/promises"
import path from "node:path"

import { RESOURCE_LIMITS } from "@pi/shared-types"

export type ProjectCommandPresetName = "test" | "typecheck" | "build" | "lint"
export type ProjectCommandPresetConfig = Partial<Record<ProjectCommandPresetName, string>>
export const projectCommandPresetNames: readonly ProjectCommandPresetName[] = ["test", "typecheck", "build", "lint"]

export type ProjectWorkspaceBinding = {
  readonly bindingId: string
  readonly installationId: string
  readonly name: string
  readonly rootPath: string
  readonly createdAt: number
  readonly commands?: ProjectCommandPresetConfig
}

export type PublicProjectWorkspaceBinding = Omit<ProjectWorkspaceBinding, "installationId">

export type ProjectPatchOperation =
  | { type: "create"; path: string; content: string }
  | { type: "replace"; path: string; content: string; expected?: string }
  | { type: "edit"; path: string; oldText: string; newText: string; all?: boolean }
  | { type: "delete"; path: string }
  | { type: "rename"; from: string; to: string }
  | { type: "mkdir"; path: string }

export type ProjectCommandResult = { exitCode: number; stdout: string; stderr: string }
export type ProjectGitStatus = { branch: string; changedFiles: readonly string[]; status: string }
export type ProjectGitCommitResult = { commit: string; summary: string; files: readonly string[] }
export type ProjectGitLogEntry = { hash: string; subject: string; author: string; date: string }
export type ProjectRevertResult = { path: string; removed: boolean }
export type ProjectGitBranches = { current: string; branches: readonly string[] }

export type ProjectCheckpointInfo = {
  checkpointId: string
  createdAt: number
  files: readonly string[]
  rolledBack: boolean
}

type ProjectCheckpointFile = { existed: boolean; mode?: number; size?: number }
type ProjectCheckpointMeta = {
  checkpointId: string
  installationId: string
  bindingId: string
  rootPath: string
  createdAt: number
  files: Record<string, ProjectCheckpointFile>
}

const maxReadBytes = RESOURCE_LIMITS.subapp.maxFileReadBytes
const maxWriteBytes = RESOURCE_LIMITS.subapp.maxFileWriteBytes
const skippedDirectories = new Set([".git", "node_modules", "dist", "build", "coverage", ".next", ".cache", "target", "vendor"])
const sensitiveFile = /^\.env(?:\..*)?$/
const shellMetaOutsideQuotes = /[;&|<>`$()\n\r\0]/

/** 解析项目命令预设为 argv，不经过 shell；拒绝命令替换、管道和重定向等操作符。 */
export const parseProjectCommandLine = (value: string): { program: string; args: string[] } => {
  if (typeof value !== "string") throw new Error("项目命令必须是字符串。")
  const line = value.trim()
  if (line.length === 0 || line.length > RESOURCE_LIMITS.subapp.maxProjectCommandChars) throw new Error("项目命令须为 1–4000 个字符。")
  const tokens: string[] = []
  let current = ""
  let quote: "'" | "\"" | undefined
  let active = false
  for (let index = 0; index < line.length; index += 1) {
    const char = line[index]!
    if (quote !== undefined) {
      if (char === quote) { quote = undefined; continue }
      if (quote === "\"" && char === "\\" && index + 1 < line.length) { current += line[++index]!; active = true; continue }
      current += char
      active = true
      continue
    }
    if (char === "'" || char === "\"") { quote = char; active = true; continue }
    if (/\s/.test(char)) {
      if (active) { tokens.push(current); current = ""; active = false }
      continue
    }
    if (shellMetaOutsideQuotes.test(char)) throw new Error("项目命令不能包含 shell 操作符；请改写为简单命令与参数。")
    if (char === "\\" && index + 1 < line.length) { current += line[++index]!; active = true; continue }
    current += char
    active = true
  }
  if (quote !== undefined) throw new Error("项目命令的引号未闭合。")
  if (active) tokens.push(current)
  if (tokens.length === 0) throw new Error("项目命令不能为空。")
  const program = tokens[0]!
  const args = tokens.slice(1)
  if (!/^[A-Za-z0-9._+-]+$/.test(program)) throw new Error("项目命令名称无效。")
  if (args.length > RESOURCE_LIMITS.subapp.maxProjectCommandArgs || args.some(arg => arg.length > RESOURCE_LIMITS.subapp.maxProjectCommandArgChars || arg.includes("\0"))) throw new Error("项目命令参数无效或过长。")
  if (Buffer.byteLength(JSON.stringify(args), "utf8") > RESOURCE_LIMITS.subapp.maxProjectCommandJsonBytes) throw new Error("项目命令参数超过大小限制。")
  return { program, args }
}

export const normalizeProjectCommandConfig = (value: unknown): ProjectCommandPresetConfig => {
  if (typeof value !== "object" || value === null || Array.isArray(value)) throw new Error("项目命令配置必须是对象。")
  const result: ProjectCommandPresetConfig = {}
  for (const key of Object.keys(value as Record<string, unknown>)) {
    if (!(projectCommandPresetNames as readonly string[]).includes(key)) throw new Error(`未知的项目命令预设：${key}`)
    const raw = (value as Record<string, unknown>)[key]
    if (raw === undefined) continue
    if (typeof raw !== "string") throw new Error("项目命令预设必须是字符串。")
    const trimmed = raw.trim()
    if (trimmed.length === 0) continue
    parseProjectCommandLine(trimmed)
    result[key as ProjectCommandPresetName] = trimmed
  }
  return result
}

const cleanRelative = (value: string, allowRoot = false): string => {
  if (typeof value !== "string" || value.length > 4_096 || value.includes("\\") || value.includes("\0") || path.isAbsolute(value)) throw new Error("项目路径必须是项目根目录内的相对路径。")
  if (value === "" || value === ".") {
    if (allowRoot) return ""
    throw new Error("项目路径不能为空。")
  }
  const parts = value.split("/")
  if (parts.some(part => part === "" || part === "." || part === "..")) throw new Error("项目路径不能包含空段、. 或 ..。")
  return parts.join("/")
}

const contains = (root: string, target: string): boolean => target === root || target.startsWith(`${root}${path.sep}`)

/** 绑定目录属于哪个 installation；每个绑定由用户在宿主原生目录选择器中明确授权。 */
export class SubappProjectWorkspaces {
  readonly #file: string
  #writes: Promise<void> = Promise.resolve()

  constructor(dataRoot: string) {
    this.#file = path.join(path.resolve(dataRoot), "subapps", "project-workspaces.json")
  }

  async #load(): Promise<ProjectWorkspaceBinding[]> {
    try {
      const raw: unknown = JSON.parse(await readFile(this.#file, "utf8"))
      if (!Array.isArray(raw)) throw new Error("项目工作区绑定数据损坏。")
      return raw.filter((item): item is ProjectWorkspaceBinding => typeof item === "object" && item !== null &&
        typeof (item as ProjectWorkspaceBinding).bindingId === "string" &&
        typeof (item as ProjectWorkspaceBinding).installationId === "string" &&
        typeof (item as ProjectWorkspaceBinding).name === "string" &&
        typeof (item as ProjectWorkspaceBinding).rootPath === "string" &&
        typeof (item as ProjectWorkspaceBinding).createdAt === "number" &&
        ((item as ProjectWorkspaceBinding).commands === undefined || (typeof (item as ProjectWorkspaceBinding).commands === "object" && (item as ProjectWorkspaceBinding).commands !== null)))
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return []
      throw error
    }
  }

  async #serial<T>(operation: () => Promise<T>): Promise<T> {
    const previous = this.#writes
    let release!: () => void
    this.#writes = new Promise<void>(resolve => { release = resolve })
    await previous
    try { return await operation() } finally { release() }
  }

  async #save(bindings: readonly ProjectWorkspaceBinding[]): Promise<void> {
    await mkdir(path.dirname(this.#file), { recursive: true, mode: 0o700 })
    const temporary = `${this.#file}.${randomUUID()}.tmp`
    try {
      await writeFile(temporary, `${JSON.stringify(bindings, null, 2)}\n`, { mode: 0o600, flag: "wx" })
      await rename(temporary, this.#file)
    } finally { await unlink(temporary).catch(() => {}) }
  }

  async list(installationId: string): Promise<readonly PublicProjectWorkspaceBinding[]> {
    return (await this.#load()).filter(item => item.installationId === installationId).map(({ installationId: _installationId, ...binding }) => binding)
  }

  async get(installationId: string, bindingId: string): Promise<ProjectWorkspaceBinding | undefined> {
    return (await this.#load()).find(item => item.installationId === installationId && item.bindingId === bindingId)
  }

  async bind(installationId: string, rootPath: string): Promise<PublicProjectWorkspaceBinding> {
    const resolved = await realpath(rootPath).catch(() => { throw new Error("项目目录不存在或无法访问。") })
    const info = await stat(resolved).catch(() => { throw new Error("项目目录不存在或无法访问。") })
    if (!info.isDirectory()) throw new Error("请选择项目目录而不是普通文件。")
    return await this.#serial(async () => {
      const bindings = await this.#load()
      const existing = bindings.find(item => item.installationId === installationId && item.rootPath === resolved)
      if (existing !== undefined) return { bindingId: existing.bindingId, name: existing.name, rootPath: existing.rootPath, createdAt: existing.createdAt }
      const binding: ProjectWorkspaceBinding = { bindingId: randomUUID(), installationId, name: path.basename(resolved) || resolved, rootPath: resolved, createdAt: Date.now() }
      await this.#save([...bindings, binding])
      return { bindingId: binding.bindingId, name: binding.name, rootPath: binding.rootPath, createdAt: binding.createdAt }
    })
  }

  async remove(installationId: string, bindingId: string): Promise<boolean> {
    return await this.#serial(async () => {
      const bindings = await this.#load()
      const next = bindings.filter(item => !(item.installationId === installationId && item.bindingId === bindingId))
      if (next.length === bindings.length) return false
      await this.#save(next)
      return true
    })
  }

  async getCommands(installationId: string, bindingId: string): Promise<ProjectCommandPresetConfig> {
    const binding = await this.get(installationId, bindingId)
    if (binding === undefined) throw new Error("项目工作区绑定不存在或已移除。")
    return normalizeProjectCommandConfig(binding.commands ?? {})
  }

  async saveCommands(installationId: string, bindingId: string, commands: unknown): Promise<ProjectCommandPresetConfig> {
    const normalized = normalizeProjectCommandConfig(commands)
    return await this.#serial(async () => {
      const bindings = await this.#load()
      const index = bindings.findIndex(item => item.installationId === installationId && item.bindingId === bindingId)
      if (index < 0) throw new Error("项目工作区绑定不存在或已移除。")
      const next = [...bindings]
      const current = bindings[index]!
      next[index] = Object.keys(normalized).length === 0
        ? { bindingId: current.bindingId, installationId: current.installationId, name: current.name, rootPath: current.rootPath, createdAt: current.createdAt }
        : { ...current, commands: normalized }
      await this.#save(next)
      return normalized
    })
  }
}

/** 单个项目目录内的安全文件、Git 与命令操作；所有路径限制在该绑定根目录。 */
export class ProjectWorkspace {
  readonly #rootPath: string

  constructor(rootPath: string) {
    this.#rootPath = path.resolve(rootPath)
  }

  async #root(): Promise<string> {
    const root = await realpath(this.#rootPath)
    if (!(await stat(root)).isDirectory()) throw new Error("项目目录不可用。")
    return root
  }

  async #existing(relative: string): Promise<{ root: string; relative: string; target: string }> {
    const root = await this.#root()
    const cleaned = cleanRelative(relative)
    const target = path.resolve(root, cleaned)
    if (!contains(root, target)) throw new Error("项目路径越出绑定目录。")
    const info = await lstat(target).catch(() => { throw new Error(`文件不存在：${cleaned}`) })
    if (info.isSymbolicLink()) throw new Error("项目操作拒绝符号链接。")
    const actual = await realpath(target)
    if (!contains(root, actual)) throw new Error("项目路径通过符号链接越出绑定目录。")
    return { root, relative: cleaned, target: actual }
  }

  async #missing(relative: string): Promise<{ root: string; relative: string; target: string; parent: string }> {
    const root = await this.#root()
    const cleaned = cleanRelative(relative)
    const target = path.resolve(root, cleaned)
    if (!contains(root, target)) throw new Error("项目路径越出绑定目录。")
    const parent = await realpath(path.dirname(target)).catch(() => { throw new Error("目标父目录不存在。") })
    if (!contains(root, parent) || parent !== path.dirname(target)) throw new Error("目标父目录无效或位于绑定目录外。")
    return { root, relative: cleaned, target, parent }
  }

  async readText(relative: string): Promise<string> {
    const { relative: cleaned, target } = await this.#existing(relative)
    if (sensitiveFile.test(path.basename(cleaned))) throw new Error("拒绝读取敏感环境文件。")
    const info = await lstat(target)
    if (!info.isFile()) throw new Error("只能读取普通文件。")
    if (info.size > maxReadBytes) throw new Error("文件超过 4 MiB 读取上限；请用分段命令或拆分文件。")
    const buffer = await readFile(target)
    if (buffer.includes(0)) throw new Error("二进制文件不支持文本读取。")
    return buffer.toString("utf8")
  }

  async createFile(relative: string, content: string): Promise<void> {
    if (Buffer.byteLength(content, "utf8") > maxWriteBytes) throw new Error("写入内容超过 4 MiB 上限。")
    const { target } = await this.#missing(relative)
    await writeFile(target, content, { flag: "wx", mode: 0o600 })
  }

  async replaceFile(relative: string, expected: string, content: string): Promise<void> {
    if (Buffer.byteLength(content, "utf8") > maxWriteBytes) throw new Error("写入内容超过 4 MiB 上限。")
    const { relative: cleaned, target } = await this.#existing(relative)
    if (sensitiveFile.test(path.basename(cleaned))) throw new Error("拒绝修改敏感环境文件。")
    const info = await lstat(target)
    if (!info.isFile()) throw new Error("只能替换普通文本文件。")
    const current = await readFile(target, "utf8")
    if (current !== expected) throw new Error("文件内容在读取后发生变化；请重新读取后再写入。")
    await writeFile(target, content, "utf8")
  }

  async deleteFile(relative: string): Promise<void> {
    const { relative: cleaned, target } = await this.#existing(relative)
    if (sensitiveFile.test(path.basename(cleaned))) throw new Error("拒绝删除敏感环境文件。")
    const info = await lstat(target)
    if (!info.isFile()) throw new Error("只能删除普通文件。")
    await unlink(target)
  }

  async renameFile(from: string, to: string): Promise<void> {
    const source = await this.#existing(from)
    const destination = await this.#missing(to)
    if (sensitiveFile.test(path.basename(source.relative)) || sensitiveFile.test(path.basename(destination.relative))) throw new Error("拒绝重命名敏感环境文件。")
    if (!(await lstat(source.target)).isFile()) throw new Error("只能重命名普通文件。")
    await rename(source.target, destination.target)
  }

  async mkdir(relative: string): Promise<void> {
    const root = await this.#root()
    const cleaned = cleanRelative(relative, true)
    if (cleaned === "") return
    const target = path.resolve(root, cleaned)
    if (!contains(root, target)) throw new Error("目录越出绑定目录。")
    const parent = await realpath(path.dirname(target)).catch(() => { throw new Error("父目录不存在。") })
    if (!contains(root, parent)) throw new Error("目录越出绑定目录。")
    const existing = await lstat(target).catch(() => undefined)
    if (existing !== undefined) {
      if (!existing.isDirectory() || existing.isSymbolicLink()) throw new Error("目标已存在且不是普通目录。")
      return
    }
    await mkdir(target, { mode: 0o700 })
  }

  async applyPatch(operations: readonly ProjectPatchOperation[]): Promise<{ changedFiles: string[] }> {
    if (!Array.isArray(operations) || operations.length === 0 || operations.length > RESOURCE_LIMITS.subapp.maxProjectPatchOperations) throw new Error("apply_patch 需要 1–500 个操作。")
    const changedFiles: string[] = []
    for (const raw of operations) {
      if (typeof raw !== "object" || raw === null) throw new Error("apply_patch 操作无效。")
      const op = raw as Record<string, unknown>
      const type = op["type"]
      if (type === "create") {
        const file = cleanRelative(String(op["path"] ?? ""))
        await this.createFile(file, String(op["content"] ?? ""))
        changedFiles.push(file)
      } else if (type === "replace") {
        const file = cleanRelative(String(op["path"] ?? ""))
        const content = String(op["content"] ?? "")
        if (typeof op["expected"] === "string") await this.replaceFile(file, op["expected"], content)
        else {
          const current = await this.readText(file)
          await this.replaceFile(file, current, content)
        }
        changedFiles.push(file)
      } else if (type === "edit") {
        const file = cleanRelative(String(op["path"] ?? ""))
        const oldText = op["oldText"]
        const newText = op["newText"]
        if (typeof oldText !== "string" || oldText.length === 0 || typeof newText !== "string") throw new Error("edit 需要 oldText 与 newText。")
        const current = await this.readText(file)
        const first = current.indexOf(oldText)
        if (first < 0) throw new Error(`edit 未找到匹配文本：${file}`)
        if (op["all"] !== true && current.indexOf(oldText, first + oldText.length) >= 0) throw new Error(`edit 的 oldText 不唯一：${file}`)
        const next = op["all"] === true ? current.split(oldText).join(newText) : current.slice(0, first) + newText + current.slice(first + oldText.length)
        await this.replaceFile(file, current, next)
        changedFiles.push(file)
      } else if (type === "delete") {
        const file = cleanRelative(String(op["path"] ?? ""))
        await this.deleteFile(file)
        changedFiles.push(file)
      } else if (type === "rename") {
        const from = cleanRelative(String(op["from"] ?? ""))
        const to = cleanRelative(String(op["to"] ?? ""))
        await this.renameFile(from, to)
        changedFiles.push(from, to)
      } else if (type === "mkdir") {
        const dir = cleanRelative(String(op["path"] ?? ""), true)
        await this.mkdir(dir)
      } else throw new Error("未知的 apply_patch 操作类型。")
    }
    return { changedFiles: [...new Set(changedFiles)] }
  }

  async listTree(relative = "", maxEntries = RESOURCE_LIMITS.subapp.maxProjectListEntries): Promise<string[]> {
    const root = await this.#root()
    const baseRelative = cleanRelative(relative, true)
    const base = baseRelative === "" ? root : (await this.#existing(baseRelative)).target
    const entries: string[] = []
    const walk = async (directory: string): Promise<void> => {
      if (entries.length >= maxEntries) return
      const items = await readdir(directory, { withFileTypes: true }).catch(() => [])
      items.sort((left, right) => left.name.localeCompare(right.name))
      for (const item of items) {
        if (entries.length >= maxEntries) return
        if (item.isSymbolicLink()) continue
        const full = path.join(directory, item.name)
        const relativePath = path.relative(root, full).split(path.sep).join("/")
        if (item.isDirectory()) {
          if (skippedDirectories.has(item.name)) continue
          entries.push(`${relativePath}/`)
          await walk(full)
        } else if (item.isFile()) {
          if (sensitiveFile.test(item.name)) continue
          entries.push(relativePath)
        }
      }
    }
    await walk(base)
    return entries
  }

  async search(query: string, relative = "", maxResults = RESOURCE_LIMITS.subapp.maxProjectSearchResults): Promise<string[]> {
    const trimmed = query.trim()
    if (trimmed.length === 0 || trimmed.length > RESOURCE_LIMITS.subapp.maxProjectSearchChars) throw new Error(`搜索关键词须为 1–${RESOURCE_LIMITS.subapp.maxProjectSearchChars} 字。`)
    const needle = trimmed.toLocaleLowerCase()
    const root = await this.#root()
    const baseRelative = cleanRelative(relative, true)
    const base = baseRelative === "" ? root : (await this.#existing(baseRelative)).target
    const results: string[] = []
    const walk = async (directory: string): Promise<void> => {
      if (results.length >= maxResults) return
      const items = await readdir(directory, { withFileTypes: true }).catch(() => [])
      items.sort((left, right) => left.name.localeCompare(right.name))
      for (const item of items) {
        if (results.length >= maxResults) return
        if (item.isSymbolicLink()) continue
        const full = path.join(directory, item.name)
        if (item.isDirectory()) {
          if (skippedDirectories.has(item.name)) continue
          await walk(full)
          continue
        }
        if (!item.isFile() || sensitiveFile.test(item.name)) continue
        const relativePath = path.relative(root, full).split(path.sep).join("/")
        if (item.name.toLocaleLowerCase().includes(needle)) results.push(relativePath)
        if (results.length >= maxResults) return
        const info = await lstat(full).catch(() => undefined)
        if (info === undefined || info.size > RESOURCE_LIMITS.subapp.maxProjectSearchFileBytes) continue
        const buffer = await readFile(full).catch(() => undefined)
        if (buffer === undefined || buffer.includes(0)) continue
        const lines = buffer.toString("utf8").split(/\r?\n/)
        for (const [index, line] of lines.entries()) {
          if (!line.toLocaleLowerCase().includes(needle)) continue
          results.push(`${relativePath}:${index + 1}: ${line.trim().slice(0, RESOURCE_LIMITS.subapp.maxProjectSearchSnippetChars)}`)
          if (results.length >= maxResults) return
        }
      }
    }
    await walk(base)
    return results
  }

  async #gitExecutable(): Promise<string> {
    for (const candidate of ["/Library/Developer/CommandLineTools/usr/bin/git", "/Applications/Xcode.app/Contents/Developer/usr/bin/git", "/usr/bin/git", "/opt/homebrew/bin/git", "/usr/local/bin/git"]) {
      const resolved = await realpath(candidate).catch(() => undefined)
      if (resolved !== undefined && (await stat(resolved).catch(() => undefined))?.isFile() === true) return resolved
    }
    throw new Error("未找到系统 Git。")
  }

  async #run(input: { executable: string; args: readonly string[]; signal?: AbortSignal; timeoutMs: number; maxOutputBytes: number; cwd: string; useUserGitConfig?: boolean }): Promise<ProjectCommandResult> {
    if (input.signal?.aborted === true) throw new Error("操作已取消。")
    return await new Promise<ProjectCommandResult>((resolve, reject) => {
      const detached = process.platform !== "win32"
      const child = spawn(input.executable, [...input.args], {
        cwd: input.cwd,
        shell: false,
        detached,
        stdio: ["ignore", "pipe", "pipe"],
        env: {
          PATH: ["/opt/homebrew/bin", "/usr/local/bin", "/usr/bin", "/bin", "/usr/sbin", "/sbin", process.env.PATH ?? ""].filter(Boolean).join(":"),
          HOME: process.env.HOME ?? "/",
          TMPDIR: process.env.TMPDIR ?? "/tmp",
          LANG: "C.UTF-8",
          LC_ALL: "C.UTF-8",
          ...(input.useUserGitConfig === true
            ? {}
            : {
              GIT_CONFIG_NOSYSTEM: "1",
              GIT_CONFIG_GLOBAL: "/dev/null",
              GIT_OPTIONAL_LOCKS: "0",
            }),
          GIT_TERMINAL_PROMPT: "0",
        },
      })
      const stdout: Buffer[] = []
      const stderr: Buffer[] = []
      let bytes = 0
      let settled = false
      const finish = (callback: () => void): void => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        input.signal?.removeEventListener("abort", onAbort)
        callback()
      }
      const stop = (): void => {
        // 杀掉整个进程组，避免 pnpm / npm 等包装器退出后遗留子进程继续写入项目目录。
        if (detached && child.pid !== undefined) { try { process.kill(-child.pid, "SIGKILL") } catch { /* 进程组已退出。 */ } }
        try { child.kill("SIGKILL") } catch { /* 已退出。 */ }
      }
      const onAbort = (): void => { stop(); finish(() => reject(new Error("操作已取消。"))) }
      const timer = setTimeout(() => { stop(); finish(() => reject(new Error("命令执行超时。"))) }, input.timeoutMs)
      input.signal?.addEventListener("abort", onAbort, { once: true })
      const collect = (target: Buffer[], chunk: Buffer): void => {
        bytes += chunk.length
        if (bytes > input.maxOutputBytes) { stop(); finish(() => reject(new Error("命令输出超过大小限制。"))) }
        else target.push(chunk)
      }
      child.stdout.on("data", (chunk: Buffer) => collect(stdout, chunk))
      child.stderr.on("data", (chunk: Buffer) => collect(stderr, chunk))
      child.once("error", () => finish(() => reject(new Error("无法启动命令。"))))
      child.once("close", code => finish(() => resolve({ exitCode: code ?? -1, stdout: Buffer.concat(stdout).toString("utf8"), stderr: Buffer.concat(stderr).toString("utf8") })))
    })
  }

  async gitStatus(signal?: AbortSignal): Promise<ProjectGitStatus> {
    const root = await this.#root()
    const git = await this.#gitExecutable()
    const result = await this.#run({ executable: git, args: ["--no-pager", "status", "--porcelain=v1", "-b", "--untracked-files=all"], signal, timeoutMs: 20_000, maxOutputBytes: 256 * 1024, cwd: root })
    if (result.exitCode !== 0) throw new Error(result.stderr.trim() || "Git 状态读取失败。")
    const lines = result.stdout.split(/\r?\n/).filter(line => line.length > 0)
    let branch = ""
    const changedFiles: string[] = []
    for (const line of lines) {
      if (line.startsWith("## ")) {
        const header = line.slice(3).trim()
        const withoutState = header.replace(/^No commits yet on\s+/, "")
        branch = withoutState.split("...")[0]?.trim().split(/\s/)[0] ?? ""
        continue
      }
      if (line.length < 4) continue
      let name = line.slice(3).trim()
      const rename = name.match(/^(.*?) -> (.*)$/)
      if (rename !== null) name = rename[2]!.trim()
      if (name.startsWith('"') && name.endsWith('"')) name = name.slice(1, -1)
      if (name.length > 0) changedFiles.push(name)
    }
    return { branch, changedFiles: [...new Set(changedFiles)], status: result.stdout }
  }

  async gitDiff(relative?: string, signal?: AbortSignal): Promise<{ diff: string }> {
    const root = await this.#root()
    const git = await this.#gitExecutable()
    const cleaned = relative === undefined ? undefined : cleanRelative(relative)
    const pathspec = cleaned === undefined ? [] : [cleaned]
    const result = await this.#run({ executable: git, args: ["--no-pager", "diff", "--no-color", "--", ...pathspec], signal, timeoutMs: 20_000, maxOutputBytes: 512 * 1024, cwd: root })
    if (result.exitCode !== 0) throw new Error(result.stderr.trim() || "Git diff 读取失败。")
    if (result.stdout.length > 0 || cleaned === undefined) return { diff: result.stdout }
    // 新建但未被 Git 跟踪的文件不会出现在 git diff 中；按文件生成 no-index diff 便于界面预览。
    const untracked = await this.#run({ executable: git, args: ["--no-pager", "diff", "--no-index", "--no-color", "--", "/dev/null", cleaned], signal, timeoutMs: 20_000, maxOutputBytes: 512 * 1024, cwd: root })
    if ((untracked.exitCode === 0 || untracked.exitCode === 1) && untracked.stdout.length > 0) return { diff: untracked.stdout }
    if (untracked.exitCode !== 0 && untracked.exitCode !== 1) throw new Error(untracked.stderr.trim() || "Git diff 读取失败。")
    return { diff: result.stdout }
  }

  async gitLog(limit = 10, signal?: AbortSignal): Promise<readonly ProjectGitLogEntry[]> {
    const count = Number.isSafeInteger(limit) ? Math.min(Math.max(limit, 1), 20) : 10
    const root = await this.#root()
    const git = await this.#gitExecutable()
    const result = await this.#run({ executable: git, args: ["--no-pager", "log", `-n${count}`, "--pretty=format:%H%x1f%s%x1f%an%x1f%aI"], signal, timeoutMs: 20_000, maxOutputBytes: 256 * 1024, cwd: root })
    if (result.exitCode !== 0) {
      if (/does not have any commits|unknown revision|bad default revision|not a git repository/i.test(result.stderr)) return []
      throw new Error(result.stderr.trim() || "Git 提交历史读取失败。")
    }
    return result.stdout.split(/\r?\n/).filter(line => line.length > 0).map(line => {
      const [hash = "", subject = "", author = "", date = ""] = line.split("\x1f")
      return { hash, subject, author, date }
    })
  }

  async gitRevert(relative: string, signal?: AbortSignal): Promise<ProjectRevertResult> {
    const cleaned = cleanRelative(relative)
    if (sensitiveFile.test(path.basename(cleaned))) throw new Error("拒绝回滚敏感环境文件。")
    const root = await this.#root()
    const git = await this.#gitExecutable()
    const tracked = await this.#run({ executable: git, args: ["--no-pager", "ls-files", "--error-unmatch", "--", cleaned], signal, timeoutMs: 20_000, maxOutputBytes: 64 * 1024, cwd: root })
    if (tracked.exitCode !== 0) {
      const target = await lstat(path.resolve(root, cleaned)).catch(() => undefined)
      if (target === undefined) throw new Error(`文件不存在或未被 Git 跟踪：${cleaned}`)
      await this.deleteFile(cleaned)
      return { path: cleaned, removed: true }
    }
    const head = await this.#run({ executable: git, args: ["--no-pager", "rev-parse", "--verify", "HEAD"], signal, timeoutMs: 20_000, maxOutputBytes: 64 * 1024, cwd: root })
    if (head.exitCode !== 0) throw new Error("仓库尚无提交，无法从 HEAD 回滚文件。")
    const inHead = await this.#run({ executable: git, args: ["--no-pager", "cat-file", "-e", `HEAD:${cleaned}`], signal, timeoutMs: 20_000, maxOutputBytes: 64 * 1024, cwd: root })
    if (inHead.exitCode === 0) {
      const restored = await this.#run({ executable: git, args: ["--no-pager", "restore", "--source=HEAD", "--staged", "--worktree", "--", cleaned], signal, timeoutMs: 20_000, maxOutputBytes: 128 * 1024, cwd: root })
      if (restored.exitCode !== 0) throw new Error(restored.stderr.trim() || "Git 文件回滚失败。")
      return { path: cleaned, removed: false }
    }
    // 暂存区里的新增文件在 HEAD 中不存在：取消暂存并删除工作区文件。
    const unstaged = await this.#run({ executable: git, args: ["--no-pager", "rm", "--cached", "--ignore-unmatch", "--", cleaned], signal, timeoutMs: 20_000, maxOutputBytes: 64 * 1024, cwd: root })
    if (unstaged.exitCode !== 0) throw new Error(unstaged.stderr.trim() || "取消暂存新文件失败。")
    const target = await lstat(path.resolve(root, cleaned)).catch(() => undefined)
    if (target !== undefined) await this.deleteFile(cleaned)
    return { path: cleaned, removed: true }
  }

  async gitBranches(signal?: AbortSignal): Promise<ProjectGitBranches> {
    const root = await this.#root()
    const git = await this.#gitExecutable()
    const result = await this.#run({ executable: git, args: ["--no-pager", "branch", "--format=%(refname:short)%1f%(HEAD)"], signal, timeoutMs: 20_000, maxOutputBytes: 128 * 1024, cwd: root })
    if (result.exitCode !== 0) throw new Error(result.stderr.trim() || "Git 分支读取失败。")
    let current = ""
    const branches: string[] = []
    for (const line of result.stdout.split(/\r?\n/)) {
      if (line.length === 0) continue
      const [name = "", head = ""] = line.split("\x1f")
      if (name.length === 0) continue
      branches.push(name)
      if (head.trim() === "*") current = name
    }
    if (current.length === 0) {
      const symbolic = await this.#run({ executable: git, args: ["--no-pager", "symbolic-ref", "--short", "HEAD"], signal, timeoutMs: 20_000, maxOutputBytes: 64 * 1024, cwd: root })
      if (symbolic.exitCode === 0) current = symbolic.stdout.trim()
    }
    if (current.length > 0 && !branches.includes(current)) branches.unshift(current)
    return { current, branches: [...new Set(branches)] }
  }

  async #validateBranchName(name: string, signal?: AbortSignal): Promise<{ root: string; git: string; name: string }> {
    const trimmed = typeof name === "string" ? name.trim() : ""
    if (trimmed.length === 0 || trimmed.length > 500 || trimmed !== name || trimmed.startsWith("-") || /[\s\0~^:?*[\]\\]/.test(trimmed)) throw new Error("Git 分支名称无效。")
    const root = await this.#root()
    const git = await this.#gitExecutable()
    const check = await this.#run({ executable: git, args: ["--no-pager", "check-ref-format", "--branch", trimmed], signal, timeoutMs: 20_000, maxOutputBytes: 64 * 1024, cwd: root })
    if (check.exitCode !== 0) throw new Error("Git 分支名称无效。")
    return { root, git, name: trimmed }
  }

  async gitCreateBranch(name: string, signal?: AbortSignal): Promise<ProjectGitBranches> {
    const { root, git, name: branch } = await this.#validateBranchName(name, signal)
    const config = ["-c", "core.hooksPath=/dev/null", "-c", "core.fsmonitor=false", "-c", "commit.gpgsign=false", "-c", "core.pager=cat"]
    const result = await this.#run({ executable: git, args: ["--no-pager", ...config, "switch", "-c", branch], signal, timeoutMs: 30_000, maxOutputBytes: 128 * 1024, cwd: root })
    if (result.exitCode !== 0) throw new Error(result.stderr.trim() || "创建 Git 分支失败。")
    return await this.gitBranches(signal)
  }

  async gitSwitchBranch(name: string, signal?: AbortSignal): Promise<ProjectGitBranches> {
    const { root, git, name: branch } = await this.#validateBranchName(name, signal)
    const config = ["-c", "core.hooksPath=/dev/null", "-c", "core.fsmonitor=false", "-c", "commit.gpgsign=false", "-c", "core.pager=cat"]
    const result = await this.#run({ executable: git, args: ["--no-pager", ...config, "switch", branch], signal, timeoutMs: 30_000, maxOutputBytes: 128 * 1024, cwd: root })
    if (result.exitCode !== 0) throw new Error(result.stderr.trim() || "切换 Git 分支失败。")
    return await this.gitBranches(signal)
  }

  async gitCommit(message: string, paths?: readonly string[], signal?: AbortSignal): Promise<ProjectGitCommitResult> {
    const trimmed = typeof message === "string" ? message.trim() : ""
    if (trimmed.length === 0 || trimmed.length > RESOURCE_LIMITS.subapp.maxProjectCommitMessageChars) throw new Error(`提交说明须为 1–${RESOURCE_LIMITS.subapp.maxProjectCommitMessageChars} 个字符。`)
    const root = await this.#root()
    const git = await this.#gitExecutable()
    let files: string[]
    if (paths === undefined) {
      const status = await this.gitStatus(signal)
      files = status.changedFiles.filter(file => !sensitiveFile.test(path.basename(file)))
    } else {
      if (!Array.isArray(paths) || paths.length === 0 || paths.length > RESOURCE_LIMITS.subapp.maxProjectCommitFiles || paths.some(item => typeof item !== "string")) throw new Error("提交文件列表无效。")
      files = [...new Set(paths.map(item => cleanRelative(item)))]
      if (files.some(file => sensitiveFile.test(path.basename(file)))) throw new Error("拒绝提交敏感环境文件；请从变更中排除。")
    }
    if (files.length === 0) throw new Error("没有可提交的变更。")
    const config = ["-c", "core.hooksPath=/dev/null", "-c", "core.fsmonitor=false", "-c", "commit.gpgsign=false", "-c", "core.pager=cat"]
    const added = await this.#run({ executable: git, args: ["--no-pager", ...config, "add", "-A", "--", ...files], signal, timeoutMs: 30_000, maxOutputBytes: 256 * 1024, cwd: root, useUserGitConfig: true })
    if (added.exitCode !== 0) throw new Error(added.stderr.trim() || "Git 暂存失败。")
    const committed = await this.#run({ executable: git, args: ["--no-pager", ...config, "commit", "-m", trimmed, "--", ...files], signal, timeoutMs: 30_000, maxOutputBytes: 512 * 1024, cwd: root, useUserGitConfig: true })
    if (committed.exitCode !== 0) {
      const stderr = committed.stderr.trim()
      if (/Author identity unknown|unable to auto-detect email address|Please tell me who you are/i.test(stderr)) throw new Error("Git 未配置作者信息，请先在本机设置 user.name 与 user.email。")
      throw new Error(stderr || committed.stdout.trim() || "Git 提交失败。")
    }
    const hashResult = await this.#run({ executable: git, args: ["--no-pager", "rev-parse", "HEAD"], signal, timeoutMs: 20_000, maxOutputBytes: 64 * 1024, cwd: root })
    const commit = hashResult.exitCode === 0 ? hashResult.stdout.trim() : ""
    const summary = committed.stdout.split(/\r?\n/).map(line => line.trim()).find(line => line.length > 0) ?? "已创建提交"
    return { commit, summary, files }
  }

  async runCommand(program: string, args: readonly string[], signal?: AbortSignal): Promise<ProjectCommandResult> {
    if (typeof program !== "string" || program.length === 0 || program.length > 200 || !/^[A-Za-z0-9._+-]+$/.test(program)) throw new Error("项目命令名称无效。")
    if (!Array.isArray(args) || args.length > RESOURCE_LIMITS.subapp.maxProjectCommandArgs || args.some(arg => typeof arg !== "string" || arg.length > RESOURCE_LIMITS.subapp.maxProjectCommandArgChars || arg.includes("\0"))) throw new Error("命令参数无效或过长。")
    if (Buffer.byteLength(JSON.stringify(args), "utf8") > RESOURCE_LIMITS.subapp.maxProjectCommandJsonBytes) throw new Error("命令参数超过大小限制。")
    const root = await this.#root()
    return await this.#run({ executable: program, args, ...(signal === undefined ? {} : { signal }), timeoutMs: 120_000, maxOutputBytes: 128 * 1024, cwd: root })
  }
}

const checkpointIdPattern = /^[A-Za-z0-9._-]{1,128}$/
const maxCheckpointFileBytes = RESOURCE_LIMITS.subapp.maxProjectCheckpointFileBytes
const maxCheckpointTotalBytes = RESOURCE_LIMITS.subapp.maxProjectCheckpointTotalBytes
const maxCheckpointFiles = RESOURCE_LIMITS.subapp.maxProjectCheckpointFiles

/** 管理 AI 运行前的文件检查点；只备份本次运行时实际会被修改的文件。 */
export class SubappProjectCheckpoints {
  readonly #root: string

  constructor(dataRoot: string) {
    this.#root = path.join(path.resolve(dataRoot), "subapps", "project-checkpoints")
  }

  #directory(installationId: string, bindingId: string, checkpointId: string): string {
    if (!checkpointIdPattern.test(installationId) || !checkpointIdPattern.test(bindingId) || !checkpointIdPattern.test(checkpointId)) throw new Error("检查点标识无效。")
    return path.join(this.#root, installationId, bindingId, checkpointId)
  }

  async begin(installationId: string, bindingId: string, rootPath: string, checkpointId?: string): Promise<ProjectRunCheckpoint> {
    const id = checkpointId !== undefined && checkpointIdPattern.test(checkpointId) ? checkpointId : randomUUID()
    const directory = this.#directory(installationId, bindingId, id)
    const metaFile = path.join(directory, "checkpoint.json")
    let meta: ProjectCheckpointMeta | undefined
    try {
      const parsed = JSON.parse(await readFile(metaFile, "utf8")) as ProjectCheckpointMeta
      if (parsed.checkpointId === id && parsed.installationId === installationId && parsed.bindingId === bindingId && typeof parsed.files === "object" && parsed.files !== null) meta = parsed
    } catch { /* 首次创建检查点。 */ }
    meta ??= { checkpointId: id, installationId, bindingId, rootPath: path.resolve(rootPath), createdAt: Date.now(), files: {} }
    return new ProjectRunCheckpoint(directory, meta)
  }

  async list(installationId: string, bindingId: string): Promise<readonly ProjectCheckpointInfo[]> {
    if (!checkpointIdPattern.test(installationId) || !checkpointIdPattern.test(bindingId)) return []
    const base = path.join(this.#root, installationId, bindingId)
    const entries = await readdir(base, { withFileTypes: true }).catch(() => [])
    const checkpoints: ProjectCheckpointInfo[] = []
    for (const entry of entries) {
      if (!entry.isDirectory() || !checkpointIdPattern.test(entry.name)) continue
      try {
        const meta = JSON.parse(await readFile(path.join(base, entry.name, "checkpoint.json"), "utf8")) as ProjectCheckpointMeta
        const files = Object.keys(meta.files)
        if (files.length === 0) continue
        checkpoints.push({ checkpointId: meta.checkpointId, createdAt: meta.createdAt, files: files.sort(), rolledBack: false })
      } catch { /* 忽略损坏或不完整的检查点。 */ }
    }
    return checkpoints.sort((left, right) => right.createdAt - left.createdAt)
  }

  async rollback(installationId: string, bindingId: string, checkpointId: string, rootPath: string): Promise<{ restored: string[] }> {
    const directory = this.#directory(installationId, bindingId, checkpointId)
    const metaFile = path.join(directory, "checkpoint.json")
    let meta: ProjectCheckpointMeta
    try {
      meta = JSON.parse(await readFile(metaFile, "utf8")) as ProjectCheckpointMeta
    } catch {
      throw new Error("检查点不存在或已被清理。")
    }
    if (meta.checkpointId !== checkpointId || meta.installationId !== installationId || meta.bindingId !== bindingId) throw new Error("检查点数据无效。")
    const root = await realpath(rootPath).catch(() => { throw new Error("项目目录不存在或无法访问。") })
    const restored: string[] = []
    for (const [relative, entry] of Object.entries(meta.files)) {
      const cleaned = cleanRelative(relative)
      const target = path.resolve(root, cleaned)
      if (!contains(root, target)) throw new Error("检查点路径越出项目目录。")
      if (entry.existed) {
        const backup = path.join(directory, "files", cleaned)
        const bytes = await readFile(backup)
        const parent = path.dirname(target)
        await mkdir(parent, { recursive: true })
        const actualParent = await realpath(parent)
        if (!contains(root, actualParent)) throw new Error("目标父目录越出项目目录。")
        const existing = await lstat(target).catch(() => undefined)
        if (existing?.isSymbolicLink() === true || existing?.isDirectory() === true) throw new Error(`无法恢复路径：${cleaned}`)
        await writeFile(target, bytes)
        if (entry.mode !== undefined) await chmod(target, entry.mode).catch(() => {})
      } else {
        const existing = await lstat(target).catch(() => undefined)
        if (existing !== undefined) {
          if (existing.isSymbolicLink() || !existing.isFile()) throw new Error(`无法删除非普通文件：${cleaned}`)
          await unlink(target)
        }
      }
      restored.push(cleaned)
    }
    await rm(directory, { recursive: true, force: true })
    return { restored }
  }
}

export class ProjectRunCheckpoint {
  readonly #directory: string
  readonly #meta: ProjectCheckpointMeta
  readonly #metaFile: string
  #serial: Promise<void> = Promise.resolve()
  #totalBytes = 0

  constructor(directory: string, meta: ProjectCheckpointMeta) {
    this.#directory = directory
    this.#meta = meta
    this.#metaFile = path.join(directory, "checkpoint.json")
  }

  get checkpointId(): string { return this.#meta.checkpointId }

  #serialize<T>(operation: () => Promise<T>): Promise<T> {
    const previous = this.#serial
    let release!: () => void
    this.#serial = new Promise<void>(resolve => { release = resolve })
    return previous.then(operation).finally(release)
  }

  async #saveMeta(): Promise<void> {
    await mkdir(this.#directory, { recursive: true, mode: 0o700 })
    const temporary = `${this.#metaFile}.${randomUUID()}.tmp`
    try {
      await writeFile(temporary, `${JSON.stringify(this.#meta, null, 2)}\n`, { mode: 0o600, flag: "wx" })
      await rename(temporary, this.#metaFile)
    } finally { await unlink(temporary).catch(() => {}) }
  }

  async capturePaths(relativePaths: readonly string[]): Promise<void> {
    await this.#serialize(async () => {
      if (Object.keys(this.#meta.files).length + relativePaths.length > maxCheckpointFiles) throw new Error("检查点文件数量超过上限。")
      const root = await realpath(this.#meta.rootPath)
      for (const raw of relativePaths) {
        const cleaned = cleanRelative(raw)
        if (this.#meta.files[cleaned] !== undefined) continue
        if (sensitiveFile.test(path.basename(cleaned))) throw new Error("拒绝为敏感环境文件创建检查点。")
        const target = path.resolve(root, cleaned)
        if (!contains(root, target)) throw new Error("检查点路径越出项目目录。")
        const info = await lstat(target).catch(() => undefined)
        if (info?.isSymbolicLink() === true) throw new Error("项目操作拒绝符号链接。")
        if (info !== undefined && !info.isFile()) throw new Error("只能为普通文件创建检查点。")
        if (info !== undefined) {
          if (info.size > maxCheckpointFileBytes) throw new Error("单个文件超过检查点备份上限。")
          if (this.#totalBytes + info.size > maxCheckpointTotalBytes) throw new Error("本次运行需要备份的文件总大小超过检查点上限。")
          const bytes = await readFile(target)
          const backup = path.join(this.#directory, "files", cleaned)
          await mkdir(path.dirname(backup), { recursive: true, mode: 0o700 })
          await writeFile(backup, bytes, { mode: 0o600 })
          this.#totalBytes += bytes.byteLength
          this.#meta.files[cleaned] = { existed: true, mode: info.mode, size: bytes.byteLength }
        } else {
          this.#meta.files[cleaned] = { existed: false }
        }
        await this.#saveMeta()
      }
    })
  }
}
