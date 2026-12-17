import path from "node:path"
import { pathToFileURL } from "node:url"

import { ipcMain, session, WebContentsView, type BrowserWindow, type IpcMainInvokeEvent } from "electron"

const openSettingsChannel = "pi:host-overlay:open-settings"
const closeChannel = "pi:host-overlay:close"
const closedEvent = "pi:host-overlay:closed"
const overlayPartition = "temp:pi-host-overlay"
const settingsMode = "settings"

export type HostOverlayController = {
  readonly openSettings: () => Promise<void>
  readonly close: () => void
  readonly isOpen: () => boolean
  readonly isSender: (event: IpcMainInvokeEvent) => boolean
  readonly dispose: () => void
}

/**
 * 主窗口 renderer 的 DOM 位于 Subapp / 浏览器原生视图下方。
 * 需要覆盖这些视图的 Host 弹窗改用独立 WebContentsView，并始终保持在视图栈最上层。
 */
export function registerHostOverlay(input: {
  host: BrowserWindow
  preload: string
  renderer: string
  isTrustedSender: (event: IpcMainInvokeEvent) => boolean
}): HostOverlayController {
  let view: WebContentsView | undefined
  let opening: Promise<void> | undefined
  let disposed = false

  const overlaySession = session.fromPartition(overlayPartition)
  const preventDownload = (event: Electron.Event): void => event.preventDefault()
  overlaySession.setPermissionRequestHandler((_contents, _permission, callback) => callback(false))
  overlaySession.setPermissionCheckHandler(() => false)
  overlaySession.on("will-download", preventDownload)

  const bounds = (): { x: number; y: number; width: number; height: number } => {
    const content = input.host.getContentBounds()
    const width = content.width
    const height = content.height
    return { x: 0, y: 0, width: Math.max(1, width), height: Math.max(1, height) }
  }
  const syncBounds = (): void => {
    if (view === undefined || view.webContents.isDestroyed() || input.host.isDestroyed()) return
    view.setBounds(bounds())
  }
  const notifyClosed = (): void => {
    if (!input.host.isDestroyed() && !input.host.webContents.isDestroyed()) input.host.webContents.send(closedEvent)
  }
  const close = (): void => {
    const closing = view
    if (closing === undefined) return
    view = undefined
    opening = undefined
    if (!input.host.isDestroyed()) input.host.contentView.removeChildView(closing)
    if (!closing.webContents.isDestroyed()) closing.webContents.close()
    notifyClosed()
  }
  const isSender = (event: IpcMainInvokeEvent): boolean =>
    view !== undefined && !view.webContents.isDestroyed() && event.sender.id === view.webContents.id

  const openSettings = async (): Promise<void> => {
    if (disposed || input.host.isDestroyed()) throw new Error("Host 覆盖层已关闭。")
    if (view !== undefined && !view.webContents.isDestroyed() && !view.webContents.isCrashed()) {
      // 再次 add 会把已有视图移动到最上层，避免后创建的 Subapp / 浏览器视图盖住弹窗。
      input.host.contentView.addChildView(view)
      syncBounds()
      view.webContents.focus()
      if (opening !== undefined) await opening
      return
    }
    if (opening !== undefined) return await opening
    if (view !== undefined) close()

    const rendererUrl = new URL(input.renderer)
    rendererUrl.searchParams.set("piHostOverlay", settingsMode)
    const targetUrl = rendererUrl.href
    const created = new WebContentsView({
      webPreferences: {
        preload: input.preload,
        partition: overlayPartition,
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false,
        webSecurity: true,
      },
    })
    view = created
    created.setBackgroundColor("#00000000")
    created.setBounds(bounds())
    input.host.contentView.addChildView(created)

    const contents = created.webContents
    contents.on("preload-error", (_event, preloadPath, error) => { console.error("[host-overlay] preload failed", preloadPath, error) })
    contents.setWindowOpenHandler(() => ({ action: "deny" }))
    // 只允许当前本地 settings 模式；renderer 内的任何链接、跳转和嵌入都不应离开该页面。
    const allowedUrl = (value: string): boolean => value === targetUrl || value.startsWith(`${targetUrl}#`)
    contents.on("will-navigate", event => { if (!allowedUrl(event.url)) event.preventDefault() })
    contents.on("will-frame-navigate", event => { if (!event.isMainFrame || !allowedUrl(event.url)) event.preventDefault() })
    contents.on("will-redirect", event => event.preventDefault())
    contents.on("will-attach-webview", event => event.preventDefault())
    contents.on("render-process-gone", () => { if (view === created) close() })
    contents.once("destroyed", () => {
      if (view !== created) return
      view = undefined
      opening = undefined
      notifyClosed()
    })

    const load = contents.loadURL(targetUrl).then(() => {
      if (view !== created || contents.isDestroyed()) return
      // 加载完成后再次置顶，覆盖加载期间可能新增的原生视图。
      input.host.contentView.addChildView(created)
      syncBounds()
      contents.focus()
    }).catch(error => {
      if (view === created) close()
      throw new Error(`设置弹窗加载失败：${error instanceof Error ? error.message : String(error)}`)
    })
    opening = load
    try { await load } finally { if (opening === load) opening = undefined }
  }

  ipcMain.handle(openSettingsChannel, event => {
    if (!input.isTrustedSender(event)) throw new Error("不受信任的 Host 覆盖层请求。")
    return openSettings()
  })
  ipcMain.handle(closeChannel, event => {
    if (!isSender(event)) throw new Error("不受信任的 Host 覆盖层关闭请求。")
    // 先让 invoke 回复成功，再销毁调用方 WebContents；直接同步销毁会丢失 IPC 回复。
    setTimeout(close, 0)
  })
  input.host.on("resize", syncBounds)

  const dispose = (): void => {
    if (disposed) return
    disposed = true
    ipcMain.removeHandler(openSettingsChannel)
    ipcMain.removeHandler(closeChannel)
    input.host.removeListener("resize", syncBounds)
    overlaySession.removeListener("will-download", preventDownload)
    close()
  }
  return { openSettings, close, isOpen: () => view !== undefined, isSender, dispose }
}

/** 主进程本地 renderer 的 file URL；开发环境则传入 Vite URL。 */
export const rendererFileUrl = (file: string): string => pathToFileURL(path.resolve(file)).href
