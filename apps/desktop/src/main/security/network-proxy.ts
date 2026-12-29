/** 宿主本地 HTTP/HTTPS 代理：按网络安全规则放行、重定向重判并写入审计。 */
import http from "node:http"
import net from "node:net"

import type { SecurityAction } from "@pi/shared-types"
import type { SecurityAuditInput } from "@pi/core"

export type NetworkPolicyDecision = { readonly action: SecurityAction; readonly detail?: string }

export class HostNetworkProxy {
  readonly #evaluate: (url: string) => Promise<NetworkPolicyDecision>
  readonly #audit: (entry: SecurityAuditInput) => void
  #server: http.Server | undefined
  #port = 0

  constructor(input: {
    readonly evaluate: (url: string) => Promise<NetworkPolicyDecision>
    readonly audit: (entry: SecurityAuditInput) => void
  }) {
    this.#evaluate = input.evaluate
    this.#audit = input.audit
  }

  get port(): number { return this.#port }
  get url(): string { return `http://127.0.0.1:${this.#port}` }

  async start(): Promise<void> {
    if (this.#server !== undefined) return
    const server = http.createServer((req, res) => { void this.#handleHttp(req, res) })
    server.on("connect", (req, socket, head) => { void this.#handleConnect(req, socket as net.Socket, head) })
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject)
      server.listen(0, "127.0.0.1", () => { server.off("error", reject); resolve() })
    })
    const address = server.address()
    if (address === null || typeof address === "string") { server.close(); throw new Error("本地网络代理未取得端口。") }
    this.#port = address.port
    this.#server = server
  }

  async stop(): Promise<void> {
    const server = this.#server
    this.#server = undefined
    if (server === undefined) return
    await new Promise<void>(resolve => server.close(() => resolve()))
  }

  async #allowed(url: string, target: string): Promise<boolean> {
    const decision = await this.#evaluate(url).catch(() => ({ action: "deny" as const, detail: "网络规则解析失败。" }))
    const result = decision.action === "allow" ? "allowed" : "blocked"
    this.#audit({ kind: "network", action: decision.action, target, result, ...(decision.detail === undefined ? {} : { detail: decision.detail }) })
    return decision.action === "allow"
  }

  async #handleHttp(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    try {
      let target = req.url ?? ""
      if (!/^https?:\/\//i.test(target)) {
        const host = req.headers.host
        if (host === undefined) { res.writeHead(400); res.end("缺少目标地址。"); return }
        target = `http://${host}${target.startsWith("/") ? target : `/${target}`}`
      }
      let current = target
      const method = req.method ?? "GET"
      const chunks: Buffer[] = []
      for await (const chunk of req) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk))
      const body = chunks.length === 0 ? undefined : Buffer.concat(chunks)
      const initial = new URL(current)
      let previousOrigin = initial.origin
      for (let hop = 0; hop < 5; hop += 1) {
        const url = new URL(current)
        if (url.protocol !== "http:" && url.protocol !== "https:") {
          res.writeHead(403, { "content-type": "text/plain; charset=utf-8" })
          res.end("网络代理只允许 HTTP/HTTPS 请求。")
          return
        }
        if (!await this.#allowed(url.href, url.href)) {
          res.writeHead(403, { "content-type": "text/plain; charset=utf-8" })
          res.end(`网络访问被安全中心拒绝：${url.hostname}`)
          return
        }
        const sameOrigin = url.origin === previousOrigin
        const sensitive = /^(?:authorization|cookie|proxy-authorization|x-api-key|x-auth-token|api-key|access-token|token)$/i
        const requestHeaders = Object.fromEntries(
          Object.entries(req.headers)
            .filter(([key]) => {
              const lower = key.toLowerCase()
              if (["host", "proxy-connection", "connection", "content-length"].includes(lower)) return false
              if (!sameOrigin && sensitive.test(lower)) return false
              return true
            })
            .map(([key, value]) => [key, Array.isArray(value) ? value.join(",") : value ?? ""]),
        )
        const response = await fetch(url, {
          method,
          headers: requestHeaders,
          ...(body === undefined || method === "GET" || method === "HEAD" ? {} : { body }),
          redirect: "manual",
        })
        previousOrigin = url.origin
        const location = response.headers.get("location")
        if (location !== null && response.status >= 300 && response.status < 400 && (method === "GET" || method === "HEAD")) {
          current = new URL(location, url).href
          continue
        }
        const bytes = Buffer.from(await response.arrayBuffer())
        const headers: Record<string, string> = {}
        for (const key of ["content-type", "location", "cache-control", "etag", "last-modified"]) {
          const value = response.headers.get(key)
          if (value !== null) headers[key] = value
        }
        res.writeHead(response.status, headers)
        res.end(bytes)
        return
      }
      res.writeHead(508); res.end("重定向次数过多。")
    } catch (error) {
      res.writeHead(502, { "content-type": "text/plain; charset=utf-8" })
      res.end(`代理请求失败：${error instanceof Error ? error.message : String(error)}`)
    }
  }

  async #handleConnect(req: http.IncomingMessage, client: net.Socket, head: Buffer): Promise<void> {
    const authority = req.url ?? ""
    const [host, rawPort] = authority.split(":")
    const port = Number(rawPort ?? "443")
    if (host === undefined || host === "" || !Number.isInteger(port) || port < 1 || port > 65535) {
      client.end("HTTP/1.1 400 Bad Request\r\n\r\n")
      return
    }
    if (!await this.#allowed(`https://${host}:${port}/`, authority)) {
      client.end("HTTP/1.1 403 Forbidden\r\n\r\n")
      return
    }
    const upstream = net.connect(port, host, () => {
      client.write("HTTP/1.1 200 Connection Established\r\n\r\n")
      if (head.length > 0) upstream.write(head)
      upstream.pipe(client)
      client.pipe(upstream)
    })
    upstream.on("error", () => client.end("HTTP/1.1 502 Bad Gateway\r\n\r\n"))
    client.on("error", () => upstream.destroy())
  }
}
