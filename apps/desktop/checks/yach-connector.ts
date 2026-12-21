import assert from "node:assert/strict"
import { chmod, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { createElement } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { ToolTimeline } from "../src/renderer/src/components/ToolTimeline.tsx"
import { createPiRegistry } from "../../../packages/core/src/harness/registry.ts"
import { createYachExtension, YachConnector } from "../src/main/yach-connector.ts"

const root = await mkdtemp(path.join(os.tmpdir(), "workpi-yach-check-"))
try {
  const home = path.join(root, "home")
  await mkdir(home, { recursive: true })
  const executable = path.join(home, "yach-cli")
  await writeFile(executable, `#!${process.execPath}\n` + `
const fs = require('node:fs');
const args = process.argv.slice(2);
fs.writeFileSync(process.env.HOME + '/last-command.json', JSON.stringify(args));
if (args.includes('status')) console.log(JSON.stringify({ok:true,data:{app_token_prefix:'secret-token'}}));
else if (args.some(a => a.includes('SLOW'))) { process.on('SIGTERM', () => {}); setInterval(() => {}, 1000); }
else if (args.some(a => a.includes('FAIL'))) { console.error('secret-cli-error'); process.exit(1); }
else console.log(JSON.stringify({ok:true,data:{args, body:'内容😀'.repeat(9000)}}));
`)
  await chmod(executable, 0o700)
  const connector = new YachConnector(root, { home, executables: [executable] })
  await connector.start()
  const timeline = renderToStaticMarkup(createElement(ToolTimeline, {
    tools: [
      { id: "1", name: "yach_search_documents", args: { query: "规范" }, status: "running", output: "", droppedBytes: undefined, droppedLines: undefined },
      { id: "2", name: "yach_read_document", args: {}, status: "success", output: "", droppedBytes: undefined, droppedLines: undefined },
      { id: "3", name: "yach_list_schedule", args: {}, status: "failed", output: "出错", droppedBytes: undefined, droppedLines: undefined },
    ], onOpenFile: () => {}, onCopyPath: () => {},
  }))
  for (const label of ["搜索知音楼文档：规范", "读取知音楼文档", "查询知音楼日程", "执行中", "失败"]) assert.ok(timeline.includes(label))
  assert.equal((timeline.match(/aria-expanded="false"/g) ?? []).length, 3, "工具详情应默认折叠")
  assert.ok(!timeline.includes("调用参数与结果") && !timeline.includes("出错"), "失败工具详情不应默认展示")
  const status = await connector.status()
  assert.deepEqual(status, { enabled: false, mode: "user", installed: true, configured: true, executablePath: await realpath(executable) })
  assert.doesNotMatch(JSON.stringify(status), /secret-token/)
  await assert.rejects(connector.query("search", { query: "test" }), /未开启/)
  const registry = createPiRegistry()
  registry.install(createYachExtension(connector))
  const registered = registry.snapshot().tools().filter(entry => entry.tool.name.startsWith("yach_"))
  assert.deepEqual(registered.map(entry => entry.tool.name).sort(), ["yach_list_schedule", "yach_read_document", "yach_search_documents"])
  const searchTool = registered.find(entry => entry.tool.name === "yach_search_documents")!.tool
  const disabledToolResult = await searchTool.execute({ query: "test" }, {} as never, {} as never)
  assert.match(JSON.stringify(disabledToolResult), /未开启/)
  await connector.configure(true, "user")
  const enabledToolResult = await searchTool.execute({ query: "test" }, {} as never, {} as never)
  assert.match(JSON.stringify(enabledToolResult), /知音楼/)
  const first = await connector.query("document", { id: "--flag-like-id" })
  assert.equal(first["truncated"], true)
  assert.equal(typeof first["nextOffset"], "number")
  const second = await connector.query("document", { id: "--flag-like-id", offset: first["nextOffset"] as number })
  assert.equal(second["offset"], first["nextOffset"])
  assert.doesNotMatch(first["content"] as string, /[\uD800-\uDBFF]$/u)
  let argumentsUsed: string[] = JSON.parse(await readFile(path.join(home, "last-command.json"), "utf8"))
  assert.deepEqual(argumentsUsed, ["--format", "json", "--for-user", "doc", "doc-md", "--kn-node-id=--flag-like-id"])
  await connector.configure(true, "app")
  await connector.query("search", { query: "--query" })
  argumentsUsed = JSON.parse(await readFile(path.join(home, "last-command.json"), "utf8"))
  assert.deepEqual(argumentsUsed, ["--format", "json", "lore", "search", "--search-key=--query", "--page-size", "10", "--page", "1"])
  await connector.query("schedule", { start: 100, end: 200 })
  argumentsUsed = JSON.parse(await readFile(path.join(home, "last-command.json"), "utf8"))
  assert.deepEqual(argumentsUsed, ["--format", "json", "schedule", "list", "--start-time", "100", "--end-time", "200"])
  await assert.rejects(connector.query("search", { query: "a\nb" }), /无效/)
  await assert.rejects(connector.query("schedule", { start: 0, end: 94 * 86400 }), /93 天/)
  await assert.rejects(connector.query("document", { id: "FAIL" }), error => error instanceof Error && !error.message.includes("secret-cli-error"))
  const controller = new AbortController()
  controller.abort()
  await assert.rejects(connector.query("document", { id: "SLOW" }, controller.signal), /取消/)
  const pending = connector.query("document", { id: "SLOW" })
  await new Promise(resolve => setTimeout(resolve, 250))
  await connector.configure(false, "app")
  await assert.rejects(pending, /取消/)
  const restored = new YachConnector(root, { home, executables: [executable] })
  await restored.start()
  assert.equal((await restored.status()).enabled, false)
  assert.equal((await restored.status()).mode, "app")

  await connector.configure(true, "user")
  const monday = new Date()
  monday.setDate(monday.getDate() - (monday.getDay() + 6) % 7)
  const weekStart = [monday.getFullYear(), String(monday.getMonth() + 1).padStart(2, "0"), String(monday.getDate()).padStart(2, "0")].join("-")
  await connector.saveWeeklyDraft({ weekStart, work: "本周工作", results: "工作成果", next: "下周计划", risks: "风险" })
  argumentsUsed = JSON.parse(await readFile(path.join(home, "last-command.json"), "utf8"))
  assert.deepEqual(argumentsUsed.slice(0, 7), ["--format", "json", "--for-user", "okr", "weekly-draft-save", "--weekly-type", "1"])
  const contentArgument = argumentsUsed.find(argument => argument.startsWith("--content="))
  assert.ok(contentArgument)
  assert.deepEqual(JSON.parse(contentArgument.slice("--content=".length)), [
    { type: "weekly", cycle: 1, content: "## 本周工作内容\n\n本周工作\n\n## 工作成果\n\n工作成果" },
    { type: "weekly", cycle: 2, content: "下周计划" },
    { type: "remark", content: "风险" },
  ])
  connector.close(); restored.close()
  console.log("✓ 知音楼连接器：只读命令与普通周报草稿类型、分页、校验、失败脱敏、取消和设置持久化")
} finally {
  await rm(root, { recursive: true, force: true })
}
