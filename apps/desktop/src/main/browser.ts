import { ipcMain, session, WebContentsView, type BrowserWindow, type IpcMainInvokeEvent } from "electron"
import type { BrowserState, BrowserTab } from "@pi/shared-types"

const channels = ["open", "new-tab", "select-tab", "close-tab", "navigate", "back", "forward", "reload", "set-bounds", "close"] as const
const defaultStartPage = "https://www.google.com/"
type Bounds = { x: number; y: number; width: number; height: number }
type OpenTab = { id: string; view: WebContentsView; requestedUrl: string; error?: string }

/** 网页不加载 preload，也不与主窗口或子应用共享登录会话。 */
export function registerBrowser(input: { host: BrowserWindow; isTrustedSender: (event: IpcMainInvokeEvent) => boolean; isSubappVisible: (installationId: string) => boolean }): { dispose: () => void; closeForInstallation: (installationId: string) => void } {
  const preventDownload = (event: Electron.Event): void => event.preventDefault()
  const tabs: OpenTab[] = []
  let activeTabId: string | undefined
  let viewOwner: string | undefined
  let browserSession: Electron.Session | undefined
  let browserPartition: string | undefined
  let bounds: Bounds | undefined
  let nextTabId = 1

  const activeTab = (): OpenTab | undefined => tabs.find(tab => tab.id === activeTabId)
  const tabState = (tab: OpenTab): BrowserTab => {
    const contents = tab.view.webContents
    return { id: tab.id, url: tab.requestedUrl || contents.getURL(), title: contents.getTitle(), loading: contents.isLoading(), ...(tab.error === undefined ? {} : { error: tab.error }) }
  }
  const state = (): BrowserState => {
    const tab = activeTab()
    const contents = tab?.view.webContents
    return {
      url: tab === undefined ? "" : tab.requestedUrl || contents?.getURL() || "",
      title: contents?.getTitle() ?? "",
      loading: contents?.isLoading() ?? false,
      canGoBack: contents?.navigationHistory.canGoBack() ?? false,
      canGoForward: contents?.navigationHistory.canGoForward() ?? false,
      ...(tab?.error === undefined ? {} : { error: tab.error }),
      ...(activeTabId === undefined ? {} : { activeTabId }),
      tabs: tabs.map(tabState),
    }
  }
  const publish = (): void => { if (!input.host.isDestroyed()) input.host.webContents.send("pi:browser:state", state()) }
  const hiddenBounds = { x: 0, y: 0, width: 0, height: 0 }
  const syncBounds = (): void => {
    for (const tab of tabs) {
      if (!tab.view.webContents.isDestroyed()) tab.view.setBounds(tab.id === activeTabId && bounds !== undefined ? bounds : hiddenBounds)
    }
  }
  const detachTab = (tab: OpenTab): void => {
    if (!input.host.isDestroyed()) input.host.contentView.removeChildView(tab.view)
    if (!tab.view.webContents.isDestroyed()) tab.view.webContents.close()
  }
  const releaseSession = (): void => {
    browserSession?.removeListener("will-download", preventDownload)
    browserSession = undefined
    browserPartition = undefined
    viewOwner = undefined
    bounds = undefined
  }
  const close = (): void => {
    while (tabs.length > 0) detachTab(tabs.pop()!)
    activeTabId = undefined
    releaseSession()
  }
  const ensureSession = (installationId?: string): void => {
    if (tabs.length > 0 && viewOwner !== installationId) close()
    if (browserSession !== undefined) return
    browserPartition = installationId === undefined ? "persist:browser" : `persist:subapp-browser-${installationId}`
    browserSession = session.fromPartition(browserPartition)
    browserSession.setPermissionRequestHandler((_contents, _permission, callback) => callback(false))
    browserSession.setPermissionCheckHandler(() => false)
    browserSession.on("will-download", preventDownload)
    viewOwner = installationId
  }
  const navigate = (tab: OpenTab, value: string): void => {
    const url = browserUrl(value)
    if (tab.view.webContents.isDestroyed()) throw new Error("浏览器标签已关闭。")
    tab.requestedUrl = url
    tab.error = undefined
    publish()
    void tab.view.webContents.loadURL(url).catch(() => {})
  }
  const createTab = (installationId?: string, url?: string): BrowserState => {
    ensureSession(installationId)
    const created = new WebContentsView({ webPreferences: { partition: browserPartition!, sandbox: true, contextIsolation: true, nodeIntegration: false, webSecurity: true } })
    const tab: OpenTab = { id: `tab-${nextTabId++}`, view: created, requestedUrl: "" }
    tabs.push(tab)
    activeTabId = tab.id
    created.setBounds(hiddenBounds)
    created.setBorderRadius(16)
    input.host.contentView.addChildView(created)
    const contents = created.webContents
    const belongsToBrowser = (): boolean => tabs.includes(tab)
    contents.setWindowOpenHandler(({ url: target }) => {
      if (isBrowserUrl(target)) createTab(viewOwner, target)
      return { action: "deny" }
    })
    contents.on("will-navigate", event => { if (!isBrowserUrl(event.url)) event.preventDefault() })
    contents.on("will-redirect", event => { if (event.isMainFrame && !isBrowserUrl(event.url)) event.preventDefault() })
    contents.on("did-start-navigation", event => {
      if (belongsToBrowser() && event.isMainFrame && !event.isSameDocument) { tab.requestedUrl = event.url; tab.error = undefined; publish() }
    })
    contents.on("did-fail-load", (_event, code, description, failedUrl, isMainFrame) => {
      if (belongsToBrowser() && isMainFrame && code !== -3) { tab.requestedUrl = failedUrl; tab.error = `网页加载失败：${description}`; publish() }
    })
    contents.on("did-start-loading", () => { if (belongsToBrowser()) publish() })
    contents.on("did-stop-loading", () => { if (belongsToBrowser()) publish() })
    contents.on("did-navigate", (_event, target) => { if (belongsToBrowser()) { tab.requestedUrl = target; publish() } })
    contents.on("did-navigate-in-page", (_event, target, isMainFrame) => { if (belongsToBrowser() && isMainFrame) { tab.requestedUrl = target; publish() } })
    contents.on("page-title-updated", () => { if (belongsToBrowser()) publish() })
    contents.on("render-process-gone", () => { if (belongsToBrowser()) { tab.error = "网页进程已退出，请刷新重试。"; publish() } })
    syncBounds()
    navigate(tab, url ?? defaultStartPage)
    return state()
  }
  const closeTab = (tabId: string): BrowserState => {
    const index = tabs.findIndex(tab => tab.id === tabId)
    if (index < 0) throw new Error("浏览器标签不存在。")
    const [tab] = tabs.splice(index, 1)
    detachTab(tab!)
    if (activeTabId === tabId) activeTabId = tabs[index]?.id ?? tabs[index - 1]?.id
    if (tabs.length === 0) releaseSession()
    syncBounds()
    publish()
    return state()
  }
  const register = (name: typeof channels[number], handler: (arg: unknown) => unknown): void => {
    ipcMain.handle(`pi:browser:${name}`, (event, arg: unknown) => {
      if (!input.isTrustedSender(event)) throw new Error("不受信任的浏览器请求。")
      return handler(arg)
    })
  }
  register("open", (request?: unknown) => {
    const value = typeof request === "object" && request !== null ? request as { url?: unknown; installationId?: unknown } : { url: request }
    const { url, installationId } = value
    if (url !== undefined && typeof url !== "string") throw new Error("网址无效。")
    if (installationId !== undefined && (typeof installationId !== "string" || !/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,127}$/.test(installationId))) throw new Error("浏览器应用身份无效。")
    if (installationId !== undefined && !input.isSubappVisible(installationId)) throw new Error("子应用已关闭，无法打开浏览器。")
    if (url !== undefined) browserUrl(url)
    return createTab(installationId, url)
  })
  register("new-tab", url => {
    if (url !== undefined && typeof url !== "string") throw new Error("网址无效。")
    if (url !== undefined) browserUrl(url)
    return createTab(viewOwner, url)
  })
  register("select-tab", tabId => {
    if (typeof tabId !== "string" || !tabs.some(tab => tab.id === tabId)) throw new Error("浏览器标签不存在。")
    activeTabId = tabId
    syncBounds()
    publish()
    return state()
  })
  register("close-tab", tabId => {
    if (typeof tabId !== "string") throw new Error("浏览器标签不存在。")
    return closeTab(tabId)
  })
  register("navigate", url => { if (typeof url !== "string") throw new Error("网址无效。"); const tab = activeTab(); if (tab === undefined) throw new Error("浏览器未打开。"); navigate(tab, url) })
  register("back", () => { const tab = activeTab(); if (tab?.view.webContents.navigationHistory.canGoBack()) tab.view.webContents.navigationHistory.goBack() })
  register("forward", () => { const tab = activeTab(); if (tab?.view.webContents.navigationHistory.canGoForward()) tab.view.webContents.navigationHistory.goForward() })
  register("reload", () => {
    const tab = activeTab()
    if (tab === undefined) return
    if (tab.error !== undefined && tab.requestedUrl !== "") { navigate(tab, tab.requestedUrl); return }
    tab.error = undefined
    tab.view.webContents.reload()
  })
  register("set-bounds", value => {
    if (tabs.length === 0) return
    if (value === null) { bounds = undefined; syncBounds(); return }
    if (typeof value !== "object" || value === null) throw new Error("浏览器位置无效。")
    const inputBounds = value as Record<string, unknown>
    if (![inputBounds.x, inputBounds.y, inputBounds.width, inputBounds.height].every(item => typeof item === "number" && Number.isFinite(item))) throw new Error("浏览器位置无效。")
    const hostBounds = input.host.getContentBounds()
    const x = Math.min(hostBounds.width, Math.max(0, Math.round(inputBounds.x as number)))
    const y = Math.min(hostBounds.height, Math.max(0, Math.round(inputBounds.y as number)))
    bounds = { x, y, width: Math.max(0, Math.min(hostBounds.width - x, Math.round(inputBounds.width as number))), height: Math.max(0, Math.min(hostBounds.height - y, Math.round(inputBounds.height as number))) }
    syncBounds()
  })
  register("close", close)
  return { dispose: () => { for (const name of channels) ipcMain.removeHandler(`pi:browser:${name}`); close() }, closeForInstallation: installationId => { if (viewOwner === installationId) close() } }
}

function isBrowserUrl(value: string): boolean {
  try { return ["https:", "http:"].includes(new URL(value).protocol) } catch { return false }
}

function browserUrl(value: string): string {
  const trimmed = value.trim()
  if (trimmed.length === 0 || trimmed.length > 8192) throw new Error("请输入有效网址。")
  const normalized = /^[a-z][a-z\d+.-]*:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`
  if (!isBrowserUrl(normalized)) throw new Error("只支持 HTTP 或 HTTPS 网址。")
  return new URL(normalized).href
}
