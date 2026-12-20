/**
 * 预加载脚本：通信桥-用于渲染进程与主进程通信
 */


/** 1. `contextBridge`：安全桥，用来把 Electron 能力暴露给页面的 window 对象，隔离渲染层和 Node 环境，是官方推荐的安全方案，禁止直接把 `ipcRenderer` 整个挂到 window 上
2. `ipcRenderer`：渲染进程侧的 IPC 通道，用来和主进程通信（发消息、监听主进程返回）
*/
import { contextBridge, ipcRenderer, type IpcRendererEvent } from "electron"

// IPC_INVOKE_CHANNEL：“pi:invoke”
import { IPC_INVOKE_CHANNEL, PUSH_CHANNELS } from "@pi/shared-types"
import type { BridgeInvoke, BridgeSubscribe, BrowserHostBridge, BrowserState, HostOverlayHostBridge, PiBridge, SubappEventMessage, SubappHostBridge } from "@pi/shared-types"

import { createPreloadUuid } from "./uuid.ts"

// 渲染进程发起调用、等待主进程返回结果，返回 Promise
const invoke: BridgeInvoke = async (channel, request) => await ipcRenderer.invoke(IPC_INVOKE_CHANNEL, channel, request)

/**
 * 主进程主动往渲染进程推消息
 * @param channel 通道名
 * @param listener 监听器
 * @returns 取消订阅
 */
const subscribe: BridgeSubscribe = (channel, listener) => {
  if (!PUSH_CHANNELS.includes(channel)) throw new Error(`未知推送通道：${String(channel)}`)
  
  const handler = (_event: unknown, payload: unknown): void => listener(payload as never)
  
  // 渲染进程订阅并执行
  ipcRenderer.on(channel, handler)

  // 取消订阅
  return () => ipcRenderer.removeListener(channel, handler)
  
}

const subappData: SubappHostBridge["data"] = {
  list: async installationId => await ipcRenderer.invoke("pi:subapps:app-data", "list", installationId),
  query: async request => await ipcRenderer.invoke("pi:subapps:app-data", "query", request),
  get: async request => await ipcRenderer.invoke("pi:subapps:app-data", "get", request),
  write: async request => await ipcRenderer.invoke("pi:subapps:app-data", "write", request),
}

const subappEventSubscriptions = new Map<string, (message: SubappEventMessage) => void>()
ipcRenderer.on("pi:subapps:event", (_event: IpcRendererEvent, value: unknown) => {
  if (typeof value !== "object" || value === null || typeof (value as { id?: unknown }).id !== "string") return
  const { id, message } = value as { id: string; message?: SubappEventMessage }
  if (message === undefined) {
    subappEventSubscriptions.delete(id)
    return
  }
  const listener = subappEventSubscriptions.get(id)
  if (listener === undefined) return
  try { listener(message) } catch { /* 主窗口回调不能中断 IPC。 */ }
})

