import { lazy, Suspense, useCallback, useEffect, useRef, useState } from "react"

import { EntryKind, failedInput, hostUnavailable, submissionFailure } from "@pi/shared-types"
import type { ApprovalMode, ChatImage, ConversationId, RecoveryView, SecurityView, SubappInstallation, WorkspaceGrantScope, WorkspaceTrust, WorkspaceView } from "@pi/shared-types"

import { ApprovalBar } from "./components/ApprovalBar.tsx"
import { AssistantAvatar } from "./components/AssistantAvatar.tsx"
import { Composer } from "./components/Composer.tsx"
import { ConversationTree } from "./components/ConversationTree.tsx"
import { Icon } from "./components/Icon.tsx"
import { MessageList } from "./components/MessageList.tsx"
import { HostFailureBanner } from "./components/HostFailureBanner.tsx"
import { ModelSettingsDialog } from "./components/ModelSettingsDialog.tsx"
import { SubappCreationProgress } from "./components/SubappCreationProgress.tsx"
import { SecurityCenterDialog } from "./components/SecurityCenterDialog.tsx"
import { WelcomeGreeting } from "./components/Welcome.tsx"
import {
  approvalModeOf,
  compactionFailure,
  conversationModel,
  conversationThinking,
  generationFailure,
  isRunning,
  queuedItems,
  toolSlots,
  touchedPaths,
} from "./docs.ts"
import { invoke, IpcCallError } from "./ipc.ts"
import { useConversation } from "./hooks/useConversation.ts"
import { useConversationNavigation } from "./hooks/useConversationNavigation.ts"
import { useModelSettings } from "./hooks/useModelSettings.ts"
import { useApprovals, useHost } from "./hooks/useHost.ts"
import { useChanges } from "./hooks/useChanges.ts"
import { useCountdownAt } from "./hooks/useCountdown.ts"
import { useNow } from "./hooks/useNow.ts"
import { useSubmission } from "./hooks/useSubmission.ts"
import { useSubapps } from "./hooks/useSubapps.ts"
import { useBrowser } from "./hooks/useBrowser.ts"
import { ChatDrafts } from "./lib/chatDrafts.ts"
import { conversationView } from "./lib/conversationView.ts"
import { Button } from "./components/ui/Button.tsx"
import { Dialog } from "./components/ui/Dialog.tsx"

// 子应用相关界面按需加载：首屏只渲染对话工作区，不让工坊/安装/浏览器进入首屏 chunk。
const SubappWorkshop = lazy(() => import("./components/SubappWorkshop.tsx").then(module => ({ default: module.SubappWorkshop })))
const SubappInstallDialog = lazy(() => import("./components/SubappInstallDialog.tsx").then(module => ({ default: module.SubappInstallDialog })))
const ConnectorsPage = lazy(() => import("./components/ConnectorsPage.tsx").then(module => ({ default: module.ConnectorsPage })))
const SubappSidebarMenu = lazy(() => import("./components/SubappSidebarMenu.tsx").then(module => ({ default: module.SubappSidebarMenu })))
const BrowserPanel = lazy(() => import("./components/BrowserPanel.tsx").then(module => ({ default: module.BrowserPanel })))

