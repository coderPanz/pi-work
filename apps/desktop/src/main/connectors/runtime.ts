import { spawn } from "node:child_process"

import { Compile } from "typebox/compile"
import type { ConnectorDefinition, ConnectorInvokeResult, ConnectorToolDefinition } from "@pi/shared-types"

import { toToolSchema } from "../subapps/agent-tools.ts"
import { ConnectorError } from "./store.ts"

const placeholderPattern = /\{\{\s*([a-zA-Z0-9_]+)\s*\}\}/g

function argumentValue(value: unknown): string {
  if (typeof value === "string") return value
  if (typeof value === "number" || typeof value === "boolean") return String(value)
  if (value === null || value === undefined) return ""
  return JSON.stringify(value)
}

export function renderToolArgs(tool: ConnectorToolDefinition, input: unknown): string[] {
  const schema = toToolSchema(tool.parameters)
  if (schema === undefined) throw new ConnectorError("invalid_definition", "连接器工具参数 Schema 无法用于校验。")
  const check = Compile(schema)
  if (!check.Check(input)) throw new ConnectorError("invalid_arguments", `工具 ${tool.name} 的参数不符合声明的 Schema。`)
  const data = (typeof input === "object" && input !== null && !Array.isArray(input) ? input : {}) as Record<string, unknown>
  return tool.args.map(template => template.replace(placeholderPattern, (_whole, key: string) => argumentValue(data[key])))
}

export async function invokeLocalCli(input: {
  connector: ConnectorDefinition
  tool: ConnectorToolDefinition
  args: unknown
  signal?: AbortSignal
}): Promise<ConnectorInvokeResult> {
  const argv = renderToolArgs(input.tool, input.args)
  const timeoutMs = input.tool.timeoutMs ?? 30_000
  const maxBytes = input.tool.maxResultBytes ?? 1024 * 1024
  if (input.signal?.aborted) throw new ConnectorError("cancelled", "连接器调用已取消。")
  return await new Promise<ConnectorInvokeResult>((resolve, reject) => {
    const child = spawn(input.connector.executable, argv, { shell: false, windowsHide: true, stdio: ["ignore", "pipe", "pipe"] })
    const stdout: Buffer[] = []
    const stderr: Buffer[] = []
    let stdoutBytes = 0
    let stderrBytes = 0
    let settled = false
    const cleanup = (): void => {
      clearTimeout(timer)
      input.signal?.removeEventListener("abort", onAbort)
    }
    const fail = (error: ConnectorError): void => {
      if (settled) return
      settled = true
      cleanup()
      try { child.kill("SIGKILL") } catch { /* 已退出。 */ }
      reject(error)
    }
    const onAbort = (): void => fail(new ConnectorError("cancelled", "连接器调用已取消。"))
    const timer = setTimeout(() => fail(new ConnectorError("timeout", `连接器调用超过 ${timeoutMs} 毫秒。`)), timeoutMs)
    input.signal?.addEventListener("abort", onAbort, { once: true })
    child.stdout.on("data", (chunk: Buffer) => {
      stdoutBytes += chunk.byteLength
      if (stdoutBytes > maxBytes) { fail(new ConnectorError("output_too_large", "连接器输出超过大小限制。")); return }
      stdout.push(chunk)
    })
    child.stderr.on("data", (chunk: Buffer) => {
      stderrBytes += chunk.byteLength
      if (stderrBytes > maxBytes) { fail(new ConnectorError("output_too_large", "连接器错误输出超过大小限制。")); return }
      stderr.push(chunk)
    })
    child.once("error", error => fail(new ConnectorError("spawn_failed", `无法执行连接器入口：${error.message}`)))
    child.once("close", code => {
      if (settled) return
      settled = true
      cleanup()
      const out = Buffer.concat(stdout).toString("utf8")
      const err = Buffer.concat(stderr).toString("utf8")
      let json: unknown
      if (out.trim() !== "") { try { json = JSON.parse(out) } catch { /* 非 JSON 输出保留文本。 */ } }
      resolve({ exitCode: code ?? -1, stdout: out, stderr: err, ...(json === undefined ? {} : { json }) })
    })
  })
}
