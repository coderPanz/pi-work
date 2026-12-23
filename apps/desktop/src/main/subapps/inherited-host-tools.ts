import { spawn } from "node:child_process"
import { lstat, mkdir, readFile, readdir, writeFile } from "node:fs/promises"
import os from "node:os"
import path from "node:path"

import type { ScopedAiToolProxies } from "./scoped-tool-proxies.ts"

export type InheritedHostToolProxies = Pick<ScopedAiToolProxies, "hostListDir" | "hostReadText" | "hostWriteText" | "hostEditText" | "hostRunShell">
export type InheritedHostConfirmation = { kind: "write" | "edit" | "shell"; detail: string; signal: AbortSignal }

const maxReadBytes = 2 * 1024 * 1024
const maxShellOutputBytes = 128 * 1024
const shellTimeoutMs = 120_000

const expandHostPath = (workspaceRoot: string, raw: string | undefined): string => {
  const value = raw === undefined ? "" : raw.trim()
  if (value === "" || value === ".") return workspaceRoot
  if (value === "~") return os.homedir()
  if (value.startsWith("~/")) return path.join(os.homedir(), value.slice(2))
  return path.resolve(workspaceRoot, value)
}

const preview = (value: string, max = 1200): string => value.length > max ? `${value.slice(0, max)}\n…（已截断）` : value

const SAFE_SHELL_PROGRAMS = new Set([
  "ls", "pwd", "cat", "head", "tail", "wc", "grep", "rg", "file", "stat", "du", "df", "tree", "which", "whoami",
  "date", "uname", "echo", "printf", "sort", "uniq", "cut", "basename", "dirname", "realpath", "diff", "find", "git",
])
const SAFE_GIT_SUBCOMMANDS = new Set(["status", "log", "diff", "show", "branch", "remote", "rev-parse", "ls-files", "blame", "shortlog", "describe", "show-ref"])

