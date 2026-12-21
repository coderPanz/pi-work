import { randomUUID } from "node:crypto"
import { BrowserWindow, dialog, ipcMain, type IpcMainInvokeEvent } from "electron"
import type { SubappCapabilityName, SubappInstallConfirmation, SubappUpgradeConfirmation } from "@pi/shared-types"

import { isDataOperationTarget, isEventAccess, isEventSource, readDataCall } from "./data-gateway.ts"
import type { SubappPlatform } from "./platform.ts"
import { isAppCall, isAppCallerIdentity, isAppInstallationId, isAppJobId, isAppMethodTarget } from "./service-schema.ts"

const weeklyReportChannel = "pi:subapps:prepare-weekly-report"
const knowledgeBaseChannel = "pi:subapps:prepare-knowledge-base"
const reviewChannel = "pi:subapps:get-install-review"
const channel = "pi:subapps:confirm-install"
const upgradeChannel = "pi:subapps:confirm-upgrade"
const canRotateChannel = "pi:subapps:can-rotate-local-signing"
const rotateChannel = "pi:subapps:rotate-local-signing"
const listChannel = "pi:subapps:list-installations"
const listAppMethodsChannel = "pi:subapps:list-app-methods"
const appMethodCallersChannel = "pi:subapps:list-app-method-callers"
const appJobStatusChannel = "pi:subapps:app-job-status"
const appJobCancelChannel = "pi:subapps:cancel-app-job"
const appMethodAccessChannel = "pi:subapps:set-app-method-access"
const listEventAccessChannel = "pi:subapps:list-event-access"
const eventAccessChannel = "pi:subapps:set-event-access"
const listEventSourcesChannel = "pi:subapps:list-event-sources"
const subscribeEventChannel = "pi:subapps:subscribe-event"
const unsubscribeEventChannel = "pi:subapps:unsubscribe-event"
const appDataChannel = "pi:subapps:app-data"
const callAppMethodChannel = "pi:subapps:call-app-method"
const renameChannel = "pi:subapps:rename-installation"
const setAiModelChannel = "pi:subapps:set-ai-model"
const openUiChannel = "pi:subapps:open-ui"
const closeUiChannel = "pi:subapps:close-ui"
const closeActiveUiChannel = "pi:subapps:close-active-ui"
const reloadUiChannel = "pi:subapps:reload-ui"
const setSidebarCollapsedChannel = "pi:subapps:set-sidebar-collapsed"
const setBrowserVisibleChannel = "pi:subapps:set-browser-visible"
const disableChannel = "pi:subapps:disable"
const enableChannel = "pi:subapps:enable"
const uninstallChannel = "pi:subapps:uninstall"
const revokeCapabilitiesChannel = "pi:subapps:revoke-capabilities"
const diagnosticsChannel = "pi:subapps:list-diagnostics"
const listJobsChannel = "pi:subapps:list-jobs"
const cancelJobChannel = "pi:subapps:cancel-job"
const clearCompletedJobsChannel = "pi:subapps:clear-completed-jobs"

