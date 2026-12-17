/**
 * 原生 Host 覆盖层的窄 preload。
 *
 * 覆盖层与主窗口使用同一份本地 renderer，但只拿到通用 `invoke` 和关闭能力；
 * 不暴露 Subapp、浏览器、推送订阅等主窗口能力。主进程还会按 sender 再做一次通道白名单。
 */
import { contextBridge, ipcRenderer } from "electron"

import { IPC_INVOKE_CHANNEL } from "@pi/shared-types"
import type { BridgeInvoke, HostOverlayBridge } from "@pi/shared-types"

const invoke: BridgeInvoke = async (channel, request) => await ipcRenderer.invoke(IPC_INVOKE_CHANNEL, channel, request)

const overlay: HostOverlayBridge = Object.freeze({
  close: async () => await ipcRenderer.invoke("pi:host-overlay:close"),
})

contextBridge.exposeInMainWorld("pi", Object.freeze({ invoke }))
contextBridge.exposeInMainWorld("piHostOverlay", overlay)