const isReadOnlyShellCommand = (command: string): boolean => {
  if (/[;&|<>`$\n\r]/.test(command)) return false
  const tokens = command.trim().split(/\s+/).filter(Boolean)
  if (tokens.length === 0) return false
  const program = tokens[0]!
  if (!SAFE_SHELL_PROGRAMS.has(program)) return false
  if (program === "git") {
    const subcommand = tokens.slice(1).find(token => !token.startsWith("-"))
    return subcommand !== undefined && SAFE_GIT_SUBCOMMANDS.has(subcommand)
  }
  if (program === "find" && tokens.some(token => token === "-delete" || token === "-exec" || token === "-execdir" || token === "-ok" || token === "-fprint")) return false
  return true
}

export const createInheritedHostToolProxies = (input: {
  workspaceRoot: string
  confirm: (request: InheritedHostConfirmation) => Promise<boolean>
}): InheritedHostToolProxies => {
  const root = path.resolve(input.workspaceRoot)
  const assertAllowed = async (signal: AbortSignal): Promise<void> => {
    signal.throwIfAborted()
  }
  return {
    hostListDir: async (rawPath, signal) => {
      await assertAllowed(signal)
      const target = expandHostPath(root, rawPath)
      const entries = await readdir(target, { withFileTypes: true })
      return entries
        .sort((left, right) => left.name.localeCompare(right.name))
        .slice(0, 800)
        .map(entry => `${entry.name}${entry.isDirectory() ? "/" : ""}`)
    },
    hostReadText: async (rawPath, signal) => {
      await assertAllowed(signal)
      const target = expandHostPath(root, rawPath)
      const info = await lstat(target)
      if (info.isSymbolicLink()) throw new Error("拒绝读取符号链接文件。")
      if (!info.isFile()) throw new Error("只能读取普通文件。")
      if (info.size > maxReadBytes) throw new Error("文件超过 2 MiB 读取上限。")
      const bytes = await readFile(target)
      if (bytes.includes(0)) throw new Error("二进制文件不支持文本读取。")
      return bytes.toString("utf8")
    },
    hostWriteText: async (rawPath, content, signal) => {
      await assertAllowed(signal)
      const target = expandHostPath(root, rawPath)
      const allowed = await input.confirm({ kind: "write", detail: `路径：${target}\n内容字节：${Buffer.byteLength(content, "utf8")}\n\n内容预览：\n${preview(content)}`, signal })
      if (!allowed) throw new Error("文件写入未获确认或已取消。")
      const existing = await lstat(target).catch(() => undefined)
      if (existing?.isDirectory() === true) throw new Error("目标路径是目录。")
      if (existing?.isSymbolicLink() === true) throw new Error("拒绝写入符号链接文件。")
      await mkdir(path.dirname(target), { recursive: true })
      await writeFile(target, content, "utf8")
    },
    hostEditText: async (rawPath, oldText, newText, signal) => {
      await assertAllowed(signal)
      const target = expandHostPath(root, rawPath)
      const allowed = await input.confirm({ kind: "edit", detail: `路径：${target}\n- ${preview(oldText, 500)}\n+ ${preview(newText, 500)}`, signal })
      if (!allowed) throw new Error("文件编辑未获确认或已取消。")
      const current = await readFile(target, "utf8")
      const first = current.indexOf(oldText)
      if (first < 0) throw new Error("oldText 未在文件中找到。")
      if (current.indexOf(oldText, first + oldText.length) >= 0) throw new Error("oldText 在文件中不唯一，请提供更精确的上下文。")
      await writeFile(target, current.slice(0, first) + newText + current.slice(first + oldText.length), "utf8")
    },
    hostRunShell: async (command, signal) => {
      await assertAllowed(signal)
      const trimmed = command.trim()
      if (trimmed.length === 0 || trimmed.length > 4000) throw new Error("命令须为 1–4000 个字符。")
      if (!isReadOnlyShellCommand(trimmed)) {
        const allowed = await input.confirm({ kind: "shell", detail: `工作目录：${root}\n命令：${trimmed}`, signal })
        if (!allowed) throw new Error("命令执行未获确认或已取消。")
      }
      await assertAllowed(signal)
      return await new Promise((resolve, reject) => {
        const detached = process.platform !== "win32"
        const child = spawn("/bin/zsh", ["-lc", trimmed], {
          cwd: root,
          detached,
          shell: false,
          stdio: ["ignore", "pipe", "pipe"],
          env: {
            PATH: ["/opt/homebrew/bin", "/usr/local/bin", "/usr/bin", "/bin", "/usr/sbin", "/sbin", process.env.PATH ?? ""].filter(Boolean).join(":"),
            HOME: process.env.HOME ?? os.homedir(),
            TMPDIR: process.env.TMPDIR ?? "/tmp",
            LANG: "C.UTF-8",
            LC_ALL: "C.UTF-8",
            TERM: "dumb",
          },
        })
        const stdout: Buffer[] = []
        const stderr: Buffer[] = []
        let bytes = 0
        let settled = false
        const stop = (): void => {
          if (detached && child.pid !== undefined) { try { process.kill(-child.pid, "SIGKILL") } catch { /* 已退出。 */ } }
          try { child.kill("SIGKILL") } catch { /* 已退出。 */ }
        }
        const finish = (callback: () => void): void => {
          if (settled) return
          settled = true
          clearTimeout(timer)
          signal.removeEventListener("abort", onAbort)
          callback()
        }
        const onAbort = (): void => { stop(); finish(() => reject(new Error("命令已取消。"))) }
        const timer = setTimeout(() => { stop(); finish(() => reject(new Error("命令执行超时。"))) }, shellTimeoutMs)
        signal.addEventListener("abort", onAbort, { once: true })
        const collect = (target: Buffer[], chunk: Buffer): void => {
          bytes += chunk.length
          if (bytes > maxShellOutputBytes) { stop(); finish(() => reject(new Error("命令输出超过大小限制。"))) }
          else target.push(chunk)
        }
        child.stdout.on("data", (chunk: Buffer) => collect(stdout, chunk))
        child.stderr.on("data", (chunk: Buffer) => collect(stderr, chunk))
        child.once("error", () => finish(() => reject(new Error("无法启动 shell 命令。"))))
        child.once("close", code => finish(() => resolve({ exitCode: code ?? -1, stdout: Buffer.concat(stdout).toString("utf8"), stderr: Buffer.concat(stderr).toString("utf8") })))
      })
    },
  }
}