/** 主窗口安装确认专用 IPC；Subapp Runtime 永远没有这个 channel 的 bridge。 */
export const registerSubappInstallIpc = (input: {
  getPlatform: () => Promise<SubappPlatform>
  isTrustedSender: (event: IpcMainInvokeEvent) => boolean
  hostDocumentUrl?: string
}): (() => void) => {
  const platform = async (): Promise<SubappPlatform> => await input.getPlatform()
  let rotating = false
  let preparingWeeklyReport = false
  let preparingKnowledgeBase = false
  let approvingAppMethod = false
  let approvingEvent = false
  const hostDocument = input.hostDocumentUrl === undefined ? undefined : new URL(input.hostDocumentUrl)
  const isTrustedMainFrame = (event: IpcMainInvokeEvent): boolean => {
    if (hostDocument === undefined || !input.isTrustedSender(event) || event.senderFrame === null || event.senderFrame !== event.sender.mainFrame) return false
    const senderUrl = URL.parse(event.senderFrame.url)
    if (senderUrl === null) return false
    return senderUrl.protocol === hostDocument.protocol && senderUrl.host === hostDocument.host && senderUrl.pathname === hostDocument.pathname
  }
  let appDocument: { senderId: number; signal: AbortSignal; close: () => void } | undefined
  const appDocumentSignal = (sender: Electron.WebContents): AbortSignal => {
    if (appDocument?.senderId === sender.id) return appDocument.signal
    appDocument?.close()
    const controller = new AbortController()
    const onNavigation = (details: { isMainFrame: boolean; isSameDocument: boolean }): void => {
      if (details.isMainFrame && !details.isSameDocument) close()
    }
    const close = (): void => {
      controller.abort()
      sender.removeListener("did-start-navigation", onNavigation)
      sender.removeListener("render-process-gone", close)
      sender.removeListener("destroyed", close)
      appDocument = undefined
    }
    sender.on("did-start-navigation", onNavigation)
    sender.once("render-process-gone", close)
    sender.once("destroyed", close)
    appDocument = { senderId: sender.id, signal: controller.signal, close }
    return controller.signal
  }
  ipcMain.handle(weeklyReportChannel, async event => {
    if (!input.isTrustedSender(event) || preparingWeeklyReport) throw new Error("当前无法准备研发周报应用。")
    preparingWeeklyReport = true
    try { return await (await platform()).prepareWeeklyReport(event.sender.id) }
    finally { preparingWeeklyReport = false }
  })
  ipcMain.handle(knowledgeBaseChannel, async event => {
    if (!input.isTrustedSender(event) || preparingKnowledgeBase) throw new Error("当前无法准备知识库应用。")
    preparingKnowledgeBase = true
    try { return await (await platform()).prepareKnowledgeBase(event.sender.id) }
    finally { preparingKnowledgeBase = false }
  })
  ipcMain.handle(reviewChannel, async (event, candidateId: unknown) => {
    if (!input.isTrustedSender(event)) throw new Error("不受信任的安装候选读取调用方。")
    if (typeof candidateId !== "string") throw new Error("安装候选 ID 无效。")
    return (await platform()).getInstallReview({ candidateId, trustedSenderId: event.sender.id })
  })
  ipcMain.handle(channel, async (event, request: unknown) => {
    if (!input.isTrustedSender(event)) throw new Error("不受信任的安装确认调用方。")
    if (!isConfirmation(request)) throw new Error("安装确认参数无效。")
    return await (await platform()).confirmInstall({ candidateId: request.candidateId, trustedSenderId: event.sender.id })
  })
  ipcMain.handle(upgradeChannel, async (event, request: unknown) => {
    if (!input.isTrustedSender(event)) throw new Error("不受信任的升级确认调用方。")
    if (!isUpgradeConfirmation(request)) throw new Error("升级确认参数无效。")
    return await (await platform()).confirmUpgrade({ ...request, trustedSenderId: event.sender.id })
  })
  ipcMain.handle(canRotateChannel, async event => {
    if (!input.isTrustedSender(event)) throw new Error("不受信任的签名密钥查询调用方。")
    return (await platform()).canRotateLocalSigning()
  })
  ipcMain.handle(rotateChannel, async event => {
    if (!input.isTrustedSender(event)) throw new Error("不受信任的签名密钥轮换调用方。")
    if (!(await platform()).canRotateLocalSigning() || rotating) throw new Error("签名密钥轮换不可用或正在进行。")
    const host = BrowserWindow.fromWebContents(event.sender)
    if (host === null) throw new Error("无法找到应用主窗口。")
    rotating = true
    try {
      const result = await dialog.showMessageBox(host, {
        type: "warning", title: "轮换本机签名密钥", message: "为之后构建的应用使用新的本机签名密钥？",
        detail: "已有应用仍使用原签名并可继续验证，旧公钥仍受信任；这不会撤销已泄露的密钥。相同版本的现有应用包不可覆盖，重新构建时需要增加版本号。",
        buttons: ["取消", "轮换密钥"], defaultId: 0, cancelId: 0, noLink: true,
      })
      if (result.response !== 1) return false
      await (await platform()).rotateLocalSigning()
      return true
    } finally { rotating = false }
  })
  ipcMain.handle(listChannel, async event => {
    if (!input.isTrustedSender(event)) throw new Error("不受信任的 Subapp 列表调用方。")
    return await (await platform()).listInstallations()
  })
  ipcMain.handle(listAppMethodsChannel, async (event, installationId: unknown) => {
    if (!isTrustedMainFrame(event) || (installationId !== undefined && !isAppInstallationId(installationId))) throw new Error("无效的应用方法查询。")
    return await (await platform()).appRpc.list(installationId)
  })
  ipcMain.handle(appMethodCallersChannel, async (event, target: unknown) => {
    if (!isTrustedMainFrame(event) || (!isDataOperationTarget(target) && !isAppMethodTarget(target))) throw new Error("无效的调用方查询。")
    return await (await platform()).appRpc.listCallers(target)
  })
  ipcMain.handle(appMethodAccessChannel, async (event, target: unknown, granted: unknown, caller: unknown) => {
    if (!isTrustedMainFrame(event) || (!isDataOperationTarget(target) && !isAppMethodTarget(target)) || typeof granted !== "boolean" ||
        (caller !== undefined && !isAppCallerIdentity(caller))) throw new Error("无效的应用方法授权请求。")
    if (caller === "agent" && isDataOperationTarget(target)) throw new Error("数据操作不支持主对话 Agent 调用方。")
    if (!granted) return await (await platform()).appRpc.setAccess(target, false, caller)
    if (approvingAppMethod) throw new Error("已有应用方法等待授权。")
    const host = BrowserWindow.fromWebContents(event.sender)
    if (host === null) throw new Error("无法找到应用主窗口。")
    const signal = appDocumentSignal(event.sender)
    approvingAppMethod = true
    try {
      return await (await platform()).appRpc.setAccess(target, async (method, callerName) => {
        if (signal.aborted) return false
        const agent = caller === "agent"
        const source = agent || caller === undefined ? callerName : `${callerName} · ${caller.installationId.slice(0, 8)}`
        const data = "resource" in method
        const name = data ? `${method.resource} · data.${method.operation}` : method.method
        const scope = data && method.fields !== undefined ? `\n字段：${method.fields.join("、")}` : ""
        const write = data ? method.operation === "write" : method.effect === "write"
        const collection = !data && method.writeCollection !== undefined ? `\n写入集合：${method.writeCollection}` : ""
        const response = await dialog.showMessageBox(host, {
          type: write ? "warning" : "question",
          title: data ? "授权应用数据" : "授权应用方法",
          message: `允许${agent ? callerName : caller === undefined ? callerName : `「${callerName}」`}${write ? "写入" : data ? "读取" : "调用"}「${method.displayName}」的${data ? "数据资源" : write ? "写入方法" : "只读方法"}？`,
          detail: `${source} → ${method.packageId} · ${method.installationId.slice(0, 8)}\n${name} · API v${method.apiVersion}${scope}${collection}\n${method.description}`,
          buttons: ["取消", "允许"], defaultId: 0, cancelId: 0, noLink: true, signal,
        })
        return response.response === 1 && !signal.aborted
      }, caller, signal)
    } finally { approvingAppMethod = false }
  })
  ipcMain.handle(listEventAccessChannel, async (event, installationId: unknown) => {
    if (!isTrustedMainFrame(event) || !isAppInstallationId(installationId)) throw new Error("无效的事件授权查询。")
    return (await platform()).eventBus.listAccess(installationId)
  })
  ipcMain.handle(eventAccessChannel, async (event, access: unknown, granted: unknown) => {
    if (!isTrustedMainFrame(event) || !isEventAccess(access) || typeof granted !== "boolean") throw new Error("无效的事件授权请求。")
    if (!granted) return await (await platform()).eventBus.setAccess(access, false)
    if (approvingEvent) throw new Error("已有事件授权等待确认。")
    const host = BrowserWindow.fromWebContents(event.sender)
    if (host === null) throw new Error("无法找到应用主窗口。")
    const signal = appDocumentSignal(event.sender)
    approvingEvent = true
    try {
      return await (await platform()).eventBus.setAccess(access, async entry => {
        if (signal.aborted) return false
        const subscriber = entry.subscriber
        const publishing = subscriber === undefined
        const subscriberName = publishing ? "发布方" : subscriber === "host" ? "主窗口" :
          (await (await platform()).installations.get(subscriber.installationId))?.displayName ?? subscriber.installationId
        const response = await dialog.showMessageBox(host, {
          type: "question",
          title: publishing ? "授权应用发布事件" : "授权应用订阅事件",
          message: publishing
            ? `允许「${entry.displayName}」发布事件「${entry.name}」？`
            : `允许「${subscriberName}」接收「${entry.displayName}」的事件「${entry.name}」？`,
          detail: `事件：${entry.name} · API v${entry.apiVersion}\n发布者：${entry.displayName} · ${entry.publisher.installationId.slice(0, 8)}` +
            (publishing ? "\n授权范围：发布" : `\n订阅方：${subscriberName}${subscriber === "host" ? "" : ` · ${subscriber.installationId.slice(0, 8)}`}\n投递方式：${entry.background === true ? "在线订阅与后台投递" : "在线订阅"}`),
          buttons: ["取消", "允许"], defaultId: 0, cancelId: 0, noLink: true, signal,
        })
        return response.response === 1 && !signal.aborted
      })
    } finally { approvingEvent = false }
  })
  ipcMain.handle(listEventSourcesChannel, async event => {
    if (!isTrustedMainFrame(event)) throw new Error("无效的主窗口事件来源查询。")
    return (await platform()).eventBus.listSources("host")
  })
  ipcMain.handle(subscribeEventChannel, async (event, id: unknown, source: unknown) => {
    if (!isTrustedMainFrame(event) || !isAppJobId(id) || !isEventSource(source)) throw new Error("无效的主窗口事件订阅请求。")
    const owner = event.sender.id
    const signal = appDocumentSignal(event.sender)
    if (signal.aborted) throw new Error("主窗口页面已离开，无法订阅事件。")
    const activePlatform = await platform()
    signal.addEventListener("abort", () => { void activePlatform.eventBus.closeDocument(owner) }, { once: true })
    return activePlatform.eventBus.subscribe(owner, id, source, "host", message => {
      if (!event.sender.isDestroyed()) event.sender.send("pi:subapps:event", { id, message })
    })
  })
  ipcMain.handle(unsubscribeEventChannel, async (event, id: unknown) => {
    if (!isTrustedMainFrame(event) || !isAppJobId(id)) throw new Error("无效的主窗口事件退订请求。")
    return (await platform()).eventBus.unsubscribe(event.sender.id, id)
  })
  ipcMain.handle(callAppMethodChannel, async (event, request: unknown) => {
    if (!isTrustedMainFrame(event) || !isAppCall(request)) throw new Error("无效的应用调用请求。")
    return await (await platform()).appRpc.call(request, appDocumentSignal(event.sender))
  })
  ipcMain.handle(appDataChannel, async (event, operation: unknown, request: unknown) => {
    if (!isTrustedMainFrame(event)) throw new Error("不受信任的数据请求。")
    if (operation === "list" && (request === undefined || isAppInstallationId(request))) return await (await platform()).appRpc.listData(request)
    const data = readDataCall(operation, request)
    if (data === undefined) return { requestId: randomUUID(), ok: false, code: "invalid_argument", message: "数据请求参数无效。" }
    return await (await platform()).appRpc.callData(data, appDocumentSignal(event.sender))
  })
  ipcMain.handle(appJobStatusChannel, async (event, jobId: unknown) => {
    if (!isTrustedMainFrame(event) || !isAppJobId(jobId)) throw new Error("无效的应用任务查询。")
    return await (await platform()).appRpc.jobStatus(jobId)
  })
  ipcMain.handle(appJobCancelChannel, async (event, jobId: unknown) => {
    if (!isTrustedMainFrame(event) || !isAppJobId(jobId)) throw new Error("无效的应用任务取消请求。")
    return await (await platform()).appRpc.cancelJob(jobId)
  })
  ipcMain.handle(renameChannel, async (event, installationId: unknown, name: unknown) => {
    if (!input.isTrustedSender(event) || typeof installationId !== "string" || typeof name !== "string") throw new Error("无效的 Subapp 重命名请求。")
    return await (await platform()).renameInstallation(installationId, name)
  })
  ipcMain.handle(setAiModelChannel, async (event, installationId: unknown, modelId: unknown) => {
    if (!input.isTrustedSender(event) || typeof installationId !== "string" || (modelId !== null && (typeof modelId !== "string" || modelId.length === 0 || modelId.length > 256 || modelId.trim() !== modelId))) throw new Error("无效的 Subapp 模型选择请求。")
    return await (await platform()).setAiModel(installationId, modelId === null ? undefined : modelId as string)
  })
  ipcMain.handle(openUiChannel, async (event, installationId: unknown) => {
    if (!input.isTrustedSender(event) || typeof installationId !== "string") throw new Error("无效的 Subapp UI 打开请求。")
    await (await platform()).openUi(installationId)
  })
  ipcMain.handle(closeUiChannel, async (event, installationId: unknown) => {
    if (!input.isTrustedSender(event) || typeof installationId !== "string") throw new Error("无效的 Subapp UI 关闭请求。")
    return (await platform()).closeUi(installationId)
  })
  ipcMain.handle(closeActiveUiChannel, async event => {
    if (!input.isTrustedSender(event)) throw new Error("无效的 Subapp UI 关闭请求。")
    return (await platform()).closeActiveUi()
  })
  ipcMain.handle(reloadUiChannel, async (event, installationId: unknown) => {
    if (!input.isTrustedSender(event) || typeof installationId !== "string") throw new Error("无效的 Subapp UI 刷新请求。")
    await (await platform()).reloadUi(installationId)
  })
  ipcMain.handle(setSidebarCollapsedChannel, async (event, collapsed: unknown) => {
    if (!input.isTrustedSender(event) || typeof collapsed !== "boolean") throw new Error("无效的 Host 侧栏布局请求。")
    return (await platform()).setWorkspaceSidebarCollapsed(collapsed)
  })
  ipcMain.handle(setBrowserVisibleChannel, async (event, installationId: unknown, visible: unknown) => {
    if (!input.isTrustedSender(event) || typeof installationId !== "string" || typeof visible !== "boolean") throw new Error("无效的浏览器布局请求。")
    return (await platform()).setWorkspaceBrowserVisible(installationId, visible)
  })
  ipcMain.handle(disableChannel, async (event, installationId: unknown) => {
    if (!input.isTrustedSender(event) || typeof installationId !== "string") throw new Error("无效的 Subapp 停用请求。")
    await (await platform()).disableInstallation(installationId)
  })
  ipcMain.handle(enableChannel, async (event, installationId: unknown) => {
    if (!input.isTrustedSender(event) || typeof installationId !== "string") throw new Error("无效的 Subapp 启用请求。")
    const installation = await (await platform()).installations.get(installationId)
    if (installation === undefined) throw new Error("应用不存在。")
    if (installation.recovery !== undefined) {
      if (!installation.recovery.retryAllowed) throw new Error(installation.recovery.message)
      const host = BrowserWindow.fromWebContents(event.sender)
      if (host === null) throw new Error("无法找到应用主窗口。")
      const result = await dialog.showMessageBox(host, {
        type: "warning",
        title: "重试中断的应用升级",
        message: `重试 ${installation.packageId} v${installation.packageVersion}？`,
        detail: installation.recovery.message,
        buttons: ["取消", "重试当前版本"],
        defaultId: 0,
        cancelId: 0,
        noLink: true,
      })
      if (result.response !== 1) return false
      await (await platform()).enableInstallation(installationId, installation)
    } else await (await platform()).enableInstallation(installationId)
    return true
  })
  ipcMain.handle(uninstallChannel, async (event, installationId: unknown) => {
    if (!input.isTrustedSender(event) || typeof installationId !== "string") throw new Error("无效的 Subapp 卸载请求。")
    const installation = await (await platform()).installations.get(installationId)
    if (installation === undefined) throw new Error("应用不存在。")
    const host = BrowserWindow.fromWebContents(event.sender)
    if (host === null) throw new Error("无法找到应用主窗口。")
    const result = await dialog.showMessageBox(host, {
      type: "warning",
      title: "卸载应用",
      message: `确定卸载 ${installation.packageId} v${installation.packageVersion}？`,
      detail: "卸载将永久删除此应用的本地数据、后台任务、登录状态，以及能确认属于此安装的工作区源码目录。内置包没有对应的工作区源码；来源不明确时会保留源码。此操作无法恢复。",
      buttons: ["取消", "确认卸载"],
      defaultId: 0,
      cancelId: 0,
      noLink: true,
    })
    if (result.response !== 1) return false
    await (await platform()).uninstallInstallation(installationId)
    return true
  })
  ipcMain.handle(revokeCapabilitiesChannel, async (event, installationId: unknown, capabilities: unknown) => {
    if (!input.isTrustedSender(event) || typeof installationId !== "string" || !Array.isArray(capabilities) || !capabilities.every(value => typeof value === "string")) throw new Error("无效的 Subapp 权限撤销请求。")
    return await (await platform()).revokeCapabilities(installationId, capabilities as SubappCapabilityName[])
  })
  ipcMain.handle(diagnosticsChannel, async (event, kind: unknown, installationId: unknown) => {
    if (!input.isTrustedSender(event) || (kind !== "sdk" && kind !== "jobs") || (installationId !== undefined && typeof installationId !== "string")) throw new Error("无效的 Subapp 诊断读取请求。")
    return await (await platform()).listDiagnostics({ kind, installationId })
  })
  ipcMain.handle(listJobsChannel, async (event, installationId: unknown) => {
    if (!input.isTrustedSender(event) || (installationId !== undefined && typeof installationId !== "string")) throw new Error("无效的 Subapp Job 列表请求。")
    return await (await platform()).listJobs(installationId)
  })
  ipcMain.handle(cancelJobChannel, async (event, jobId: unknown) => {
    if (!input.isTrustedSender(event) || typeof jobId !== "string") throw new Error("无效的 Subapp Job 取消请求。")
    await (await platform()).cancelJob(jobId)
  })
  ipcMain.handle(clearCompletedJobsChannel, async (event, installationId: unknown) => {
    if (!input.isTrustedSender(event) || typeof installationId !== "string") throw new Error("无效的 Subapp Job 清理请求。")
    return await (await platform()).clearCompletedJobs(installationId)
  })
  return () => {
    ipcMain.removeHandler(weeklyReportChannel)
    ipcMain.removeHandler(knowledgeBaseChannel)
    ipcMain.removeHandler(reviewChannel)
    ipcMain.removeHandler(channel)
    ipcMain.removeHandler(upgradeChannel)
    ipcMain.removeHandler(canRotateChannel)
    ipcMain.removeHandler(rotateChannel)
    ipcMain.removeHandler(listChannel)
    ipcMain.removeHandler(listAppMethodsChannel)
    ipcMain.removeHandler(appMethodCallersChannel)
    ipcMain.removeHandler(appJobStatusChannel)
    ipcMain.removeHandler(appJobCancelChannel)
    ipcMain.removeHandler(appMethodAccessChannel)
    ipcMain.removeHandler(listEventAccessChannel)
    ipcMain.removeHandler(eventAccessChannel)
    ipcMain.removeHandler(listEventSourcesChannel)
    ipcMain.removeHandler(subscribeEventChannel)
    ipcMain.removeHandler(unsubscribeEventChannel)
    ipcMain.removeHandler(callAppMethodChannel)
    ipcMain.removeHandler(appDataChannel)
    appDocument?.close()
    ipcMain.removeHandler(renameChannel)
    ipcMain.removeHandler(setAiModelChannel)
    ipcMain.removeHandler(openUiChannel)
    ipcMain.removeHandler(closeUiChannel)
    ipcMain.removeHandler(closeActiveUiChannel)
    ipcMain.removeHandler(reloadUiChannel)
    ipcMain.removeHandler(setSidebarCollapsedChannel)
    ipcMain.removeHandler(setBrowserVisibleChannel)
    ipcMain.removeHandler(disableChannel)
    ipcMain.removeHandler(enableChannel)
    ipcMain.removeHandler(uninstallChannel)
    ipcMain.removeHandler(revokeCapabilitiesChannel)
    ipcMain.removeHandler(diagnosticsChannel)
    ipcMain.removeHandler(listJobsChannel)
    ipcMain.removeHandler(cancelJobChannel)
    ipcMain.removeHandler(clearCompletedJobsChannel)
  }
}

const isConfirmation = (value: unknown): value is SubappInstallConfirmation =>
  typeof value === "object" && value !== null
  && typeof (value as { candidateId?: unknown }).candidateId === "string"

const isUpgradeConfirmation = (value: unknown): value is SubappUpgradeConfirmation =>
  isConfirmation(value)
  && typeof (value as Partial<SubappUpgradeConfirmation>).installationId === "string"
  && ((value as Partial<SubappUpgradeConfirmation>).reviewToken === undefined || typeof (value as Partial<SubappUpgradeConfirmation>).reviewToken === "string")
