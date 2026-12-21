import { spawn } from "node:child_process"
import { constants } from "node:fs"
import { access, realpath, stat } from "node:fs/promises"
import path from "node:path"

export type LocalProcessFailure = "spawn" | "timeout" | "aborted" | "output-limit"

export class LocalProcessError extends Error {
  readonly kind: LocalProcessFailure

  constructor(kind: LocalProcessFailure) {
    super(kind === "spawn" ? "无法启动本地程序。" : kind === "timeout" ? "本地程序执行超时。" : kind === "aborted" ? "本地程序执行已取消。" : "本地程序输出超过大小限制。")
    this.name = "LocalProcessError"
    this.kind = kind
  }
}

export type LocalProcessResult = {
  readonly stdout: Buffer
  readonly stderr: Buffer
  readonly exitCode: number | null
  readonly signal: NodeJS.Signals | null
}

type ResolveExecutableOptions = {
  /** 显式配置后只尝试此路径；失效时不回退到另一份安装。 */
  readonly executablePath?: string
  /** 可注入的候选路径，用于受控宿主与验证环境。 */
  readonly candidatePaths?: readonly string[]
  readonly pathValue?: string
  readonly fallbackDirectories?: readonly string[]
}

async function accessibleExecutable(candidate: string): Promise<string | undefined> {
  if (!path.isAbsolute(candidate)) return undefined
  try {
    if (!(await stat(candidate)).isFile()) return undefined
    await access(candidate, constants.X_OK)
    return await realpath(candidate)
  } catch {
    return undefined
  }
}

function executableNames(name: string): readonly string[] {
  if (path.extname(name) !== "") return [name]
  // Windows batch files require shell invocation; only resolve directly executable formats.
  return process.platform === "win32" ? [`${name}.exe`, `${name}.com`] : [name]
}

/** Resolve only an explicit path or an executable found in absolute PATH entries. */
export async function resolveLocalExecutable(name: string, options: ResolveExecutableOptions = {}): Promise<string | undefined> {
  if (options.executablePath !== undefined) return await accessibleExecutable(options.executablePath)

  if (options.candidatePaths !== undefined) {
    for (const candidate of options.candidatePaths) {
      const resolved = await accessibleExecutable(candidate)
      if (resolved !== undefined) return resolved
    }
    return undefined
  }

  const directories = [
    ...(options.pathValue ?? process.env["PATH"] ?? "").split(path.delimiter).filter(directory => directory !== "" && path.isAbsolute(directory)),
    ...(options.fallbackDirectories ?? []).filter(path.isAbsolute),
  ]
  const uniqueDirectories = [...new Set(directories)]
  for (const directory of uniqueDirectories) {
    for (const fileName of executableNames(name)) {
      const resolved = await accessibleExecutable(path.join(directory, fileName))
      if (resolved !== undefined) return resolved
    }
  }
  return undefined
}

export type RunLocalProcessOptions = {
  readonly cwd: string
  readonly env: NodeJS.ProcessEnv
  readonly signal?: AbortSignal
  readonly timeoutMs: number
  readonly maxOutputBytes: number
}

/** Run a resolved executable without a shell and bound its lifetime and combined output. */
export async function runLocalProcess(executable: string, args: readonly string[], options: RunLocalProcessOptions): Promise<LocalProcessResult> {
  if (options.signal?.aborted) throw new LocalProcessError("aborted")

  return await new Promise<LocalProcessResult>((resolve, reject) => {
    const child = spawn(executable, [...args], {
      shell: false,
      windowsHide: true,
      cwd: options.cwd,
      env: options.env,
      stdio: ["ignore", "pipe", "pipe"],
    })
    const stdout: Buffer[] = []
    const stderr: Buffer[] = []
    let outputBytes = 0
    let failure: LocalProcessError | undefined
    let settled = false
    let forceKill: ReturnType<typeof setTimeout> | undefined
    const stop = (kind: LocalProcessFailure): void => {
      if (failure !== undefined) return
      failure = new LocalProcessError(kind)
      child.kill("SIGTERM")
      forceKill = setTimeout(() => child.kill("SIGKILL"), 1_000)
    }
    const cancel = (): void => stop("aborted")
    const timer = setTimeout(() => stop("timeout"), options.timeoutMs)
    const cleanup = (): void => {
      clearTimeout(timer)
      if (forceKill !== undefined) clearTimeout(forceKill)
      options.signal?.removeEventListener("abort", cancel)
    }
    const collect = (target: Buffer[], chunk: Buffer): void => {
      if (failure !== undefined) return
      outputBytes += chunk.length
      if (outputBytes > options.maxOutputBytes) {
        stop("output-limit")
        return
      }
      target.push(chunk)
    }

    options.signal?.addEventListener("abort", cancel, { once: true })
    if (options.signal?.aborted) cancel()
    child.stdout?.on("data", (chunk: Buffer) => collect(stdout, chunk))
    child.stderr?.on("data", (chunk: Buffer) => collect(stderr, chunk))
    child.once("error", () => {
      cleanup()
      if (settled) return
      settled = true
      reject(new LocalProcessError("spawn"))
    })
    child.once("close", (exitCode, signal) => {
      cleanup()
      if (settled) return
      settled = true
      if (failure !== undefined) {
        reject(failure)
        return
      }
      resolve({ stdout: Buffer.concat(stdout), stderr: Buffer.concat(stderr), exitCode, signal })
    })
  })
}
