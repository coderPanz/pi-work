/**
 * Electron 主进程入口
 * 三件事：创建窗口、配置 `DesktopRuntime`（存储 → Harness → IPC/推送）
 */
import path from "node:path"
import { fileURLToPath } from "node:url"

/**
 * Electron 主进程
 * - `app`：控制 electron 应用生命周期
 * - `BrowserWindow`：创建渲染进程和 electron 窗口
 * - `IpcMainInvokeEvent`：ipc 调用事件的工具和类型
 */
import { app, BrowserWindow, dialog, type IpcMainInvokeEvent } from "electron"
// 推送通信（通信的一种）
import type { PushChannel, PushMap } from "@pi/shared-types"
import type { SubappPlatform } from "./subapps/platform.ts"

/** 主窗口命令通道：发送方校验 + 通道白名单 */
import { registerIpc } from "./ipc.ts"
/** 纯 Node 的运行时装配（存储 → Harness → 会话/帧/审批/路由）； */
import { DesktopRuntime } from "./runtime.ts"
import { loadDesktopEnv } from "./config.ts"
import { registerSubappScheme } from "./subapps/scheme.ts"
import { registerSubappInstallIpc } from "./subapps/ipc.ts"
import { registerBrowser } from "./browser.ts"
import { installFatalErrorHandlers } from "./fatal-errors.ts"
import { registerHostOverlay, rendererFileUrl, type HostOverlayController } from "./host-overlay.ts"
import { ConnectorService } from "./connectors/service.ts"
import { createConnectorAuthoringExtension } from "./connectors/authoring.ts"
import { createConnectorHostOperations } from "./connectors/host-operations.ts"
import { HostConnectorTools } from "./connectors/host-tools.ts"

// 输出管道断开时 Electron 默认会为每个 EPIPE 再弹一次错误框；这里只提示一次并强制退出。
installFatalErrorHandlers(process, {
  showDialog: (title, message, detail) => dialog.showErrorBox(title, `${message}\n\n${detail}`),
  exit: code => app.exit(code),
})

/** `file://` 协议 URL → 原生绝对路径。 */
const mainDir = path.dirname(fileURLToPath(import.meta.url))
if (!app.isPackaged) loadDesktopEnv(path.resolve(app.getAppPath(), "../../.env"))
const devServerUrl = process.env.PI_DEV_SERVER_URL
// 必须在 Electron ready 前注册，确保 pi-subapp:// 是受 Chromium 同源策略保护的标准 origin。
registerSubappScheme()

// 单例锁
const gotLock = app.requestSingleInstanceLock()