export function App() {
  // 获取应用信息和状态，host.status 左侧会话列表的汇总信息
  const host = useHost()
  const unavailable = hostUnavailable(host.status)
  // 模型配置（密钥不回显）；保存后只影响新建会话
  const modelSettings = useModelSettings(host.loaded)
  const [settingsOpen, setSettingsOpen] = useState(false)
  const [securityOpen, setSecurityOpen] = useState(false)
  const [securityView, setSecurityView] = useState<SecurityView | undefined>(undefined)
  const [recoveryView, setRecoveryView] = useState<RecoveryView | undefined>(undefined)
  const [connectorsOpen, setConnectorsOpen] = useState(false)
  // 侧栏收起后保留窄栏，展开按钮始终可发现；偏好在本机持久化。
  const [sidebarCollapsed, setSidebarCollapsed] = useState(() => localStorage.getItem("pi.sidebar.collapsed") === "true")
  const [recentExpanded, setRecentExpanded] = useState(() => localStorage.getItem("pi.sidebar.recentExpanded") !== "false")
  const [error, setError] = useState<string | undefined>(undefined)
  // 会话级权限模式（`app.permission-mode`，兼容旧 `app.approval-mode`）；带会话 id，切会话时不会先显示上一个会话的档位。
  const [approvalSetting, setApprovalSetting] = useState<{ readonly conversationId: ConversationId; readonly mode: ApprovalMode } | undefined>(undefined)
  const [workspaceSetting, setWorkspaceSetting] = useState<{ readonly conversationId: ConversationId; readonly view: WorkspaceView } | undefined>(undefined)
  const subapps = useSubapps(host.loaded, setError)
  const browser = useBrowser(setError)
  // 原生覆盖层关闭后重新读取设置，确保保存 / 清除密钥后的状态同步回主窗口。
  useEffect(() => {
    const bridge = window.pi?.hostOverlay
    if (bridge === undefined) return
    return bridge.onClosed(() => { void modelSettings.refresh().catch(() => {}) })
  }, [modelSettings.refresh])
  const openSettings = (): void => {
    const bridge = window.pi?.hostOverlay
    // Subapp 是独立原生视图，普通 DOM 弹窗会被它盖住；此时改用最上层原生覆盖层。
    if (subapps.activeId !== undefined && bridge !== undefined) {
      void bridge.openSettings().catch(error => setError(error instanceof Error ? error.message : "无法显示设置。"))
      return
    }
    setSettingsOpen(true)
  }
  const returnToConversation = subapps.returnToConversation
  const openWorkshop = (): void => { browser.close(); setConnectorsOpen(false); subapps.openWorkshop() }
  const openConnectors = (): void => { browser.close(); subapps.returnToConversation(); setConnectorsOpen(true) }
  const openSubapp = (installation: SubappInstallation): void => { browser.close(); subapps.openApp(installation) }
  useEffect(() => window.pi?.subapps.onBrowserOpen(request => {
    if (!subapps.workshopOpen && subapps.activeId === request.installationId) browser.show(request.url, request.installationId)
  }), [browser.show, subapps.activeId, subapps.workshopOpen])
  useEffect(() => {
    if (browser.installationId !== undefined && browser.installationId !== subapps.activeId) browser.close()
  }, [browser.close, browser.installationId, subapps.activeId])
  useEffect(() => {
    const installationId = subapps.activeId
    if (installationId === undefined) return
    const visible = browser.open && browser.installationId === installationId
    void window.pi?.subapps.setWorkspaceBrowserVisible(installationId, visible).catch(() => {})
    return () => { void window.pi?.subapps.setWorkspaceBrowserVisible(installationId, false).catch(() => {}) }
  }, [browser.open, browser.installationId, subapps.activeId])
  useEffect(() => {
    localStorage.setItem("pi.sidebar.collapsed", String(sidebarCollapsed))
    void window.pi?.subapps.setWorkspaceSidebarCollapsed(sidebarCollapsed).catch(() => {})
  }, [sidebarCollapsed])
  useEffect(() => { localStorage.setItem("pi.sidebar.recentExpanded", String(recentExpanded)) }, [recentExpanded])
  // 文件在卡片内被编辑后，用它触发「本轮改动」刷新
  const [changesRevision, setChangesRevision] = useState(0)
  const [busyAction, setBusyAction] = useState<string | undefined>(undefined)
  const [drafts] = useState(() => new ChatDrafts())
  const [subappDraftId, setSubappDraftId] = useState<number | undefined>(undefined)
  // 会话动作共用错误出口；存储失效时同步读取宿主健康状态。
  const run = useCallback(
    async (label: string, action: () => Promise<void>) => {
      if (unavailable && label !== "重启") return false
      setBusyAction(label)
      setError(undefined)
      try {
        await action()
        return true
      } catch (cause) {
        if (cause instanceof IpcCallError && cause.code === "SESSION_FAILED") {
          await host.checkHealth().catch(() => {})
        }
        setError(cause instanceof Error ? cause.message : String(cause))
        return false
      } finally {
        setBusyAction(undefined)
      }
    },
    [unavailable, host.checkHealth],
  )

  const { selected, collapsed, draftOpen, recent, create, select, remove, rename, pin, toggle } = useConversationNavigation(host, run, returnToConversation, drafts)
  // 性能埋点：首屏提交与输入区可交互时间；主进程按 sinceReadyMs 汇总。
  const perfReported = useRef({ firstCommit: false, interactive: false })
  useEffect(() => {
    if (perfReported.current.firstCommit) return
    perfReported.current.firstCommit = true
    requestAnimationFrame(() => {
      void invoke("app.perf", { stage: "first-commit", at: Date.now() }).catch(() => {})
    })
  }, [])
  // 对话内容、流式生成的状态
  const conversation = useConversation(selected, !unavailable)
  useEffect(() => {
    if (perfReported.current.interactive || !host.loaded || selected === undefined) return
    perfReported.current.interactive = true
    requestAnimationFrame(() => {
      void invoke("app.perf", { stage: "interactive", at: Date.now() }).catch(() => {})
    })
  }, [host.loaded, selected])
  // 当前会话还有哪些工具调用在等你批准」
  const approvals = useApprovals(selected, !unavailable)
  // 用于追踪：用户发出去的指令 的生命周期
  const submission = useSubmission(selected, !unavailable)
  // 切换会话时读一次该会话的权限模式；没写过这份文档就按默认「自动批准」。
  useEffect(() => {
    if (selected === undefined || unavailable) return
    let current = true
    void invoke("doc.get", { conversationId: selected, kind: "app.permission-mode" }).then(value => {
      if (current) setApprovalSetting({ conversationId: selected, mode: approvalModeOf(value) })
    }).catch(() => {
      if (current) setApprovalSetting({ conversationId: selected, mode: "auto" })
    })
    void invoke("workspace.get", { conversationId: selected }).then(view => {
      if (current) setWorkspaceSetting({ conversationId: selected, view })
    }).catch(() => {
      if (current) setWorkspaceSetting(undefined)
    })
    return () => { current = false }
  }, [selected, unavailable])
  /**
   * 会话列表跟着条目走：用户消息落盘后，侧栏标题（第一条用户消息 / 它的摘要）才有内容。
   * 只依赖条数，一次对话里最多刷几次；主进程侧第一条用户消息有缓存，不会重复翻条目。
   */
  useEffect(() => {
    if (conversation.snapshot === undefined) return
    void host.refresh().catch(() => {})
  }, [conversation.snapshot?.entries.length, host.info, host.refresh])

  // 会话只读副本
  const snapshot = conversation.snapshot
  const currentModel = snapshot === undefined ? undefined : conversationModel(snapshot)
  const thinkingLevel = snapshot === undefined ? "off" : conversationThinking(snapshot)
  const approvalMode: ApprovalMode = selected !== undefined && approvalSetting?.conversationId === selected ? approvalSetting.mode : "auto"
  const workspaceView = selected !== undefined && workspaceSetting?.conversationId === selected ? workspaceSetting.view : undefined
  // 会话是否正忙
  const running = !unavailable && snapshot !== undefined && isRunning(snapshot)
  const lastUserIndex = snapshot?.entries.findLastIndex(entry => entry.kind === EntryKind.user) ?? -1
  const lastUser = lastUserIndex < 0 ? undefined : snapshot?.entries[lastUserIndex]
  // 等当前输入结束后再查询改动；发送和切换期间不展示上一轮的结果。
  const changesReady = !unavailable && snapshot !== undefined && snapshot.conversation.id === selected && !running
    && busyAction !== "发送" && busyAction !== "重试"
    && lastUser !== undefined && snapshot.entries.slice(lastUserIndex + 1).some(entry => entry.kind === EntryKind.assistant)
    && (submission === undefined || submission.status === "done" || submission.status === "unanswered")
    && (submission?.entryId === undefined || submission.entryId === lastUser.id)
  const changes = useChanges(selected, (snapshot?.entries.length ?? 0) + changesRevision, changesReady, submission?.id)
  // 正在自动重试的生成失败（来自快照的 pi.live.generation.retry）
  const retryFailure =
    snapshot === undefined ? undefined : generationFailure(snapshot)
  // 本轮提交的终态失败（来自提交追踪，需结合快照校验是否仍属当前上下文）
  const terminalFailure = submissionFailure(submission, snapshot)
  // 重试要复用那次失败的输入原文；拿不到就不给按钮，不猜内容
  const retryInput = failedInput(submission, snapshot)
  const retryInSeconds = useCountdownAt(retryFailure?.retryAt)
  // 最近一次压缩失败（来自快照的 pi.live.compactionFailure）
  const compactionError =
    snapshot === undefined ? undefined : compactionFailure(snapshot)
  // 排队等待进上下文的输入（来自快照的 pi.inbox）
  const queued = snapshot === undefined ? [] : queuedItems(snapshot)
  // 本轮工具调用状态的数据提取
  const tools = snapshot === undefined ? [] : toolSlots(snapshot)
  // 相对时间自己走：侧栏的「刚刚 / 5分钟前」要跟着时间变
  const now = useNow()
  // 「新建会话」只在动作在飞时置灰；当前会话还是空草稿时按钮照旧可点，只是点了不再新建（见 create）
  const createDisabled = unavailable || busyAction !== undefined
  const conversationVisible = !subapps.workshopOpen && !connectorsOpen && subapps.activeId === undefined
  const createSubappConversation = (): void => {
    create(conversationId => setSubappDraftId(conversationId))
  }

  const send = async (text: string, images: readonly ChatImage[]): Promise<boolean> => {
    if (selected === undefined) return false
    return await run("发送", async () => {
      await invoke("conv.submit", { conversationId: selected, text, images })
      // 提交成功后刷新失败不能让用户误以为消息没发出，造成重复提交。
      await host.refresh().catch(() => {})
    })
  }

  const abort = (): void => {
    if (selected === undefined) return
    void run("停止", async () => {
      await invoke("conv.abort", { conversationId: selected })
    })
  }

  /** 重试：用新的 requestId 重新提交同一段输入（复用旧 id 会命中幂等键，等于没重发）。 */
  const retry = (): void => {
    if (selected === undefined || retryInput === undefined) return
    void run("重试", async () => {
      await invoke("conv.submit", {
        conversationId: selected,
        text: retryInput.text,
        images: retryInput.images,
        requestId: crypto.randomUUID(),
      })
      await host.refresh()
    })
  }
  const generationNotice = retryFailure === undefined && terminalFailure === undefined ? undefined : {
    message: retryFailure?.message ?? terminalFailure ?? "",
    ...(retryFailure === undefined && retryInput !== undefined ? { onRetry: retry } : {}),
    retryDisabled: unavailable || busyAction !== undefined,
    retrying: busyAction === "重试",
    ...(retryFailure !== undefined && retryInSeconds !== undefined ? { retryInSeconds } : {}),
  }
  // 空会话时问候、输入区与建议胶囊合成一组居中摆放；有内容后恢复消息区 + 底部输入区。
  const view = conversationView({
    snapshot,
    tools,
    running,
    queued,
    hasNotice: generationNotice !== undefined || compactionError !== undefined,
    installations: subapps.installations,
    installCandidateId: subapps.installCandidateId,
  })
  const emptyVariant = selected === subappDraftId ? "subapp" : "default"
  const composer = (
    <Composer
      key={`composer:${selected ?? "none"}`}
      conversationId={selected}
      drafts={drafts}
      disabled={unavailable || selected === undefined}
      running={running}
      modelOptions={modelSettings.view?.models ?? []}
      modelId={currentModel}
      thinkingLevel={thinkingLevel}
      modelDisabled={unavailable || selected === undefined || snapshot?.conversation.id !== selected || running || queued.length > 0 || busyAction !== undefined}
      onModelChange={async modelId => selected === undefined ? false : await run("切换模型", async () => { await invoke("conv.setModel", { conversationId: selected, modelId }) })}
      onThinkingChange={async level => selected === undefined ? false : await run("切换思考强度", async () => { await invoke("conv.setThinking", { conversationId: selected, thinkingLevel: level }) })}
      approval={{
        mode: approvalMode,
        disabled: unavailable || selected === undefined || busyAction !== undefined,
        onChange: async mode => selected === undefined ? false : await run("切换权限模式", async () => {
          const saved = await invoke("conv.setApproval", { conversationId: selected, mode })
          setApprovalSetting({ conversationId: selected, mode: saved.mode })
        }),
        onOpenSecurity: () => {
          setSecurityOpen(true)
          void invoke("security.get", selected === undefined ? {} : { conversationId: selected }).then(setSecurityView).catch(error => setError(error instanceof Error ? error.message : "无法读取安全中心。"))
          if (selected !== undefined) void invoke("recovery.get", { conversationId: selected }).then(setRecoveryView).catch(() => setRecoveryView(undefined))
        },
      }}
      workspace={workspaceView === undefined ? undefined : {
        view: workspaceView,
        disabled: unavailable || selected === undefined || busyAction !== undefined,
        onBindProject: async () => selected === undefined ? false : await run("绑定项目文件夹", async () => {
          const view = await invoke("workspace.bindProject", { conversationId: selected })
          setWorkspaceSetting({ conversationId: selected, view })
        }),
        onResetTask: async () => selected === undefined ? false : await run("使用任务工作区", async () => {
          const view = await invoke("workspace.resetTask", { conversationId: selected })
          setWorkspaceSetting({ conversationId: selected, view })
        }),
        onSetTrust: async (trust: WorkspaceTrust) => selected === undefined ? false : await run("切换工作区信任", async () => {
          const view = await invoke("workspace.setTrust", { conversationId: selected, trust })
          setWorkspaceSetting({ conversationId: selected, view })
        }),
        onAddGrant: async input => selected === undefined ? false : await run("授权目录", async () => {
          const view = await invoke("workspace.addGrant", { conversationId: selected, ...input })
          setWorkspaceSetting({ conversationId: selected, view })
        }),
        onRemoveGrant: async (path: string, scope: WorkspaceGrantScope) => selected === undefined ? false : await run("移除目录授权", async () => {
          const view = await invoke("workspace.removeGrant", { conversationId: selected, path, scope })
          setWorkspaceSetting({ conversationId: selected, view })
        }),
      }}
      onSend={send}
      onAbort={abort}
    />
  )

  return (
    <main
      data-platform={host.info?.platform}
      className="pi-app flex h-dvh min-h-0 flex-col overflow-hidden font-sans text-[13px] text-primary"
    >
      {securityOpen && securityView !== undefined ? (
        <SecurityCenterDialog
          view={securityView}
          disabled={unavailable}
          onClose={() => setSecurityOpen(false)}
          onAddRule={async input => await run("添加安全规则", async () => {
            const view = await invoke("security.addRule", input)
            setSecurityView(view)
          })}
          onUpdateRule={async input => await run("修改安全规则", async () => {
            const view = await invoke("security.updateRule", input)
            setSecurityView(view)
          })}
          onMoveRule={async (id, direction) => await run("调整安全规则顺序", async () => {
            const view = await invoke("security.moveRule", { id, direction })
            setSecurityView(view)
          })}
          onRemoveRule={async id => await run("移除安全规则", async () => {
            const view = await invoke("security.removeRule", { id })
            setSecurityView(view)
          })}
          onSetToolEnabled={async (name, enabled) => await run("切换工具开关", async () => {
            const view = await invoke("security.setToolEnabled", { name, enabled })
            setSecurityView(view)
          })}
          onClearAudit={async () => await run("清空审计", async () => {
            const view = await invoke("security.clearAudit", selected === undefined ? {} : { conversationId: selected })
            setSecurityView(view)
          })}
          onExportAudit={async () => await run("导出审计", async () => {
            const result = await invoke("security.exportAudit", selected === undefined ? {} : { conversationId: selected })
            const blob = new Blob([result.json], { type: "application/json;charset=utf-8" })
            const url = URL.createObjectURL(blob)
            const anchor = document.createElement("a")
            anchor.href = url
            anchor.download = `workpi-security-audit-${new Date().toISOString().slice(0, 10)}.json`
            anchor.click()
            URL.revokeObjectURL(url)
          })}
          recovery={recoveryView}
          onRestore={async (kind, id) => selected === undefined ? false : await run("恢复文件", async () => {
            const view = await invoke("recovery.restore", { conversationId: selected, kind, id })
            setRecoveryView(view)
          })}
          onClearTrash={async () => selected === undefined ? false : await run("清空回收站", async () => {
            const view = await invoke("recovery.clearTrash", { conversationId: selected })
            setRecoveryView(view)
          })}
        />
      ) : null}
      {settingsOpen ? (
        <ModelSettingsDialog
          view={modelSettings.view}
          disabled={unavailable}
          onClose={() => setSettingsOpen(false)}
          onSave={modelSettings.save}
          onClearKey={modelSettings.clearKey}
        />
      ) : null}

      {subapps.installCandidateId === null ? null : <Suspense fallback={null}><SubappInstallDialog key={subapps.installCandidateId} candidateId={subapps.installCandidateId} onInstalled={subapps.refresh} onClose={() => subapps.closeInstallDialog(subapps.installCandidateId!)} /></Suspense>}

      <HostFailureBanner status={host.status} restarting={busyAction === "重启"} onRestart={() => {
        void run("重启", host.restart)
      }} />
      {error === undefined ? null : (
        <Dialog
          title="操作失败"
          description="请查看错误信息后重试。"
          role="alertdialog"
          size="sm"
          closeLabel="关闭错误提示"
          onClose={() => setError(undefined)}
          footer={<Button variant="primary" onClick={() => setError(undefined)}>知道了</Button>}
        >
          <p role="alert" className="flex items-start gap-2 text-[12px] leading-5 text-danger">
            <Icon name="alert" className="mt-0.5 shrink-0" />
            <span className="min-w-0 break-words">{error}</span>
          </p>
        </Dialog>
      )}
      <fieldset disabled={unavailable} className="contents" aria-label="会话与工具操作">
      {/* 外侧 8px 留白 + 8px 间隙；侧栏卡 256/56px 加上留白后仍占 264/64px 轨道，原生子应用视图按同一几何定位。 */}
      <div className={`pi-shell grid min-h-0 flex-1 gap-2 p-2 ${sidebarCollapsed ? "grid-cols-[56px_minmax(0,1fr)]" : "grid-cols-[256px_minmax(0,1fr)]"}`}>
        <aside
          aria-label="会话侧栏"
          data-collapsed={sidebarCollapsed}
          className={sidebarCollapsed
            ? "pi-sidebar pi-panel flex min-h-0 flex-col items-center overflow-hidden bg-sidebar pb-3"
            : "pi-sidebar pi-panel flex min-h-0 flex-col overflow-hidden bg-sidebar px-3 pb-3"}
        >
          {sidebarCollapsed ? (
            <>
              <div className="pi-sidebar-topbar pi-sidebar-topbar--collapsed flex shrink-0 items-center justify-center">
                <SidebarCollapseButton collapsed onClick={() => setSidebarCollapsed(false)} />
              </div>
              <button
                className="mt-2 flex size-9 items-center justify-center rounded-lg text-primary hover:bg-hover active:bg-selection"
                aria-label="新建会话"
                data-tooltip="新建会话"
                disabled={createDisabled}
                onClick={() => { setConnectorsOpen(false); create() }}
              >
                <Icon name="new-conversation" className="size-4" />
              </button>
              <button
                className={`mt-1 flex size-9 items-center justify-center rounded-lg ${subapps.workshopOpen ? "bg-selection text-primary" : "text-secondary hover:bg-hover hover:text-primary"}`}
                aria-label="子应用"
                data-tooltip="子应用"
                onClick={openWorkshop}
              >
                <Icon name="subapp" className="size-4" />
              </button>
              <div className="mt-2 flex min-h-0 flex-1 flex-col items-center gap-1 overflow-y-auto py-1">
                {subapps.installations?.map(installation => (
                  <button
                    key={installation.installationId}
                    className={`flex size-8 shrink-0 items-center justify-center rounded-lg ${subapps.activeId === installation.installationId ? "bg-selection text-accent" : "text-tertiary hover:bg-hover hover:text-primary"}`}
                    aria-label={installation.displayName ?? installation.packageId}
                    data-tooltip={installation.displayName ?? installation.packageId}
                    onClick={() => openSubapp(installation)}
                  >
                    <span className="text-[11px] font-semibold">{(installation.displayName ?? installation.packageId).slice(0, 1).toUpperCase()}</span>
                  </button>
                ))}
              </div>
              <button
                className="mt-2 flex size-9 shrink-0 items-center justify-center rounded-lg text-secondary hover:bg-hover hover:text-primary"
                aria-label="最近会话"
                data-tooltip="最近会话"
                onClick={() => { setSidebarCollapsed(false); setRecentExpanded(true) }}
              >
                <Icon name="clock" className="size-4" />
              </button>
              <button
                className="mt-2 flex size-9 shrink-0 items-center justify-center rounded-xl text-secondary hover:bg-hover hover:text-accent"
                aria-label="设置"
                data-tooltip="设置"
                onClick={openSettings}
              >
                <Icon name="gear" className="size-4" />
              </button>
            </>
          ) : (
            <>
              {/* 保留原生窗口拖动区与侧栏切换。 */}
              <div className="pi-sidebar-topbar flex shrink-0 items-center justify-end">
                <SidebarCollapseButton collapsed={false} onClick={() => setSidebarCollapsed(true)} />
              </div>
              <div className="pi-titlebar pi-sidebar-brand mb-4 flex h-8 shrink-0 items-center gap-2.5 px-3">
                <AssistantAvatar className="size-7" />
                <div className="min-w-0">
                  <h1 className="truncate text-[15px] font-semibold tracking-tight">WorkPi</h1>
                </div>
                <span className="pi-brand-version">2.0</span>
              </div>
          <nav aria-label="工作空间" className="pi-sidebar-navigation shrink-0">
          {/* 一级导航只保留会话创建、子应用和最近会话。 */}
          <Button
            variant="ghost"
            className="pi-sidebar-nav-item"
            disabled={createDisabled}
            aria-current={draftOpen && conversationVisible ? "page" : undefined}
            onClick={() => { setConnectorsOpen(false); create() }}
            data-tooltip={
              draftOpen
                ? "当前会话还没开始：先发一条消息，再新建"
                : "新建一个空会话"
            }
          >
            <Icon name="new-conversation" className="size-4" />
            新建会话
          </Button>
          <div className="shrink-0">
            <div className={`pi-sidebar-subapps-row flex items-center${subapps.workshopOpen ? " is-active" : ""}`}>
            <button
              className="pi-sidebar-nav-item min-w-0 flex-1"
              aria-current={subapps.workshopOpen ? "page" : undefined}
              onClick={openWorkshop}
              data-tooltip="打开子应用"
            >
              <Icon name="subapp" className="size-4" />
              <span className="min-w-0 flex-1">子应用</span>
              {subapps.installations === undefined ? null : (
                <span className="text-[11px] tabular-nums text-tertiary">{subapps.installations.length}</span>
              )}
            </button>
            <button
                type="button"
                aria-label={subapps.expanded ? "收起子应用" : "展开子应用"}
                aria-expanded={subapps.expanded}
                className="mr-1.5 flex size-7 shrink-0 items-center justify-center rounded-md text-tertiary hover:text-primary"
                onClick={() => subapps.setExpanded(value => !value)}
              >
                <Icon name="chevron" className={`size-3 transition-transform ${subapps.expanded ? "rotate-90" : ""}`} />
              </button>
            </div>
            {subapps.expanded ? <div className="max-h-[min(24vh,168px)] overflow-y-auto"><Suspense fallback={null}><SubappSidebarMenu
              installations={subapps.installations}
              activeId={subapps.activeId}
              workshopActive={subapps.workshopOpen}
              onOpenWorkshop={openWorkshop}
              onOpenApp={openSubapp}
              onCloseApp={subapps.closeApp}
              onReloadApp={subapps.reloadApp}
              onRenameApp={subapps.renameApp}
              onUninstallApp={subapps.uninstallApp}
              uninstallingId={subapps.uninstallingId}
            /></Suspense></div> : null}
          </div>
          <button
            type="button"
            className={`pi-sidebar-nav-item${connectorsOpen ? " is-active" : ""}`}
            aria-current={connectorsOpen ? "page" : undefined}
            onClick={openConnectors}
            data-tooltip="管理外部工具连接器"
          >
            <Icon name="link" className="size-4" />
            <span className="min-w-0 flex-1">连接器</span>
          </button>
          </nav>

          <h2 className="mt-5 shrink-0">
            <button type="button" className="pi-sidebar-section-toggle" aria-expanded={recentExpanded} aria-controls="recent-conversations" onClick={() => setRecentExpanded(value => !value)}>
              最近会话
              <Icon name="chevron" className={`ml-auto size-3.5 transition-transform ${recentExpanded ? "rotate-90" : ""}`} />
            </button>
          </h2>

          <div className="mt-1 min-h-0 flex-1">
            <div id="recent-conversations" className="h-full space-y-1 overflow-y-auto" aria-label="最近会话" hidden={!recentExpanded}>
            {!recentExpanded ? null : recent.length === 0 ? (
              <p className="px-3 py-2 text-[12px] leading-5 text-tertiary">
                你的工作，从一次对话开始。
              </p>
            ) : (
              <ConversationTree
                items={recent}
                selected={conversationVisible ? selected : undefined}
                collapsed={collapsed}
              actions={{ select, delete: remove, rename, pin, toggle }}
                now={now}
              />
            )}
            </div>
          </div>

          <button
            className="pi-sidebar-settings mt-2 flex w-full shrink-0 items-center gap-2.5 rounded-lg px-3 py-2 text-left text-[14px] font-medium text-primary hover:bg-hover"
            onClick={openSettings}
            aria-label="设置"
            data-tooltip="模型与密钥设置"
          >
            <Icon name="gear" className="size-4 text-tertiary" />
            设置
            <span className="ml-auto text-[11px] font-normal text-tertiary">本机工作区</span>
          </button>
            </>
          )}
        </aside>

        <div className="pi-panel flex min-h-0 min-w-0 overflow-hidden bg-canvas">
        <section
          aria-label="Agent 工作区"
          className="flex min-h-0 min-w-0 flex-1 flex-col bg-canvas"
          onClickCapture={event => {
            const target = event.target
            if (!(target instanceof Element)) return
            const href = target.closest("a")?.getAttribute("href")
            if (href !== undefined && href !== null && /^https?:\/\//i.test(href)) { event.preventDefault(); browser.show(href) }
          }}
        >
          {connectorsOpen ? (
            <Suspense fallback={<div className="flex flex-1 items-center justify-center text-[13px] text-tertiary">正在加载连接器…</div>}>
              <ConnectorsPage />
            </Suspense>
          ) : subapps.workshopOpen ? (
            <Suspense fallback={<div className="flex flex-1 items-center justify-center text-[13px] text-tertiary">正在加载子应用工坊…</div>}>
              <SubappWorkshop
                installations={subapps.installations}
                jobs={subapps.jobs}
                clearingJobsId={subapps.clearingJobsId}
                jobNotice={subapps.jobNotice}
                diagnostics={subapps.diagnostics}
                canRotateSigning={subapps.canRotateSigning}
                rotatingSigning={subapps.rotatingSigning}
                signingNotice={subapps.signingNotice}
                onReturnToConversation={returnToConversation}
                onStartConversation={createSubappConversation}
                onRefresh={subapps.refresh}
                onLoadJobs={subapps.loadJobs}
                onLoadDiagnostics={subapps.loadDiagnostics}
                onOpenInstallation={openSubapp}
                onToggleInstallation={subapps.toggleApp}
                onRevokeCapability={subapps.revokeCapability}
                onCancelJob={subapps.cancelJob}
                onClearCompletedJobs={subapps.clearCompletedJobs}
                onRotateSigning={subapps.rotateSigning}
              />
            </Suspense>
          ) : (view.empty ? [
            // 键保持输入区身份：空会话发出第一条消息后不重建输入框，焦点和草稿状态不断。
            view.progress.tasks.length === 0 ? null : <SubappCreationProgress key="progress" tasks={view.progress.tasks} />,
            <div key="welcome-space" className="min-h-0 flex-1" />,
            // 子应用以原生视图盖在工作区上，会话 DOM 并未卸载；把可见性并入 key，返回时重新挂载以重播入场动效。
            <div key={`welcome:${selected ?? "none"}:${conversationVisible ? "visible" : "hidden"}`} className="px-4 pb-4 sm:px-6">
              <div className="mx-auto w-full max-w-[var(--pi-content-max)]">
                <WelcomeGreeting variant={emptyVariant} loading={snapshot === undefined} />
              </div>
            </div>,
            composer,
            <div key="welcome-tail" className="min-h-0 flex-1" />,
          ] : [
            <MessageList
              key="messages"
              snapshot={snapshot}
              running={running}
              tools={tools}
              queued={queued}
              generationFailure={generationNotice}
              compactionFailure={compactionError}
              installations={subapps.installations}
              installCandidateId={subapps.installCandidateId}
              onOpenFile={(path) => {
                void run("打开文件", async () => { await invoke("file.open", { path }) })
              }}
              changes={changes}
              touchedPaths={touchedPaths(snapshot)}
              onEdited={() => setChangesRevision(value => value + 1)}
              onRevert={async (path) => {
                if (selected === undefined) return false
                try {
                  await invoke("file.revert", { conversationId: selected, path, round: changes.round })
                  return true
                } catch {
                  return false
                }
              }}
              onCopyPath={(path) => {
                void run("复制路径", async () => { await invoke("clipboard.copy", { text: path }) })
              }}
            />,
            <ApprovalBar
              key="approvals"
              pending={approvals.pending}
              onRespond={(id, approved) => {
                void run("审批", async () => {
                  await approvals.respond(id, approved)
                })
              }}
            />,
            composer,
          ])}
        </section>
        {browser.open && !subapps.workshopOpen && (browser.installationId === undefined ? subapps.activeId === undefined : browser.installationId === subapps.activeId) ? <Suspense fallback={null}><BrowserPanel
          state={browser.state}
          suspended={settingsOpen || subapps.installCandidateId !== null}
          onNewTab={browser.newTab}
          onSelectTab={browser.selectTab}
          onCloseTab={browser.closeTab}
          onNavigate={browser.navigate}
          onAction={browser.action}
          onClose={browser.close}
          onBounds={browser.setBounds}
        /></Suspense> : null}
        </div>
      </div>
      </fieldset>
    </main>
  )
}
function SidebarCollapseButton(props: { readonly collapsed: boolean; readonly onClick: () => void }) {
  return (
    <button
      type="button"
      aria-label={props.collapsed ? "展开侧栏" : "收起侧栏"}
      aria-expanded={!props.collapsed}
      data-tooltip={props.collapsed ? "展开侧栏" : "收起侧栏"}
      className={props.collapsed
        ? "flex size-9 shrink-0 items-center justify-center rounded-xl text-secondary hover:bg-hover hover:text-primary"
        : "flex size-7 shrink-0 items-center justify-center rounded-lg text-tertiary hover:bg-hover hover:text-primary"}
      onClick={props.onClick}
    >
      <Icon name="panel-left" className="size-4" />
    </button>
  )
}
