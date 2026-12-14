import assert from "node:assert/strict"
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises"
import { createServer } from "node:http"
import os from "node:os"
import path from "node:path"

import { app, BrowserWindow, session, WebContentsView } from "electron"
import type { SubappPackageManifest } from "@pi/shared-types"

import { registerBrowser } from "../src/main/browser.ts"
import { registerSubappScheme } from "../src/main/subapps/electron-runtime-adapter.ts"
import { registerSubappInstallIpc } from "../src/main/subapps/ipc.ts"
import { SubappPlatform } from "../src/main/subapps/platform.ts"

registerSubappScheme()
app.on("window-all-closed", () => {})

async function waitFor(predicate: () => boolean | Promise<boolean>): Promise<void> {
  const deadline = Date.now() + 8_000
  while (Date.now() < deadline) {
    if (await predicate()) return
    await new Promise(resolve => setTimeout(resolve, 30))
  }
  throw new Error("等待浏览器状态超时。")
}

async function run(): Promise<void> {
  const timeout = setTimeout(() => { console.error("SubApp 浏览器验证超时"); app.exit(1) }, 30_000)
  const root = await mkdtemp(path.join(os.tmpdir(), "pi-subapp-browser-"))
  const server = createServer((_request, response) => { response.writeHead(200, { "content-type": "text/html" }); response.end("<title>浏览器验证</title><p>浏览器内容</p>") })
  let host: BrowserWindow | undefined
  let platform: SubappPlatform | undefined
  let browser: ReturnType<typeof registerBrowser> | undefined
  let unregisterIpc: (() => void) | undefined
  try {
    await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve))
    const url = `http://127.0.0.1:${(server.address() as { port: number }).port}/`
    const source = path.join(root, "source")
    await mkdir(path.join(source, "ui"), { recursive: true })
    await mkdir(path.join(source, "service"), { recursive: true })
    await writeFile(path.join(source, "ui/index.html"), "<!doctype html><title>SubApp</title>")
    await writeFile(path.join(source, "service/index.ts"), "// 无业务方法。")
    const manifest: SubappPackageManifest = {
      formatVersion: 2, apiVersion: 1, packageId: "browser-e2e", packageVersion: "1.0.0", name: "Browser E2E", description: "验证宿主浏览器。",
      ui: { entry: "ui/index.html" }, service: { entry: "service/index.js" }, capabilities: [],
    }
    await app.whenReady()
    host = new BrowserWindow({ show: false, useContentSize: true, width: 1000, height: 700, webPreferences: { preload: process.env["PI_BROWSER_HOST_PRELOAD"], contextIsolation: true, sandbox: true, nodeIntegration: false } })
    const isTrustedSender = (event: Electron.IpcMainInvokeEvent): boolean => event.sender.id === host?.webContents.id
    browser = registerBrowser({ host, isTrustedSender, isSubappVisible: id => platform?.isUiVisible(id) === true })
    platform = await SubappPlatform.open({ dataRoot: root, workspaceRoot: root, host, preload: process.env["PI_BROWSER_SUBAPP_PRELOAD"]!, buildWorker: path.resolve("apps/desktop/dist/build/subapp-build-worker.mjs"), closeSubappBrowser: id => browser?.closeForInstallation(id) })
    unregisterIpc = registerSubappInstallIpc({ platform, isTrustedSender })
    await host.loadURL("data:text/html,<title>Host</title>")
    await host.webContents.executeJavaScript(`window.browserRequests = []; window.browserFailure = undefined;
      window.pi.subapps.onBrowserOpen(async request => {
        window.browserRequests.push(request);
        try {
          await window.pi.browser.open(request.url, request.installationId);
          await window.pi.subapps.setWorkspaceBrowserVisible(request.installationId, true);
          await window.pi.browser.setBounds({x: 632, y: 56, width: 368, height: 644});
        } catch (error) { window.browserFailure = String(error); }
      }); void 0`)
    const candidate = await platform.buildInstallCandidate({ manifest, source, trustedSenderId: host.webContents.id })
    const installation = await platform.confirmInstall({ candidateId: candidate.candidateId, trustedSenderId: host.webContents.id, grantedCapabilities: [] })
    const views = host.contentView.children.filter((view): view is WebContentsView => view instanceof WebContentsView)
    assert.equal(views.length, 2)
    const ui = views[0]!
    const service = views[1]!
    assert.equal(await ui.webContents.executeJavaScript("window.piSubapp.supports('browser.open')"), true)
    const call = (contents: Electron.WebContents, value: string): Promise<string> => contents.executeJavaScript(`window.piSubapp.browser.open(${JSON.stringify(value)}).then(() => 'ok', error => String(error))`)
    assert.match(await call(ui.webContents, url), /可见/)
    await platform.openUi(installation.installationId)
    assert.match(await call(service.webContents, url), /页面打开/)
    for (const invalid of ["file:///etc/passwd", "javascript:alert(1)", "https://user:password@example.com", "example.com"]) assert.notEqual(await call(ui.webContents, invalid), "ok")
    assert.equal(await call(ui.webContents, url), "ok")
    await waitFor(async () => await host!.webContents.executeJavaScript("window.browserRequests.length === 1 && !window.browserFailure") as boolean && host!.contentView.children.some(view => view instanceof WebContentsView && view.webContents.getURL() === url))
    let opened = host.contentView.children.find((view): view is WebContentsView => view instanceof WebContentsView && view.webContents.getURL() === url)!
    await waitFor(() => ui.getBounds().width === Math.floor((1000 - 264) / 2) - 16)
    assert.equal(opened.getBounds().x, 632)
    host.setContentSize(1200, 700)
    await waitFor(() => ui.getBounds().width === Math.floor((1200 - 264) / 2) - 16)
    await platform.setWorkspaceSidebarCollapsed(true)
    assert.equal(ui.getBounds().width, Math.floor((1200 - 64) / 2) - 16)
    await platform.setWorkspaceSidebarCollapsed(false)
    const subappBrowserSession = session.fromPartition(`persist:subapp-browser-${installation.installationId}`)
    assert.equal(opened.webContents.session, subappBrowserSession)
    assert.notEqual(opened.webContents.session, session.fromPartition("persist:browser"))
    await subappBrowserSession.cookies.set({ url, name: "browser-e2e", value: "app-only" })
    assert.equal((await session.fromPartition("persist:browser").cookies.get({ name: "browser-e2e" })).length, 0)
    await host.webContents.executeJavaScript(`window.pi.browser.close().then(() => window.pi.subapps.setWorkspaceBrowserVisible(${JSON.stringify(installation.installationId)}, false))`)
    assert.equal(ui.getBounds().width, 1200 - 264 - 16)
    assert.equal(await call(ui.webContents, url), "ok")
    await waitFor(async () => await host!.webContents.executeJavaScript("window.browserRequests.length === 2 && !window.browserFailure") as boolean && host!.contentView.children.some(view => view instanceof WebContentsView && view.webContents.getURL() === url))
    opened = host.contentView.children.find((view): view is WebContentsView => view instanceof WebContentsView && view.webContents.getURL() === url)!
    const browserContents = opened.webContents

    const candidate2 = await platform.buildInstallCandidate({ manifest: { ...manifest, packageId: "browser-e2e-second" }, source, trustedSenderId: host.webContents.id })
    const installation2 = await platform.confirmInstall({ candidateId: candidate2.candidateId, trustedSenderId: host.webContents.id, grantedCapabilities: [] })
    const secondViews = host.contentView.children.filter((view): view is WebContentsView => view instanceof WebContentsView && !views.includes(view) && view !== opened)
    const secondUi = secondViews[0]!
    assert.ok(secondUi)
    await platform.openUi(installation2.installationId)
    assert.equal(host.contentView.children.includes(opened), false)
    await waitFor(() => browserContents.isDestroyed())
    assert.match(await call(ui.webContents, url), /可见/)
    assert.match(await host.webContents.executeJavaScript(`window.pi.browser.open(${JSON.stringify(url)}, ${JSON.stringify(installation.installationId)}).then(() => 'ok', error => String(error))`), /已关闭/)
    assert.equal(await call(secondUi.webContents, url), "ok")
    await waitFor(async () => await host!.webContents.executeJavaScript("window.browserRequests.length === 3 && !window.browserFailure") as boolean && host!.contentView.children.some(view => view instanceof WebContentsView && view.webContents.getURL() === url))
    const secondBrowser = host.contentView.children.find((view): view is WebContentsView => view instanceof WebContentsView && view.webContents.getURL() === url)!
    const secondSession = session.fromPartition(`persist:subapp-browser-${installation2.installationId}`)
    assert.equal(secondBrowser.webContents.session, secondSession)
    assert.equal((await secondSession.cookies.get({ name: "browser-e2e" })).length, 0)
    platform.closeUi(installation2.installationId)
    await platform.uninstallInstallation(installation.installationId)
    await platform.uninstallInstallation(installation2.installationId)
    assert.equal((await subappBrowserSession.cookies.get({ name: "browser-e2e" })).length, 0)
    await writeFile(process.env["PI_BROWSER_DONE"]!, "ok")
    console.log("✓ SubApp 浏览器：真实沙箱调用、页面加载、布局、权限边界及会话清理通过")
  } finally {
    clearTimeout(timeout)
    unregisterIpc?.()
    browser?.dispose()
    await platform?.close()
    host?.destroy()
    await new Promise<void>(resolve => server.close(() => resolve()))
    await rm(root, { recursive: true, force: true })
  }
}

void run().then(() => app.quit(), error => { console.error(error); app.exit(1) })