if (!gotLock) {
  app.quit()
} else {
  let mainWindow: BrowserWindow | undefined // 主窗口
  let runtime: DesktopRuntime | undefined // 桌面端 harness 运行时
  let connectors: ConnectorService | undefined
  let hostConnectorTools: HostConnectorTools | undefined
  let unregisterIpc: (() => void) | undefined // 注销 IPC 回调
  let subappPlatform: SubappPlatform | undefined
  let subappInit: Promise<SubappPlatform | undefined> | undefined
  let subappInitError: unknown
  let unregisterSubappIpc: (() => void) | undefined
  let browserController: ReturnType<typeof registerBrowser> | undefined
  let hostOverlay: HostOverlayController | undefined
  const startupAt = Date.now()
  let readyAt = 0
  //  停流程：「停推送 → 结算审批 → 停帧 → 关 Harness」
  let stopping: Promise<void> | undefined

  // 聚焦已有的窗口
  const focusExisting = (): void => {
    if (mainWindow === undefined || mainWindow.isDestroyed()) return
    if (mainWindow.isMinimized()) mainWindow.restore()
    mainWindow.focus()
  }

  // 主进程 → 渲染进程：单向推送
  const publish = <K extends PushChannel>(
    channel: K, // 通道名
    payload: PushMap[K], // 通道载荷
  ): void => {
    if (mainWindow === undefined || mainWindow.isDestroyed()) return
    /**
     * webContents 相当于浏览器的 tab 页：负责加载 HTML、执行渲染进程的 JS
     * 将消息发送给渲染进程：渲染进程通过 ipcRenderer.on(channel, …) 监听并处理
     */
    mainWindow.webContents.send(channel, payload) // 【通道名，载荷】
  }

  /** 接受可信任窗口发过来的 IPC */
  const isTrustedSender = (event: IpcMainInvokeEvent): boolean =>
    mainWindow !== undefined &&
    !mainWindow.isDestroyed() &&
    event.sender.id === mainWindow.webContents.id

  /** 
   * 创建窗口
   * - new BrowserWindow(...) 创建的是「一个原生窗口 + 一个页面（webContents）」；
    - webPreferences 定该页面的权限
    - loadFile(...) → 让这个页面开始加载，此时才有渲染进程；ready-to-show 后 show() 才画到屏幕上
  */
  const createWindow = async (): Promise<BrowserWindow> => {
    const created = new BrowserWindow({
      width: 1100,
      height: 760,
      minWidth: 720,
      minHeight: 480,
      show: false, // 等 ready-to-show，避免白屏一闪
      title: "WorkPi",
      backgroundColor: process.platform === "darwin" ? "#00000000" : "#ffffff",
      ...(process.platform === "darwin"
        ? {
            titleBarStyle: "hiddenInset" as const,
            // 与侧栏独立拖动区垂直居中，不覆盖 WorkPi 品牌行。
            trafficLightPosition: { x: 18, y: 20 },
            vibrancy: "sidebar" as const,
            visualEffectState: "followWindow" as const,
          }
        : {}),
      webPreferences: {
        preload: path.join(mainDir, "../preload/index.cjs"),
        contextIsolation: true, // 渲染进程与 preload 分处两个上下文，只能经 contextBridge 通信
        nodeIntegration: false, // 渲染进程拿不到 Node
        sandbox: true, // 渲染进程跑在 Chromium 沙箱里
        webSecurity: true, // 同源策略与 CORS 校验保持开启
      },
    })

    // loadFile/loadURL 期间页面就会调用 IPC，发送方校验必须已经认识这个窗口
    mainWindow = created
    browserController?.dispose()
    const controller = registerBrowser({
      host: created,
      isTrustedSender,
      isSubappVisible: installationId => subappPlatform?.isUiVisible(installationId) === true,
    })
    browserController = controller
    hostOverlay?.dispose()
    const overlay = registerHostOverlay({
      host: created,
      preload: path.join(mainDir, "../preload/overlay.cjs"),
      renderer: devServerUrl ?? rendererFileUrl(path.join(mainDir, "../renderer/index.html")),
      isTrustedSender,
    })
    hostOverlay = overlay
    created.once("closed", () => {
      overlay.dispose()
      if (hostOverlay === overlay) hostOverlay = undefined
      if (browserController === controller) {
        controller.dispose()
        browserController = undefined
      }
      if (mainWindow === created) mainWindow = undefined
    })
    if (subappPlatform !== undefined) {
      await subappPlatform.rebindHostWindow(created).catch(error => {
        console.error("[main] SubApp 平台重新绑定窗口失败", error)
      })
    }
    created.once("ready-to-show", () => created.show())

    created.webContents.on("did-finish-load", () => {
      console.log(
        "[main] 渲染进程已加载",
        devServerUrl ?? "file://…/dist/renderer/index.html",
        { elapsedMs: Date.now() - startupAt, sinceReadyMs: readyAt === 0 ? undefined : Date.now() - readyAt },
      )
    })
    created.webContents.on(
      "did-fail-load",
      (_event, code, description, url) => {
        console.error("[main] 渲染进程加载失败", { code, description, url })
      },
    )
    created.webContents.on("render-process-gone", (_event, details) => {
      console.error("[main] 渲染进程退出", details)
    })

    if (devServerUrl !== undefined) await created.loadURL(devServerUrl)
    else await created.loadFile(path.join(mainDir, "../renderer/index.html"))

    return created
  }

  /** 首屏完成后再初始化 SubApp 平台；失败只影响子应用，不阻断 Agent 主对话。 */
  const ensureSubappPlatform = async (): Promise<SubappPlatform> => {
    if (subappPlatform !== undefined) return subappPlatform
    if (subappInit === undefined) {
      subappInit = initializeSubappPlatform().then(platform => {
        if (platform === undefined) subappInit = undefined
        return platform
      }, error => {
        subappInit = undefined
        subappInitError = error
        return undefined
      })
    }
    const platform = await subappInit
    if (platform === undefined) {
      throw subappInitError instanceof Error ? subappInitError : new Error("SubApp 平台不可用。")
    }
    return platform
  }

  const initializeSubappPlatform = async (): Promise<SubappPlatform | undefined> => {
    const activeRuntime = runtime
    const activeWindow = mainWindow
    if (activeRuntime === undefined || activeWindow === undefined || activeWindow.isDestroyed()) return undefined
    const startedAt = Date.now()
    try {
      // 重模块按需加载：不打开子应用时，SubApp 运行时不会进入主进程首屏加载图。
      const [{ SubappPlatform }, { SubappPublisherRegistry }, { SubappLocalSigning }, { createSubappAuthoringExtension }] = await Promise.all([
        import("./subapps/platform.ts"),
        import("./subapps/publisher-registry.ts"),
        import("./subapps/local-signing.ts"),
        import("./subapps/authoring-tool.ts"),
      ])
      // 生产环境默认拒绝 unsigned package；受信任 key 仅从 Host data dir 读取。
      const publishers = new SubappPublisherRegistry(activeRuntime.info.dataDir)
      const packageTrust = await publishers.activeTrust(app.isPackaged)
      const localSigning = app.isPackaged ? new SubappLocalSigning(activeRuntime.info.dataDir, publishers) : undefined
      const platform = await SubappPlatform.open({
        dataRoot: activeRuntime.info.dataDir,
        host: activeWindow,
        ...(connectors === undefined ? {} : { hostOperations: () => createConnectorHostOperations(connectors!) }),
        ...(activeRuntime.subappKnowledge === undefined ? {} : { knowledge: activeRuntime.subappKnowledge }),
        closeSubappBrowser: installationId => browserController?.closeForInstallation(installationId),
        preload: path.join(mainDir, "../preload/subapp.cjs"),
        buildWorker: path.join(mainDir, "../build/subapp-build-worker.mjs"),
        storageWorker: path.join(mainDir, "subapp-storage-worker.mjs"),
        resourceWorker: path.join(mainDir, "subapp-resource-ledger-worker.mjs"),
        jobWorker: path.join(mainDir, "subapp-job-scheduler-worker.mjs"),
        packageWorker: path.join(mainDir, "subapp-package-builder-worker.mjs"),
        aiWorker: path.join(mainDir, "subapp-ai-session-worker.mjs"),
        eventWorker: path.join(mainDir, "subapp-event-bus-worker.mjs"),
        modelConfig: () => activeRuntime.subappModelConfig(),
        workspaceRoot: activeRuntime.paths.workspace,
        model: activeRuntime.info.model,
        defaultModel: activeRuntime.subappDefaultModel,
        models: activeRuntime.subappModels,
        registry: activeRuntime.registry,
        hostVersion: activeRuntime.info.appVersion,
        packageTrust,
        loadPackageTrust: async () => await publishers.activeTrust(app.isPackaged),
        prepareLocalBuild: localSigning === undefined ? undefined : async () => {
          const signer = await localSigning.signer()
          return { sign: hash => signer.sign(hash), trust: await publishers.activeTrust(true) }
        },
        rotateLocalSigning: localSigning === undefined ? undefined : async () => await localSigning.rotate(),
      })
      if (stopping !== undefined) {
        await platform.close()
        return undefined
      }
      subappPlatform = platform
      // 主 Agent 只能生成 installation candidate；安装 / grant 永远保留在主窗口的用户确认流程。
      activeRuntime.registry.install(createSubappAuthoringExtension({
        platform,
        workspaceRoot: activeRuntime.paths.workspace,
        trustedSenderId: () => mainWindow?.webContents.id ?? -1,
        onCandidate: candidateId => {
          // 权限审核是主窗口 DOM 弹窗；关闭其上方的原生设置覆盖层后再展示。
          hostOverlay?.close()
          platform.closeActiveUi()
          mainWindow?.webContents.send("pi:subapps:install-candidate", candidateId)
        },
      }))
      await platform.restore()
      console.log("[main] SubApp 平台就绪", { elapsedMs: Date.now() - startedAt, sinceReadyMs: readyAt === 0 ? undefined : Date.now() - readyAt })
      return platform
    } catch (error) {
      subappInitError = error
      console.error("[main] SubApp 平台初始化失败（主对话继续可用）", error)
      return undefined
    }
  }

  /** 收尾：停推送 → 结算审批 → 停帧 → 关 Harness（连存储一起收）。顺序在 `DesktopRuntime.close()` 里。 */
  const shutdown = (): Promise<void> => {
    stopping ??= (async () => {
      console.log("[main] 开始收尾：停推送 → 结算审批 → 停帧 → 关 Harness")
      unregisterIpc?.() // 注销 IPC 回调，也就是注销 pi.invoke 的ipc监听
      unregisterIpc = undefined
      await hostConnectorTools?.close().catch(() => undefined)
      hostConnectorTools = undefined
      unregisterSubappIpc?.()
      unregisterSubappIpc = undefined
      hostOverlay?.dispose()
      hostOverlay = undefined
      browserController?.dispose()
      browserController = undefined
      if (subappInit !== undefined) await subappInit.catch(() => undefined)
      await subappPlatform?.close()
      subappPlatform = undefined
      await runtime?.close()
      runtime = undefined
      console.log("[main] 收尾完成")
    })()
    return stopping
  }

  app.on("second-instance", focusExisting)

  app
    .whenReady()
    .then(async () => {
      readyAt = Date.now()
      console.log("[main] 启动", {
        electron: process.versions.electron,
        node: process.versions.node,
        chrome: process.versions.chrome,
      })

      // 主进程开始配置 desktop-harness-runtime
      runtime = await DesktopRuntime.open({
        dataDir: process.env.PI_DATA_DIR ?? app.getPath("userData"),
        publish,
        restart: () => {
          app.relaunch()
          // 先让 IPC 返回确认，再经 before-quit 的正常收尾路径退出。
          setTimeout(() => app.quit(), 100)
        },
        appVersion: app.getVersion(),
        platform: process.platform,
        versions: {
          electron: process.versions.electron,
          node: process.versions.node,
          chrome: process.versions.chrome,
        },
        log: (line, detail) => {
          if (process.env.PI_LOG_LEVEL === "debug")
            console.log("[core]", line, detail ?? "")
        },
      })

      connectors = new ConnectorService(runtime.info.dataDir)
      hostConnectorTools = new HostConnectorTools(runtime.registry, connectors, async ({ connector, tool, args }) => {
        const result = await dialog.showMessageBox(mainWindow!, {
          type: "warning",
          title: "确认执行连接器写入",
          message: `允许 WorkPi 主 Agent 调用「${connector.name}」的写入工具「${tool.description}」？`,
          detail: `${connector.id} · ${tool.name}

参数（JSON）：
${JSON.stringify(args, null, 2)?.slice(0, 1600) ?? "null"}`,
          buttons: ["取消", "允许本次调用"],
          defaultId: 0,
          cancelId: 0,
          noLink: true,
        })
        return result.response === 1
      })
      await hostConnectorTools.refresh()
      runtime.registry.install(createConnectorAuthoringExtension(connectors))
      unregisterIpc = registerIpc({
        runtime,
        connectors,
        createConnectorSession: async () => await runtime!.createAuxiliaryConversation({
          extensions: runtime!.registry.snapshot().installed().map(extension => extension.name),
          hidden: true,
        }),
        isTrustedSender,
        isTrustedOverlaySender: event => hostOverlay?.isSender(event) === true,
        onPerfMark: mark => console.log("[main] perf", {
          ...mark,
          sinceReadyMs: readyAt === 0 ? undefined : Math.round(mark.at - readyAt),
        }),
      })
      console.log("[main] 运行时就绪", { dataDir: runtime.info.dataDir })

      // 先注册 SubApp IPC：handler 内部按需等待平台初始化，页面不会抢在注册前发请求。
      unregisterSubappIpc = registerSubappInstallIpc({
        getPlatform: ensureSubappPlatform,
        isTrustedSender,
        hostDocumentUrl: devServerUrl ?? rendererFileUrl(path.join(mainDir, "../renderer/index.html")),
      })
      await createWindow()
      // 首屏加载完成后再预热 SubApp 平台；不占用首屏渲染关键路径。
      setTimeout(() => {
        if (stopping === undefined) void ensureSubappPlatform().catch(() => undefined)
      }, 300)
      // 空闲后记录一次常驻内存基线，便于比较优化前后资源占用。
      setTimeout(() => {
        if (stopping !== undefined) return
        const memory = process.memoryUsage()
        console.log("[main] perf memory", {
          rssMB: Math.round(memory.rss / 1024 / 1024),
          heapUsedMB: Math.round(memory.heapUsed / 1024 / 1024),
          sinceReadyMs: readyAt === 0 ? undefined : Date.now() - readyAt,
          subappReady: subappPlatform !== undefined,
        })
      }, 2500)
    })
    .catch((error: unknown) => {
      console.error("启动失败：", error)
      app.exit(1)
    })

  /** 窗口已存在时聚焦，否则创建新窗口 */
  app.on("activate", () => {
    if (BrowserWindow.getAllWindows().length > 0) {
      focusExisting()
      return
    }
    void createWindow().catch(error => console.error("[main] 重建窗口失败", error))
  })

  // 退出前先把 Harness 关干净
  app.on("before-quit", event => {
    if (stopping !== undefined) return
    event.preventDefault()
    void shutdown()
      .catch((error: unknown) => console.error("[main] 收尾失败", error))
      .finally(() => app.quit())
  })

  app.on("window-all-closed", () => {
    // macOS 上关窗不退出：后台任务该继续跑（Harness 还在主进程里）。
    if (process.platform !== "darwin") app.quit()
  })
}
