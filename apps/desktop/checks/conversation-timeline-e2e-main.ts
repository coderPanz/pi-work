import assert from "node:assert/strict"
import { mkdtemp, rm, writeFile } from "node:fs/promises"
import { createServer } from "node:http"
import os from "node:os"
import path from "node:path"
import { pathToFileURL } from "node:url"
import { app, BrowserWindow } from "electron"
import type { IpcChannel, IpcRequest, ViewSnapshot } from "@pi/shared-types"

import { DesktopRuntime } from "../src/main/runtime.ts"

app.on("window-all-closed", () => {})
const png = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII="
const waitFor = async (predicate: () => boolean | Promise<boolean>, message: string): Promise<void> => {
  const deadline = Date.now() + 15_000
  while (Date.now() < deadline) {
    if (await predicate()) return
    await new Promise(resolve => setTimeout(resolve, 40))
  }
  throw new Error(message)
}

async function run(): Promise<void> {
  const root = await mkdtemp(path.join(os.tmpdir(), "pi-timeline-"))
  let requests = 0
  const server = createServer((request, response) => {
    request.resume()
    request.on("end", () => {
      requests += 1
      const first = requests === 1
      const events = [
        { type: "message_start", message: { id: `msg_${requests}`, type: "message", role: "assistant", content: [], model: "test-timeline", stop_reason: null, stop_sequence: null, usage: { input_tokens: 10, output_tokens: 1 } } },
        ...(first ? [
          { type: "content_block_start", index: 0, content_block: { type: "tool_use", id: "timeline-call", name: "bash", input: {} } },
          { type: "content_block_delta", index: 0, delta: { type: "input_json_delta", partial_json: JSON.stringify({ command: "printf timeline-start; sleep 2; printf timeline-finish" }) } },
        ] : [
          { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } },
          { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "操作已经完成。" } },
        ]),
        { type: "content_block_stop", index: 0 },
        { type: "message_delta", delta: { stop_reason: first ? "tool_use" : "end_turn", stop_sequence: null }, usage: { output_tokens: 5 } },
        { type: "message_stop" },
      ]
      response.writeHead(200, { "content-type": "text/event-stream" })
      response.end(events.map(event => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`).join(""))
    })
  })
  let runtime: DesktopRuntime | undefined
  let window: BrowserWindow | undefined
  try {
    await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve))
    process.env["ANTHROPIC_MODEL"] = "test-timeline"
    process.env["ANTHROPIC_API_KEY"] = "test-key"
    process.env["ANTHROPIC_BASE_URL"] = `http://127.0.0.1:${(server.address() as { port: number }).port}`
    await app.whenReady()
    const options = { dataDir: path.join(root, "data"), publish: () => {}, appVersion: "test", platform: process.platform, versions: { electron: process.versions.electron, node: process.versions.node, chrome: process.versions.chrome } }
    runtime = await DesktopRuntime.open(options)
    async function invoke<K extends IpcChannel>(channel: K, request: IpcRequest<K>) {
      const result = await runtime!.router.handle(channel, request)
      if (!result.ok) throw new Error(`${result.error.code}: ${result.error.message}`)
      return result.value
    }
    const ui = process.env["PI_TIMELINE_UI"]
    const css = process.env["PI_TIMELINE_CSS"]
    assert.ok(ui && css)
    const html = path.join(root, "index.html")
    await writeFile(html, `<!doctype html><link rel="stylesheet" href="${pathToFileURL(css).href}"><div id="root"></div><script src="${pathToFileURL(ui).href}"></script>`)
    window = new BrowserWindow({ show: false, width: 900, height: 700, webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true } })
    await window.loadFile(html)
    const web = window.webContents
    await waitFor(async () => await web.executeJavaScript("typeof window.timelineCheck?.setSnapshot === 'function'") as boolean, "测试界面未加载")
    const setSnapshot = async (snapshot: ViewSnapshot): Promise<void> => { await web.executeJavaScript(`window.timelineCheck.setSnapshot(${JSON.stringify(snapshot)})`) }
    const { conversationId } = await invoke("conv.create", {})
    await invoke("conv.submit", { conversationId, text: "运行命令", images: [] })
    let live: ViewSnapshot | undefined
    await waitFor(async () => {
      const current = (await invoke("conv.open", { conversationId })).snapshot
      const tools = current.docs["pi.live"]?.["tools"]
      if (!Array.isArray(tools) || !JSON.stringify(tools).includes("timeline-start")) return false
      live = current
      return true
    }, "没有收到真实工具实时输出")
    assert.ok(live)
    await setSnapshot(live)
    await waitFor(async () => await web.executeJavaScript("document.querySelectorAll('[data-tool-call-id]').length === 1") as boolean, "实时调用未展示")
    assert.equal(await web.executeJavaScript("document.querySelector('[aria-label=\"执行与思考详情\"]').open"), false, "执行与思考应默认收起")
    assert.equal(await web.executeJavaScript("document.querySelector('[data-tool-call-id] button').getAttribute('aria-expanded')"), "false", "命令详情应默认收起")
    await web.executeJavaScript("document.querySelector('[aria-label=\"执行与思考详情\"] > summary').click()")
    assert.equal(await web.executeJavaScript("document.querySelector('[aria-label=\"执行与思考详情\"]').open"), true, "用户点击后应展开执行与思考")
    assert.equal(await web.executeJavaScript("document.querySelector('[data-tool-call-id] button').textContent.includes('执行中')"), true)
    await web.executeJavaScript("document.querySelector('[data-tool-call-id] button').click()")
    assert.equal(await web.executeJavaScript("document.querySelector('[data-tool-call-id]').textContent.includes('timeline-start')"), true)
    await waitFor(async () => (await invoke("conv.submission", { conversationId }))?.status === "done", "真实工具调用未完成")
    const finished = (await invoke("conv.open", { conversationId })).snapshot
    await setSnapshot(finished)
    await waitFor(async () => await web.executeJavaScript("document.querySelector('[data-tool-call-id]')?.textContent.includes('timeline-finish')") as boolean, "历史结果未接替实时输出")
    assert.equal(await web.executeJavaScript("document.querySelectorAll('[data-tool-call-id]').length"), 1, "同一调用不能重复")
    assert.equal(await web.executeJavaScript("document.querySelector('[aria-label=\"执行与思考详情\"]').open"), true, "实时切换到历史时应保留用户手动展开状态")
    assert.equal(await web.executeJavaScript("document.querySelector('[data-tool-call-id] button').getAttribute('aria-expanded')"), "true", "实时切换到历史时应保留展开状态")
    assert.equal(await web.executeJavaScript("document.querySelector('[data-tool-call-id] button').textContent.includes('成功')"), true)
    assert.equal(await web.executeJavaScript("document.querySelector('[aria-label=\"会话内容\"]').textContent.includes('操作已经完成。')"), true)
    await runtime.close()
    runtime = await DesktopRuntime.open(options)
    const restored = (await invoke("conv.open", { conversationId })).snapshot
    await setSnapshot({ ...restored, conversation: { id: conversationId + 100 } })
    await setSnapshot(restored)
    await waitFor(async () => await web.executeJavaScript("document.querySelectorAll('[data-tool-call-id]').length === 1") as boolean, "切换会话或重启后未恢复记录")
    assert.equal(await web.executeJavaScript("document.querySelector('[aria-label=\"执行与思考详情\"]').open"), false, "重新进入会话后执行与思考应恢复默认收起")
    await web.executeJavaScript("document.querySelector('[aria-label=\"执行与思考详情\"] > summary').click()")
    await web.executeJavaScript("document.querySelector('[data-tool-call-id] button').click()")
    assert.equal(await web.executeJavaScript("document.querySelector('[data-tool-call-id]').textContent.includes('timeline-finish')"), true)

    const fixture: ViewSnapshot = {
      conversation: { id: 999 }, docs: {}, entries: [
        { id: 1, conversationId: 999, kind: "pi.user", model: [{ role: "user", content: "检查项目" }] },
        { id: 2, conversationId: 999, kind: "pi.assistant", model: [{ role: "assistant", content: [
          { type: "thinking", thinking: "模型提供的思考" }, { type: "thinking", thinking: "不应显示", redacted: true },
          { type: "toolCall", id: "read-1", name: "read", arguments: { path: "README.md" } },
          { type: "toolCall", id: "fail-1", name: "bash", arguments: { command: "exit 3" } },
        ] }] },
        { id: 3, conversationId: 999, kind: "pi.tool-result", model: [{ role: "toolResult", toolCallId: "fail-1", toolName: "bash", content: [{ type: "text", text: "exit code 3" }], isError: true }] },
        { id: 4, conversationId: 999, kind: "pi.tool-result", model: [{ role: "toolResult", toolCallId: "read-1", toolName: "read", content: [{ type: "text", text: "文件内容" }], isError: false }] },
        { id: 5, conversationId: 999, kind: "pi.assistant", model: [{ role: "assistant", content: [{ type: "text", text: "检查结束。" }] }] },
      ],
    }
    await setSnapshot(fixture)
    await waitFor(async () => await web.executeJavaScript("document.querySelectorAll('[data-tool-call-id]').length === 2") as boolean, "并行调用未展示")
    assert.equal(await web.executeJavaScript("document.querySelectorAll('[aria-label=\"执行与思考详情\"]').length"), 1, "连续的执行与思考应合并为一个摘要")
    assert.deepEqual(await web.executeJavaScript("[...document.querySelectorAll('[data-tool-call-id]')].map(el => el.getAttribute('data-tool-call-id'))"), ["read-1", "fail-1"], "应按调用顺序而不是结果顺序展示")
    assert.equal(await web.executeJavaScript("document.querySelector('[aria-label=\"执行与思考详情\"]').open"), false, "多工具执行过程应默认收起")
    assert.equal(await web.executeJavaScript("document.querySelector('[data-tool-call-id=\"fail-1\"] button').getAttribute('aria-expanded')"), "false", "失败调用应默认折叠")
    assert.equal(await web.executeJavaScript("document.querySelector('[data-tool-call-id=\"fail-1\"]').textContent.includes('exit code 3')"), false, "失败详情不应默认展示")
    assert.equal(await web.executeJavaScript("document.body.textContent.includes('不应显示')"), false, "不得展示被隐藏的思考内容")
    await web.executeJavaScript("document.querySelector('[aria-label=\"执行与思考详情\"] > summary').click()")
    await web.executeJavaScript("document.querySelector('[data-tool-call-id=\"read-1\"] button').click()")
    await web.executeJavaScript("[...document.querySelectorAll('[data-tool-call-id=\"read-1\"] button')].find(el => el.textContent === '复制路径').click()")
    assert.deepEqual(await web.executeJavaScript("window.timelineCheck.copied"), ["README.md"])
    if (process.env["PI_TIMELINE_SCREENSHOT"] !== undefined) await writeFile(process.env["PI_TIMELINE_SCREENSHOT"], (await web.capturePage()).toPNG())
    window.show()
    window.focus()
    web.focus()
    await web.executeJavaScript("document.querySelector('[aria-label=\"执行与思考详情\"] > summary').focus()")
    assert.equal(await web.executeJavaScript("document.activeElement?.tagName"), "SUMMARY")
    web.sendInputEvent({ type: "keyDown", keyCode: "Enter" })
    web.sendInputEvent({ type: "char", keyCode: "Enter" })
    web.sendInputEvent({ type: "keyUp", keyCode: "Enter" })
    await waitFor(async () => await web.executeJavaScript("!document.querySelector('[aria-label=\"执行与思考详情\"]').open") as boolean, "操作组应可通过键盘折叠")
    window.hide()
    await setSnapshot({ ...fixture })
    assert.equal(await web.executeJavaScript("document.querySelector('[aria-label=\"执行与思考详情\"]').open"), false, "快照刷新不应重置手动折叠状态")
    const queued: ViewSnapshot = {
      conversation: { id: 1003 },
      docs: {
        "pi.inbox": {
          items: [
            { id: 99, mode: "followUp", content: [{ type: "text", text: "去掉" }, { type: "image", mimeType: "image/png", data: png }] },
            { id: 100, mode: "followUp", content: [{ type: "image", mimeType: "image/png", data: png }] },
            { id: 101, mode: "write", entry: { kind: "app.note", data: "user opened a file" } },
          ],
        },
      },
      entries: [],
    }
    await setSnapshot(queued)
    await waitFor(async () => await web.executeJavaScript('document.querySelectorAll(\'[data-queued-id] img\').length === 2') as boolean, "排队消息图片未渲染")
    const queuedLayout = await web.executeJavaScript(`(() => {
      const mixed = document.querySelector('[data-queued-id="99"]');
      const imageOnly = document.querySelector('[data-queued-id="100"]');
      const record = document.querySelector('[data-queued-id="101"]');
      const thumbnail = mixed.querySelector('button');
      const picture = thumbnail.querySelector('img');
      const bubble = mixed.querySelector('p');
      const thumbRect = thumbnail.getBoundingClientRect();
      const bubbleRect = bubble.getBoundingClientRect();
      return {
        src: picture.src,
        width: thumbRect.width,
        height: thumbRect.height,
        fit: getComputedStyle(picture).objectFit,
        above: thumbRect.bottom <= bubbleRect.top,
        text: bubble.textContent,
        imageOnlyBubble: imageOnly.querySelector('p') === null,
        record: record.textContent,
        placeholder: document.querySelector('[aria-label="排队消息"]').textContent.includes('[1 张图片]'),
      };
    })()`)
    assert.deepEqual(queuedLayout, {
      src: `data:image/png;base64,${png}`,
      width: 80,
      height: 80,
      fit: "cover",
      above: true,
      text: "去掉",
      imageOnlyBubble: true,
      record: "（记录）",
      placeholder: false,
    }, "排队图片应和已发送图片一样展示，纯图片不显示空气泡，记录项应保留提示")
    await web.executeJavaScript('document.querySelector(\'[data-queued-id="99"] button\').focus(); document.activeElement.click()')
    await waitFor(async () => await web.executeJavaScript('!!document.querySelector(\'[role="dialog"][aria-label="图片预览"]\')') as boolean, "排队消息原图预览未打开")
    assert.equal(await web.executeJavaScript('document.querySelector(\'[role="dialog"] img\').src'), `data:image/png;base64,${png}`, "排队消息预览应使用原始图片")
    await web.executeJavaScript('document.querySelector(\'[aria-label="关闭图片预览"]\').click()')
    await waitFor(async () => await web.executeJavaScript('!document.querySelector(\'[role="dialog"]\')') as boolean, "排队消息原图预览应可关闭")
    assert.equal(await web.executeJavaScript('document.activeElement.getAttribute("aria-label")'), "查看排队消息的图片 1", "关闭预览应恢复缩略图焦点")
    const active: ViewSnapshot = {
      conversation: { id: 1000 },
      docs: { "pi.live": { run: { taskId: 1, inputs: [] }, tools: [{ callId: "pending-1", name: "bash", status: "running", output: "部分输出" }], generation: { message: { content: [
        { type: "text", text: "先说一句" }, { type: "thinking", thinking: "后续思考" }, { type: "text", text: "接着说" },
      ] } } } },
      entries: [{ id: 1, conversationId: 1000, kind: "pi.assistant", model: [{ role: "assistant", content: [{ type: "toolCall", id: "pending-1", name: "bash", arguments: { command: "sleep 1" } }] }] }],
    }
    await setSnapshot(active)
    await waitFor(async () => await web.executeJavaScript("!!document.querySelector('[data-tool-call-id=\"pending-1\"]')") as boolean, "运行中调用未展示")
    const order = await web.executeJavaScript("[...document.querySelector('[aria-label=\"会话内容\"]').children[0].children].map(el => el.textContent)") as string[]
    assert.ok(order.findIndex(text => text.includes("正在生成")) < order.findIndex(text => text.includes("正在思考")), "流式文本和思考应按模型返回的顺序展示")
    assert.equal(await web.executeJavaScript("document.querySelector('[data-tool-call-id=\"pending-1\"]').closest('details').open"), false, "新开始的执行过程应默认收起")
    assert.equal(await web.executeJavaScript("document.querySelector('[data-tool-call-id=\"pending-1\"] button').getAttribute('aria-expanded')"), "false")
    await web.executeJavaScript("document.querySelector('[data-tool-call-id=\"pending-1\"]').closest('details').querySelector('summary').click()")
    assert.equal(await web.executeJavaScript("document.querySelector('[data-tool-call-id=\"pending-1\"]').closest('details').open"), true, "运行中应允许用户手动展开执行过程")
    await web.executeJavaScript("document.querySelector('[data-tool-call-id=\"pending-1\"]').closest('details').querySelector('summary').click()")
    assert.equal(await web.executeJavaScript("document.querySelector('[data-tool-call-id=\"pending-1\"]').closest('details').open"), false, "运行中应允许用户手动折叠执行过程")
    const failed: ViewSnapshot = { ...active, docs: {}, entries: [...active.entries, { id: 2, conversationId: 1000, kind: "pi.tool-result", model: [{ role: "toolResult", toolCallId: "pending-1", toolName: "bash", content: [{ type: "text", text: "运行失败" }], isError: true }] }] }
    await setSnapshot(failed)
    await waitFor(async () => await web.executeJavaScript("document.querySelector('[data-tool-call-id=\"pending-1\"]')?.textContent.includes('失败')") as boolean, "运行中调用未显示失败状态")
    assert.equal(await web.executeJavaScript("document.querySelector('[data-tool-call-id=\"pending-1\"] button').getAttribute('aria-expanded')"), "false", "运行中失败时不应自动展开详情")
    assert.equal(await web.executeJavaScript("document.querySelector('[data-tool-call-id=\"pending-1\"]').closest('details').open"), false, "失败不应重新展开用户已折叠的执行过程")
    const cancelled: ViewSnapshot = { ...failed, entries: [failed.entries[0]!, { ...failed.entries[1]!, data: { diagnostics: [{ code: "aborted" }] } }] }
    await setSnapshot(cancelled)
    await waitFor(async () => await web.executeJavaScript("document.querySelector('[data-tool-call-id=\"pending-1\"]').textContent.includes('已取消')") as boolean, "明确取消时应显示已取消")
    const progress: ViewSnapshot = {
      conversation: { id: 1001 }, docs: {}, entries: [
        { id: 1, conversationId: 1001, kind: "pi.assistant", model: [{ role: "assistant", content: [{ type: "toolCall", id: "progress-1", name: "report_subapp_progress", arguments: { sourceDirectory: "subapps/example" } }] }] },
        { id: 2, conversationId: 1001, kind: "pi.tool-result", model: [{ role: "toolResult", toolCallId: "progress-1", toolName: "report_subapp_progress", content: [], isError: false, details: { sourceDirectory: "subapps/example", phase: "building", status: "started", description: "正在构建" } }] },
      ],
    }
    await setSnapshot(progress)
    await waitFor(async () => await web.executeJavaScript("!!document.querySelector('[aria-label=\"SubApp 创建进度\"]')") as boolean, "SubApp 创建进度应保持显示")
    assert.equal(await web.executeJavaScript("document.querySelectorAll('[data-tool-call-id]').length"), 0, "进度上报不应重复出现在工具时间线")

    const changesFixture: ViewSnapshot = {
      conversation: { id: 1002 }, docs: {}, entries: [
        { id: 1, conversationId: 1002, kind: "pi.user", model: [{ role: "user", content: "上一轮" }] },
        { id: 2, conversationId: 1002, kind: "pi.assistant", model: [{ role: "assistant", content: [{ type: "toolCall", id: "old", name: "write", arguments: { path: "old.txt" } }] }] },
        { id: 3, conversationId: 1002, kind: "pi.tool-result", model: [{ role: "toolResult", toolCallId: "old", isError: false }] },
        { id: 4, conversationId: 1002, kind: "pi.user", model: [{ role: "user", content: "本轮" }] },
        { id: 5, conversationId: 1002, kind: "pi.assistant", model: [{ role: "assistant", content: [
          { type: "toolCall", id: "read", name: "read", arguments: { path: "read.txt" } },
          { type: "toolCall", id: "failed-write", name: "write", arguments: { path: "failed.txt" } },
          { type: "toolCall", id: "write", name: "write", arguments: { path: "new.txt" } },
          { type: "toolCall", id: "patch", name: "apply_patch", arguments: { patches: [{ path: "edited.txt", content: "new" }] } },
        ] }] },
        ...([["read", false], ["failed-write", true], ["write", false], ["patch", false]] as const).map(([id, isError], index) => ({ id: 6 + index, conversationId: 1002, kind: "pi.tool-result", model: [{ role: "toolResult", toolCallId: id, isError }] })),
      ],
    }
    const nonGit = { submissionId: 4, repo: false, files: [], truncated: false }
    await web.executeJavaScript(`window.timelineCheck.setChanges(${JSON.stringify(nonGit)})`)
    await setSnapshot({ ...changesFixture, docs: { "pi.live": { run: { taskId: 1, inputs: [] } } } })
    await waitFor(async () => await web.executeJavaScript("document.body.textContent.includes('正在处理')") as boolean, "运行状态未显示")
    assert.equal(await web.executeJavaScript("!!document.querySelector('section[aria-label=\"本轮改动\"]')"), false, "运行中不能显示改动摘要")
    await setSnapshot(changesFixture)
    await waitFor(async () => await web.executeJavaScript("!!document.querySelector('section[aria-label=\"本轮改动\"]')") as boolean, "完成的写入应显示摘要")
    await web.executeJavaScript("document.querySelector('section[aria-label=\"本轮改动\"] button').click()")
    const changeText = await web.executeJavaScript("document.querySelector('section[aria-label=\"本轮改动\"]').textContent") as string
    assert.ok(changeText.includes("2 个文件") && changeText.includes("new.txt") && changeText.includes("edited.txt"))
    assert.ok(!changeText.includes("old.txt") && !changeText.includes("read.txt") && !changeText.includes("failed.txt"), "不能把历史、读取和失败的写入算作本轮改动")
    await setSnapshot({ ...changesFixture, entries: changesFixture.entries.slice(0, 6) })
    await waitFor(async () => await web.executeJavaScript("!document.querySelector('section[aria-label=\"本轮改动\"]')") as boolean, "没有成功写入时不能显示摘要")
    const gitChanges = { submissionId: 4, repo: true, files: [{ path: "src/a.ts", added: 3, removed: 1, binary: false }], truncated: false }
    await web.executeJavaScript(`window.timelineCheck.setChanges(${JSON.stringify(gitChanges)})`)
    await waitFor(async () => await web.executeJavaScript("document.querySelector('section[aria-label=\"本轮改动\"]')?.textContent.includes('+3')") as boolean, "Git 改动统计未显示")
    await web.executeJavaScript("window.timelineCheck.setChanges(undefined)")
    await waitFor(async () => await web.executeJavaScript("!document.querySelector('section[aria-label=\"本轮改动\"]')") as boolean, "统计加载时不能用旧路径显示摘要")
    await writeFile(process.env["PI_TIMELINE_DONE"]!, "ok")
    console.log("✓ 对话执行时间线：真实工具实时输出、持久化恢复、排序和折叠交互通过")
  } finally {
    window?.destroy()
    await runtime?.close()
    await new Promise<void>(resolve => server.close(() => resolve()))
    await rm(root, { recursive: true, force: true })
  }
}
void run().then(() => app.exit(0), error => { console.error(error); app.exit(1) })