const subapps: SubappHostBridge = Object.freeze({
  prepareWeeklyReport: async () => await ipcRenderer.invoke("pi:subapps:prepare-weekly-report"),
  prepareKnowledgeBase: async () => await ipcRenderer.invoke("pi:subapps:prepare-knowledge-base"),
  getInstallReview: async candidateId => await ipcRenderer.invoke("pi:subapps:get-install-review", candidateId),
  confirmInstall: async request => await ipcRenderer.invoke("pi:subapps:confirm-install", request),
  confirmUpgrade: async request => await ipcRenderer.invoke("pi:subapps:confirm-upgrade", request),
  canRotateLocalSigning: async () => await ipcRenderer.invoke("pi:subapps:can-rotate-local-signing"),
  rotateLocalSigning: async () => await ipcRenderer.invoke("pi:subapps:rotate-local-signing"),
  listInstallations: async () => await ipcRenderer.invoke("pi:subapps:list-installations"),
  listAppMethods: async installationId => await ipcRenderer.invoke("pi:subapps:list-app-methods", installationId),
  listAppMethodCallers: async target => await ipcRenderer.invoke("pi:subapps:list-app-method-callers", target),
  setAppMethodAccess: async (target, granted, caller) => await ipcRenderer.invoke("pi:subapps:set-app-method-access", target, granted, caller),
  listEventAccess: async installationId => await ipcRenderer.invoke("pi:subapps:list-event-access", installationId),
  setEventAccess: async (access, granted) => await ipcRenderer.invoke("pi:subapps:set-event-access", access, granted),
  listEventSources: async () => await ipcRenderer.invoke("pi:subapps:list-event-sources"),
  subscribeEvent: (source, listener) => {
    const id = createPreloadUuid()
    subappEventSubscriptions.set(id, listener)
    const pending = ipcRenderer.invoke("pi:subapps:subscribe-event", id, source).catch(error => {
      subappEventSubscriptions.delete(id)
      console.error("[subapps] 主窗口事件订阅失败", error)
      throw error
    })
    let cancelled = false
    return () => {
      if (cancelled) return
      cancelled = true
      subappEventSubscriptions.delete(id)
      void pending.then(() => ipcRenderer.invoke("pi:subapps:unsubscribe-event", id), () => {}).catch(() => {})
    }
  },
  data: Object.freeze(subappData),
  callAppMethod: async request => await ipcRenderer.invoke("pi:subapps:call-app-method", request),
  getAppJobStatus: async jobId => await ipcRenderer.invoke("pi:subapps:app-job-status", jobId),
  cancelAppJob: async jobId => await ipcRenderer.invoke("pi:subapps:cancel-app-job", jobId),
  renameInstallation: async (installationId, name) => await ipcRenderer.invoke("pi:subapps:rename-installation", installationId, name),
  setAiModel: async (installationId, modelId) => await ipcRenderer.invoke("pi:subapps:set-ai-model", installationId, modelId),
  openUi: async installationId => await ipcRenderer.invoke("pi:subapps:open-ui", installationId),
  closeUi: async installationId => await ipcRenderer.invoke("pi:subapps:close-ui", installationId),
  closeActiveUi: async () => await ipcRenderer.invoke("pi:subapps:close-active-ui"),
  reloadUi: async installationId => await ipcRenderer.invoke("pi:subapps:reload-ui", installationId),
  setWorkspaceSidebarCollapsed: async collapsed => await ipcRenderer.invoke("pi:subapps:set-sidebar-collapsed", collapsed),
  setWorkspaceBrowserVisible: async (installationId, visible) => await ipcRenderer.invoke("pi:subapps:set-browser-visible", installationId, visible),
  disableInstallation: async installationId => await ipcRenderer.invoke("pi:subapps:disable", installationId),
  enableInstallation: async installationId => await ipcRenderer.invoke("pi:subapps:enable", installationId),
  uninstallInstallation: async installationId => await ipcRenderer.invoke("pi:subapps:uninstall", installationId),
  revokeCapabilities: async (installationId, capabilities) => await ipcRenderer.invoke("pi:subapps:revoke-capabilities", installationId, capabilities),
  listDiagnostics: async (kind, installationId) => await ipcRenderer.invoke("pi:subapps:list-diagnostics", kind, installationId),
  listJobs: async installationId => await ipcRenderer.invoke("pi:subapps:list-jobs", installationId),
  cancelJob: async jobId => await ipcRenderer.invoke("pi:subapps:cancel-job", jobId),
  clearCompletedJobs: async installationId => await ipcRenderer.invoke("pi:subapps:clear-completed-jobs", installationId),
  onInstallCandidate: listener => {
    const handler = (_event: IpcRendererEvent, candidateId: unknown): void => { if (typeof candidateId === "string") listener(candidateId) }
    ipcRenderer.on("pi:subapps:install-candidate", handler)
    return () => ipcRenderer.removeListener("pi:subapps:install-candidate", handler)
  },
  onUiClosed: listener => {
    const handler = (_event: IpcRendererEvent, installationId: unknown): void => { if (typeof installationId === "string") listener(installationId) }
    ipcRenderer.on("pi:subapps:ui-closed", handler)
    return () => ipcRenderer.removeListener("pi:subapps:ui-closed", handler)
  },
  onBrowserOpen: listener => {
    const handler = (_event: IpcRendererEvent, request: unknown): void => {
      if (typeof request !== "object" || request === null) return
      const value = request as { installationId?: unknown; url?: unknown }
      if (typeof value.installationId === "string" && typeof value.url === "string") listener({ installationId: value.installationId, url: value.url })
    }
    ipcRenderer.on("pi:subapps:browser-open", handler)
    return () => ipcRenderer.removeListener("pi:subapps:browser-open", handler)
  },
})

const hostOverlay: HostOverlayHostBridge = Object.freeze({
  openSettings: async () => await ipcRenderer.invoke("pi:host-overlay:open-settings"),
  onClosed: listener => {
    const handler = (): void => listener()
    ipcRenderer.on("pi:host-overlay:closed", handler)
    return () => ipcRenderer.removeListener("pi:host-overlay:closed", handler)
  },
})

const browser: BrowserHostBridge = Object.freeze({
  open: async (url, installationId) => await ipcRenderer.invoke("pi:browser:open", { url, installationId }),
  newTab: async url => await ipcRenderer.invoke("pi:browser:new-tab", url),
  selectTab: async tabId => await ipcRenderer.invoke("pi:browser:select-tab", tabId),
  closeTab: async tabId => await ipcRenderer.invoke("pi:browser:close-tab", tabId),
  navigate: async url => await ipcRenderer.invoke("pi:browser:navigate", url),
  back: async () => await ipcRenderer.invoke("pi:browser:back"),
  forward: async () => await ipcRenderer.invoke("pi:browser:forward"),
  reload: async () => await ipcRenderer.invoke("pi:browser:reload"),
  setBounds: async bounds => await ipcRenderer.invoke("pi:browser:set-bounds", bounds),
  close: async () => await ipcRenderer.invoke("pi:browser:close"),
  onState: listener => {
    const handler = (_event: IpcRendererEvent, state: BrowserState): void => listener(state)
    ipcRenderer.on("pi:browser:state", handler)
    return () => ipcRenderer.removeListener("pi:browser:state", handler)
  },
})

const api: PiBridge & { debug: { ping(): string } } = {
  invoke,
  subscribe,
  subapps,
  browser,
  hostOverlay,
  // 渲染进程是否真的拿到桥：占位页与自测用它确认。
  debug: { ping: () => "pong" },
}

// 把封装好的 `api` 对象，挂载到全局 `window.pi` 上，让隔离的渲染页面（Vue/React/ 原生页面）安全调用
contextBridge.exposeInMainWorld("pi", api)
