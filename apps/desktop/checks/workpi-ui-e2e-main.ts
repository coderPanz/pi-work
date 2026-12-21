import assert from "node:assert/strict"
import { mkdir, writeFile } from "node:fs/promises"
import { createServer } from "node:http"
import path from "node:path"
import { pathToFileURL } from "node:url"
import { app, BrowserWindow } from "electron"

const waitFor = async (predicate: () => boolean | Promise<boolean>, message: string): Promise<void> => {
  const deadline = Date.now() + 15_000
  while (Date.now() < deadline) {
    if (await predicate()) return
    await new Promise(resolve => setTimeout(resolve, 50))
  }
  throw new Error(message)
}

async function run(): Promise<void> {
  const root = process.env["PI_WORKPI_UI_ROOT"]
  const screenshots = process.env["PI_WORKPI_UI_SCREENSHOTS"]
  assert.ok(root && screenshots)
  // Local model transport keeps the UI regression deterministic and offline.
  const server = createServer((request, response) => {
    request.resume()
    request.on("end", () => {
      const events = [
        { type: "message_start", message: { id: "workpi-ui-response", type: "message", role: "assistant", content: [], model: "workpi-ui-fixture", stop_reason: null, stop_sequence: null, usage: { input_tokens: 10, output_tokens: 1 } } },
        { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } },
        { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "工作区已准备就绪。" } },
        { type: "content_block_stop", index: 0 },
        { type: "message_delta", delta: { stop_reason: "end_turn", stop_sequence: null }, usage: { output_tokens: 5 } },
        { type: "message_stop" },
      ]
      response.writeHead(200, { "content-type": "text/event-stream" })
      response.end(events.map(event => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`).join(""))
    })
  })
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve))
  const modelUrl = `http://127.0.0.1:${(server.address() as { port: number }).port}`
  // A test-only credential supplies local transport auth without writing a secret.
  process.env["ANTHROPIC_API_KEY"] = "workpi-ui-local-test"
  process.env["ANTHROPIC_MODEL"] = ""
  process.env["ANTHROPIC_BASE_URL"] = ""
  const userData = path.join(root, "user-data")
  await mkdir(userData, { recursive: true })
  app.setPath("userData", userData)
  process.env["PI_DATA_DIR"] = path.join(root, "data")
  delete process.env["PI_DEV_SERVER_URL"]
  // This checks the built production App, preload, IPC and local document storage.
  // The harness lives in a temporary app directory, so it does not load the repo's .env.
  await import(pathToFileURL(path.resolve("apps/desktop/dist/main/index.mjs")).href)
  await app.whenReady()
  await waitFor(() => BrowserWindow.getAllWindows().length > 0, "主窗口未创建")
  const host = BrowserWindow.getAllWindows()[0]!
  const web = host.webContents
  const evaluate = async <T>(expression: string): Promise<T> => await web.executeJavaScript(expression) as T
  const exists = async (selector: string): Promise<boolean> => await evaluate(`document.querySelector(${JSON.stringify(selector)}) !== null`)
  const click = async (selector: string): Promise<void> => {
    assert.ok(await exists(selector), `找不到控件 ${selector}`)
    await evaluate(`(() => { const element = document.querySelector(${JSON.stringify(selector)}); element.focus(); element.click() })()`)
    await new Promise(resolve => setTimeout(resolve, 180))
  }
  const clickText = async (scope: string, text: string): Promise<void> => {
    const clicked = await evaluate<boolean>(`(() => { const button = Array.from(document.querySelectorAll(${JSON.stringify(`${scope} button`)})).find(item => item.textContent.trim() === ${JSON.stringify(text)}); if (!button || button.disabled) return false; button.focus(); button.click(); return true })()`)
    assert.ok(clicked, `找不到可用操作「${text}」`)
    await new Promise(resolve => setTimeout(resolve, 180))
  }
  const input = async (selector: string, value: string): Promise<void> => {
    await evaluate(`(() => { const element = document.querySelector(${JSON.stringify(selector)}); element.focus(); if (element instanceof HTMLInputElement) element.select() })()`)
    await web.insertText(value)
    await new Promise(resolve => setTimeout(resolve, 100))
  }
  const capture = async (name: string): Promise<void> => {
    await new Promise(resolve => setTimeout(resolve, 180))
    await writeFile(path.join(screenshots, `${name}.png`), (await web.capturePage()).toPNG())
  }
  const checkBounds = async (selector: string): Promise<void> => {
    const bounds = await evaluate<{ left: number; right: number; top: number; bottom: number; width: number; height: number }>(`(() => { const r = document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect(); return {left:r.left,right:r.right,top:r.top,bottom:r.bottom,width:innerWidth,height:innerHeight} })()`)
    assert.ok(bounds.left >= 0 && bounds.right <= bounds.width + 1 && bounds.top >= 0 && bounds.bottom <= bounds.height + 1, `${selector} 超出窗口：${JSON.stringify(bounds)}`)
  }

  await waitFor(async () => await exists('[aria-label="消息输入"]') && await evaluate<boolean>('!document.querySelector(\'[aria-label="消息输入"]\').disabled'), "真实会话未就绪")
  host.show(); host.focus(); web.focus()
  assert.deepEqual(await evaluate('Array.from(document.querySelectorAll(".pi-sidebar-navigation .pi-sidebar-nav-item")).map(button => button.textContent.trim().replace(/\\s+\\d+$/, ""))'), ["新建会话", "子应用", "知识库"], "主要入口应放在同一组导航")
  assert.equal(await exists('.pi-sidebar-navigation h2'), false, "主要入口不应单独分组")
  assert.equal(await exists('[aria-label="Agent 工作区"] > header'), false, "聊天区不应展示多余的顶部会话栏")
  await capture("01-chat")
  assert.equal(await evaluate('getComputedStyle(document.querySelector(\'[aria-label="Agent 工作区"]\')).backgroundColor'), "rgb(255, 255, 255)")
  await click('[aria-label="任务建议"] button')
  assert.match(await evaluate<string>('document.querySelector(\'[aria-label="消息输入"]\').value'), /目录结构/)
  assert.equal(await evaluate('document.activeElement.getAttribute("aria-label")'), "消息输入")

  // Drafts survive workspace navigation; document save/read uses real IPC and storage.
  await click('[data-tooltip="打开知识库"]')
  await waitFor(async () => await exists('[aria-label="文档工作区"]'), "知识库未打开")
  assert.equal(await exists('[aria-label="Agent 工作区"] .pi-agent-chat'), false, "知识库不应残留会话内容")
  assert.equal(await exists('[aria-label="Agent 工作区"] > header'), false, "知识库不应残留顶部会话栏")
  await capture("02-knowledge-empty")
  await clickText('[aria-label="文档工作区"]', "新建文档")
  await input("#knowledge-title", "WorkPi 2.0 验收文档")
  await input('[aria-label="文档正文"]', "这份文档验证统一编辑器、保存反馈和本地持久化。")
  await capture("03-knowledge-editor")
  await clickText('[aria-label="文档工作区"]', "保存")
  await waitFor(async () => await exists('[aria-label="文档工作区"] article') && await evaluate<boolean>('document.querySelector(\'[aria-label="文档工作区"]\').textContent.includes("已保存")'), "文档未保存")
  await capture("04-knowledge-saved")
  assert.match(await evaluate<string>('document.querySelector(\'[aria-label="文档工作区"] article\').textContent'), /本地持久化/)

  // Import real HTML through the file input, including the conversion warning.
  const chooseHtml = async (): Promise<void> => {
    await evaluate(`(() => {
      const transfer = new DataTransfer();
      transfer.items.add(new File(['<!doctype html><html><head><title>页面标题</title><script>window.htmlImportExecuted=1</script></head><body><h1>HTML 导入标题</h1><p>正文 <strong>重点</strong> 和 <a href="https://example.com">链接</a></p><ul><li>列表项目</li></ul><table><tr><th>名称</th><th>数值</th></tr><tr><td>条目</td><td>42</td></tr></table></body></html>'], '导入示例.html', {type:'text/html'}));
      const input = document.querySelector('[aria-label="选择本地文档"]'); input.files = transfer.files; input.dispatchEvent(new Event('change', {bubbles:true}));
    })()`)
  }
  await chooseHtml()
  await waitFor(async () => await exists('[role="dialog"]'), "HTML 转换提示未显示")
  await clickText('[role="dialog"]', '取消')
  assert.equal(await evaluate<boolean>('document.querySelector(\'[aria-label="知识库导航"]\').textContent.includes("导入示例.md")'), false)
  await chooseHtml()
  await clickText('[role="dialog"]', '导入')
  await waitFor(async () => await evaluate<boolean>('document.querySelector(\'[aria-label="文档工作区"] article\')?.textContent.includes("HTML 导入标题") ?? false'), "HTML 文档未导入")
  assert.equal(await evaluate<boolean>('document.querySelector(\'[aria-label="文档工作区"] article strong\')?.textContent === "重点"'), true)
  assert.equal(await evaluate<boolean>('document.querySelector(\'[aria-label="文档工作区"] article table\')?.textContent.includes("42") ?? false'), true)
  assert.equal(await evaluate('window.htmlImportExecuted ?? null'), null)
  await clickText('[aria-label="知识库导航"]', 'WorkPi 2.0 验收文档')
  await clickText('[aria-label="知识库导航"]', '导入示例.md')
  await waitFor(async () => await evaluate<boolean>('document.querySelector(\'[aria-label="文档工作区"] article\')?.textContent.includes("HTML 导入标题") ?? false'), "HTML 文档重新打开失败")
  await clickText('[aria-label="文档工作区"]', '编辑')
  await waitFor(async () => await exists('[aria-label="文档正文"]') || await exists('#knowledge-content'), '导入文档无法编辑')
  await evaluate(`(() => { const el = document.querySelector('[aria-label="文档正文"]') ?? document.querySelector('#knowledge-content'); el.focus() })()`)
  await web.insertText('补充文字')
  await clickText('[aria-label="文档工作区"]', '保存')
  await waitFor(async () => await evaluate<boolean>('document.querySelector(\'[aria-label="文档工作区"] article\')?.textContent.includes("补充文字") ?? false'), '导入文档编辑未保存')
  await capture('04a-html-import')
  await clickText('[aria-label="知识库导航"]', 'WorkPi 2.0 验收文档')

  // The shared dialog opens within the viewport and Escape restores focus.
  await click('[aria-label="设置"]')
  await waitFor(async () => await exists('[role="dialog"]'), "设置弹窗未打开")
  await checkBounds('[role="dialog"]')
  assert.equal(await evaluate('getComputedStyle(document.querySelector(".workpi-dialog-header")).paddingLeft'), "24px", "共享弹窗布局不应被预设样式覆盖")
  assert.equal(await evaluate('getComputedStyle(document.querySelector(".workpi-input")).borderTopWidth'), "1px", "共享输入框边界应可见")
  const keyField = await evaluate<string>('document.querySelector(\'[role="dialog"] input[type="password"]\')?.id ?? ""')
  assert.ok(keyField)
  await click('[aria-label="显示 API Key"]')
  assert.equal(await evaluate(`document.getElementById(${JSON.stringify(keyField)}).type`), "text")
  await click('[aria-label="隐藏 API Key"]')
  assert.equal(await evaluate(`document.getElementById(${JSON.stringify(keyField)}).type`), "password")
  await waitFor(async () => await evaluate<boolean>(`document.querySelector('[aria-label="知音楼连接"]')?.textContent.includes("个人登录状态和资料权限会在实际调用时验证") ?? false`), "知音楼连接状态未显示")
  assert.equal(await evaluate<boolean>(`document.querySelector('[aria-label="知音楼连接"]').textContent.includes("fixture-secret")`), false)
  await clickText('[aria-label="知音楼连接"]', "开启连接")
  await waitFor(async () => await evaluate<boolean>(`document.querySelector('[aria-label="知音楼连接"]').textContent.includes("关闭连接")`), "连接未开启")
  await click('[aria-label="知音楼身份"][role="combobox"]')
  await click('[role="option"]:last-child')
  await clickText('[aria-label="知音楼连接"]', "切换身份")
  await waitFor(async () => await evaluate<boolean>(`document.querySelector('[aria-label="知音楼身份"][role="combobox"]').textContent.includes("应用身份")`), "身份未切换")
  await clickText('[aria-label="知音楼连接"]', "关闭连接")
  await waitFor(async () => await evaluate<boolean>(`document.querySelector('[aria-label="知音楼连接"]').textContent.includes("开启连接")`), "连接未关闭")
  await capture("05-model-settings")
  await input('[role="dialog"] input[placeholder^="例如"]', "workpi-ui-fixture")
  await input('[role="dialog"] input[placeholder="https://api.anthropic.com"]', modelUrl)
  await clickText('[role="dialog"]', "保存")
  await waitFor(async () => await evaluate<boolean>('document.querySelector(\'[role="dialog"]\').textContent.includes("配置已保存")'), "模型设置未显示保存反馈")
  await capture("05b-model-saved")
  web.sendInputEvent({ type: "keyDown", keyCode: "Escape" }); web.sendInputEvent({ type: "keyUp", keyCode: "Escape" })
  await waitFor(async () => !await exists('[role="dialog"]'), "Escape 未关闭设置")
  assert.equal(await evaluate('document.activeElement.getAttribute("aria-label")'), "设置")

  // Small windows retain all three workspace columns and accessible actions.
  host.setContentSize(720, 480)
  await new Promise(resolve => setTimeout(resolve, 250))
  await checkBounds('[aria-label="文档工作区"]')
  await capture("06-knowledge-compact")
  await click('[aria-label="返回对话"]')
  await waitFor(async () => await exists('[aria-label="消息输入"]'), "未返回会话")
  assert.match(await evaluate<string>('document.querySelector(\'[aria-label="消息输入"]\').value'), /目录结构/)
  await evaluate(`(() => {
    const png = atob("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=");
    const transfer = new DataTransfer(); transfer.items.add(new File([Uint8Array.from(png, char => char.charCodeAt(0))], "drag.png", {type:"image/png"}));
    const composer = document.querySelector(".pi-composer");
    composer.dispatchEvent(new DragEvent("dragenter", {bubbles:true, cancelable:true, dataTransfer:transfer}));
    composer.dispatchEvent(new DragEvent("drop", {bubbles:true, cancelable:true, dataTransfer:transfer}));
  })()`)
  await waitFor(async () => await exists('[aria-label="待发送的图片"] img'), "拖入图片未加入草稿")
  await click('[aria-label="移除图片 1"]')
  await checkBounds(".pi-composer")
  await checkBounds('[aria-label="打开浏览器"]')
  await checkBounds(".pi-agent-empty h2")
  await capture("07-chat-compact")
  await click('[aria-label="收起侧栏"]')
  assert.equal(await evaluate('Math.round(document.querySelector(\'[aria-label="会话侧栏"]\').getBoundingClientRect().width)'), 64)
  await capture("08-chat-collapsed")
  await click('[aria-label="展开侧栏"]')
  assert.equal(await evaluate('Math.round(document.querySelector(\'[aria-label="会话侧栏"]\').getBoundingClientRect().width)'), 264)
  await click('[aria-label="发送消息"]')
  await waitFor(async () => await evaluate<boolean>('document.querySelector(\'[aria-label="会话内容"]\').textContent.includes("工作区已准备就绪。") && !document.querySelector(\'[aria-label="停止生成"]\') && document.querySelector(\'[aria-label="最近会话"] [data-conversation-id]\') !== null'), "本地模型回答未完成")
  await capture("08b-conversation")
  await click('[aria-label="最近会话"] [data-conversation-menu]')
  await clickText('[role="menu"]', "重命名")
  await input('input[aria-label^="重命名会话 #"]', "验收会话")
  web.sendInputEvent({ type: "keyDown", keyCode: "Enter" }); web.sendInputEvent({ type: "char", keyCode: "Enter" }); web.sendInputEvent({ type: "keyUp", keyCode: "Enter" })
  await waitFor(async () => await evaluate<boolean>('document.querySelector(\'[aria-label="最近会话"] [data-conversation-id] > span\')?.textContent === "验收会话"'), "侧栏重命名未保存")
  await click('[aria-label="最近会话"] [data-conversation-menu]')
  await clickText('[role="menu"]', "置顶")
  await click('[aria-label="最近会话"] [data-conversation-menu]')
  assert.ok(await evaluate<boolean>('document.querySelector(\'[role="menu"]\').textContent.includes("取消置顶")'), "侧栏置顶未保存")
  await clickText('[role="menu"]', "删除")
  await checkBounds('[role="alertdialog"]')
  await clickText('[role="alertdialog"]', "取消")
  await click('[aria-label="打开浏览器"]')
  await checkBounds(".pi-composer")
  assert.equal(await evaluate<boolean>('(() => { const controls = document.querySelector(".pi-composer > div.flex"); return controls.scrollWidth <= controls.clientWidth + 1 })()'), true, "浏览器分栏时输入区控件不应溢出")
  await capture("09b-browser-compact")
  await click('[aria-label="关闭浏览器"]')
  await click('[aria-label="设置"]')
  await checkBounds('[role="dialog"]')
  await evaluate(`document.querySelector('[aria-label="知音楼连接"] [aria-label="知音楼身份"]').scrollIntoView({block:"nearest"})`)
  await checkBounds('[aria-label="知音楼连接"] [aria-label="知音楼身份"]')
  await capture("09-settings-compact")
  await click('[role="dialog"] [aria-label="关闭"]')

  host.setContentSize(1100, 760)
  await click('[data-tooltip="打开子应用"]')
  await capture("10-subapps")
  await clickText('[aria-label="Agent 工作区"]', "创建应用")
  await waitFor(async () => await exists('[aria-label="消息输入"]'), "创建应用未返回会话")
  assert.equal(await evaluate<boolean>('document.querySelector(".pi-agent-empty h2")?.textContent === "想创建什么应用？"'), true, "创建应用应展示专属的新会话引导")
  web.send("pi:subapps:install-candidate", "workpi-ui-missing-candidate")
  await waitFor(async () => await exists('[aria-label="关闭安装提示"]') && await exists('[role="dialog"] [role="alert"]'), "安装审核错误状态未展示")
  await checkBounds('[role="dialog"]')
  assert.equal(await evaluate<boolean>('Array.from(document.querySelectorAll(\'[role="dialog"] button\')).find(button => button.textContent.trim() === "安装")?.disabled'), true, "无效安装包不得确认")
  await capture("11-install-feedback")
  await click('[aria-label="关闭安装提示"]')
  await new Promise<void>(resolve => server.close(() => resolve()))
  console.log("✓ WorkPi 2.0 真实桌面窗口：统一列表导航、移除顶部会话栏、任务建议、草稿恢复、图片拖拽、文档保存、模型保存与焦点、侧栏会话操作、720×480、浏览器分栏、侧栏收放、子应用与安装反馈")
  console.log(`✓ 验收截图：${screenshots}`)
}

void run().then(() => app.quit(), async error => {
  const host = BrowserWindow.getAllWindows()[0]
  const screenshots = process.env["PI_WORKPI_UI_SCREENSHOTS"]
  if (host && screenshots && !host.isDestroyed()) await writeFile(path.join(screenshots, "99-failure.png"), (await host.webContents.capturePage()).toPNG()).catch(() => {})
  console.error(error); app.exit(1)
})
