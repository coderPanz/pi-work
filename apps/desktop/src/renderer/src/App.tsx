import { useCallback, useEffect, useRef, useState } from "react"

import { EntryKind, failedInput, hostUnavailable, submissionFailure } from "@pi/shared-types"
import type { ChatImage, SubappInstallation } from "@pi/shared-types"

import { ApprovalBar } from "./components/ApprovalBar.tsx"
import { BrowserPanel } from "./components/BrowserPanel.tsx"
import { AssistantAvatar } from "./components/AssistantAvatar.tsx"
import { Composer } from "./components/Composer.tsx"
import { ConfirmDialog } from "./components/ConfirmDialog.tsx"
import { ConversationTree } from "./components/ConversationTree.tsx"
import { Icon } from "./components/Icon.tsx"
import { MessageList } from "./components/MessageList.tsx"
import { HostFailureBanner } from "./components/HostFailureBanner.tsx"
import { KnowledgePanel } from "./components/KnowledgePanel.tsx"
import { ModelSettingsDialog } from "./components/ModelSettingsDialog.tsx"
import { SubappInstallDialog } from "./components/SubappInstallDialog.tsx"
import { SubappSidebarMenu } from "./components/SubappSidebarMenu.tsx"
import { SubappWorkshop } from "./components/SubappWorkshop.tsx"
import {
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
import { Button } from "./components/ui/Button.tsx"

export function App() {
  // 获取应用信息和状态，host.status 左侧会话列表的汇总信息
  const host = useHost()
  const unavailable = hostUnavailable(host.status)
  // 模型配置（密钥不回显）；保存后只影响新建会话
  const modelSettings = useModelSettings(host.loaded)
  const [settingsOpen, setSettingsOpen] = useState(false)
  const [knowledgeOpen, setKnowledgeOpen] = useState(false)
  const [knowledgeDirty, setKnowledgeDirty] = useState(false)
  const [knowledgeBusy, setKnowledgeBusy] = useState(false)
  const knowledgeFlush = useRef<(() => Promise<boolean>) | undefined>(undefined)
  const knowledgeLeaving = useRef(false)
  const [pendingLeave, setPendingLeave] = useState<(() => void) | undefined>()
  const requestKnowledgeLeave = (action: () => void): void => {
    if (!knowledgeOpen) { action(); return }
    if (knowledgeBusy || knowledgeLeaving.current) return
    knowledgeLeaving.current = true
    void (async () => {
      try {
        const saved = await (knowledgeFlush.current?.() ?? Promise.resolve(!knowledgeDirty))
        if (saved) action()
        else setPendingLeave(() => action)
      } catch {
        setPendingLeave(() => action)
      } finally { knowledgeLeaving.current = false }
    })()
  }
  useEffect(() => { window.pi?.setKnowledgeDirty(knowledgeOpen && (knowledgeDirty || knowledgeBusy)) }, [knowledgeOpen, knowledgeDirty, knowledgeBusy])
  useEffect(() => {
    if (!knowledgeOpen || (!knowledgeDirty && !knowledgeBusy)) return
    const warn = (event: BeforeUnloadEvent): void => { event.preventDefault(); event.returnValue = "" }
    window.addEventListener("beforeunload", warn)
    return () => window.removeEventListener("beforeunload", warn)
  }, [knowledgeOpen, knowledgeDirty, knowledgeBusy])
  // 侧栏收起后保留窄栏，展开按钮始终可发现；偏好在本机持久化。
  const [sidebarCollapsed, setSidebarCollapsed] = useState(() => localStorage.getItem("pi.sidebar.collapsed") === "true")
  const [recentExpanded, setRecentExpanded] = useState(() => localStorage.getItem("pi.sidebar.recentExpanded") !== "false")
  const [error, setError] = useState<string | undefined>(undefined)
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
  const returnToConversation = (): void => { setKnowledgeOpen(false); subapps.returnToConversation() }
  const openKnowledge = (): void => { browser.close(); subapps.returnToConversation(); setKnowledgeOpen(true) }
  const openWorkshop = (): void => requestKnowledgeLeave(() => { setKnowledgeOpen(false); browser.close(); subapps.openWorkshop() })
  const openSubapp = (installation: SubappInstallation): void => requestKnowledgeLeave(() => { setKnowledgeOpen(false); browser.close(); subapps.openApp(installation) })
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
  // 对话内容、流式生成的状态
  const conversation = useConversation(selected, !unavailable)
  // 当前会话还有哪些工具调用在等你批准」
  const approvals = useApprovals(selected, !unavailable)
  // 用于追踪：用户发出去的指令 的生命周期
  const submission = useSubmission(selected, !unavailable)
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
  const conversationVisible = !knowledgeOpen && !subapps.workshopOpen && subapps.activeId === undefined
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

  return (
    <main
      data-platform={host.info?.platform}
      className="pi-app flex h-dvh min-h-0 flex-col overflow-hidden font-sans text-[13px] text-primary"
    >
      {pendingLeave === undefined ? null : <ConfirmDialog title="放弃未保存的修改？" description="文档中的修改尚未保存，离开后将丢失。" confirmLabel="放弃修改" onCancel={() => setPendingLeave(undefined)} onConfirm={() => { const action = pendingLeave; setPendingLeave(undefined); setKnowledgeDirty(false); action() }} />}
      {settingsOpen ? (
        <ModelSettingsDialog
          view={modelSettings.view}
          disabled={unavailable}
          onClose={() => setSettingsOpen(false)}
          onSave={modelSettings.save}
          onClearKey={modelSettings.clearKey}
        />
      ) : null}

      {subapps.installCandidateId === null ? null : <SubappInstallDialog key={subapps.installCandidateId} candidateId={subapps.installCandidateId} onInstalled={subapps.refresh} onClose={() => subapps.closeInstallDialog(subapps.installCandidateId!)} />}

      <HostFailureBanner status={host.status} restarting={busyAction === "重启"} onRestart={() => {
        void run("重启", host.restart)
      }} />
      {error === undefined ? null : (
        <Banner tone="error" onDismiss={() => setError(undefined)}>
          {error}
        </Banner>
      )}
      {retryFailure === undefined && terminalFailure === undefined ? null : (
        <Banner
          tone="warn"
          action={
            retryFailure === undefined && retryInput !== undefined ? (
              <button
                className="shrink-0 rounded-lg border border-warning/25 px-2.5 py-1 font-medium hover:bg-warning/10 disabled:opacity-50"
                disabled={unavailable || busyAction !== undefined}
                onClick={retry}
                data-tooltip="用同样的输入重新提交"
              >
                {busyAction === "重试" ? "重试中…" : "重试"}
              </button>
            ) : retryInSeconds === undefined ? null : (
              <span className="shrink-0 tabular-nums text-warning/80">
                {retryInSeconds === 0 ? "即将重试…" : `${retryInSeconds} 秒后重试`}
              </span>
            )
          }
        >
          生成失败：{retryFailure?.message ?? terminalFailure}
        </Banner>
      )}
      {compactionError === undefined ? null : (
        <Banner tone="warn">压缩失败：{compactionError}</Banner>
      )}

      <fieldset disabled={unavailable} className="contents" aria-label="会话与工具操作">
      <div className={`pi-shell grid min-h-0 flex-1 ${sidebarCollapsed ? "grid-cols-[64px_minmax(0,1fr)]" : "grid-cols-[264px_minmax(0,1fr)]"}`}>
        <aside
          aria-label="会话侧栏"
          data-collapsed={sidebarCollapsed}
          className={sidebarCollapsed
            ? "pi-sidebar flex min-h-0 flex-col items-center border-r border-divider bg-sidebar pb-3"
            : "pi-sidebar flex min-h-0 flex-col border-r border-divider bg-sidebar px-3 pb-3"}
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
                onClick={() => requestKnowledgeLeave(create)}
              >
                <Icon name="new-conversation" className="size-4" />
              </button>
              <button
                className={`mt-1 flex size-9 items-center justify-center rounded-lg ${conversationVisible ? "bg-selection text-primary" : "text-secondary hover:bg-hover hover:text-primary"}`}
                aria-label="返回当前会话"
                aria-current={conversationVisible ? "page" : undefined}
                data-tooltip="返回当前会话"
                disabled={selected === undefined}
                onClick={() => { if (selected !== undefined) requestKnowledgeLeave(() => select(selected)) }}
              >
                <Icon name="message" className="size-4" />
              </button>
              <button
                className={`mt-1 flex size-9 items-center justify-center rounded-lg ${subapps.workshopOpen ? "bg-selection text-primary" : "text-secondary hover:bg-hover hover:text-primary"}`}
                aria-label="子应用"
                data-tooltip="子应用"
                onClick={openWorkshop}
              >
                <Icon name="subapp" className="size-4" />
              </button>
              <button
                className={`mt-1 flex size-9 items-center justify-center rounded-lg ${knowledgeOpen ? "bg-selection text-primary" : "text-secondary hover:bg-hover hover:text-primary"}`}
                aria-label="知识库"
                aria-current={knowledgeOpen ? "page" : undefined}
                data-tooltip="知识库"
                onClick={openKnowledge}
              >
                <Icon name="knowledge" className="size-4" />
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
          {/* 新建会话与子应用、知识库共用列表导航。 */}
          <Button
            variant="ghost"
            className="pi-sidebar-nav-item"
            disabled={createDisabled}
            aria-current={draftOpen && conversationVisible ? "page" : undefined}
            onClick={() => requestKnowledgeLeave(create)}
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
              {subapps.installations === undefined || subapps.installations.length === 0 ? null : (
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
            {subapps.expanded ? <div className="max-h-[min(24vh,168px)] overflow-y-auto"><SubappSidebarMenu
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
            /></div> : null}
          </div>

          <button
            className="pi-sidebar-nav-item"
            aria-current={knowledgeOpen ? "page" : undefined}
            onClick={openKnowledge}
            data-tooltip="打开知识库"
          >
            <Icon name="knowledge" className="size-4" />
            知识库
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
                actions={{ select: id => requestKnowledgeLeave(() => select(id)), delete: remove, rename, pin, toggle }}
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

        <div className="flex min-h-0 min-w-0">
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
          {knowledgeOpen ? <KnowledgePanel onReturnToConversation={() => requestKnowledgeLeave(returnToConversation)} onDirtyChange={setKnowledgeDirty} onBusyChange={setKnowledgeBusy} requestLeave={requestKnowledgeLeave} flushTarget={knowledgeFlush} /> : subapps.workshopOpen ? (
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
          ) : <>
          <MessageList
            snapshot={snapshot}
            running={running}
            tools={tools}
            queued={queued}
            installations={subapps.installations}
            installCandidateId={subapps.installCandidateId}
            emptyVariant={selected === subappDraftId ? "subapp" : "default"}
            onPrompt={text => {
              if (selected === undefined || unavailable) return
              drafts.update(selected, draft => ({ ...draft, text }))
              document.querySelector<HTMLTextAreaElement>('[aria-label="消息输入"]')?.focus()
            }}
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
          />
          <ApprovalBar
            pending={approvals.pending}
            onRespond={(id, approved) => {
              void run("审批", async () => {
                await approvals.respond(id, approved)
              })
            }}
          />
          <Composer
            key={selected}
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
            onSend={send}
            onAbort={abort}
            controls={<Button variant="ghost" size="icon" className="pi-composer-browser" aria-label="打开浏览器" aria-pressed={browser.open} data-tooltip="打开浏览器" onClick={() => browser.show()}><Icon name="globe" className="size-4" /></Button>}
          />
          </>}
        </section>
        {browser.open && !knowledgeOpen && !subapps.workshopOpen && (browser.installationId === undefined ? subapps.activeId === undefined : browser.installationId === subapps.activeId) ? <BrowserPanel
          state={browser.state}
          suspended={settingsOpen || subapps.installCandidateId !== null}
          onNewTab={browser.newTab}
          onSelectTab={browser.selectTab}
          onCloseTab={browser.closeTab}
          onNavigate={browser.navigate}
          onAction={browser.action}
          onClose={browser.close}
          onBounds={browser.setBounds}
        /> : null}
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

function Banner(props: {
  readonly tone: "warn" | "error"
  readonly children: React.ReactNode
  readonly onDismiss?: () => void
  /** 右侧动作/状态：重试按钮、自动重试倒计时。 */
  readonly action?: React.ReactNode
}) {
  return (
    <div
      role="alert"
      className={`mx-5 my-2 flex shrink-0 items-start gap-2.5 rounded-xl border px-4 py-3 text-[12px] leading-5 ${props.tone === "error" ? "border-danger/15 bg-danger-soft text-danger" : "border-warning/15 bg-warning-soft text-warning"}`}
    >
      <Icon name="alert" className="mt-0.5" />
      <span className="min-w-0 flex-1 break-words">{props.children}</span>
      {props.action === undefined ? null : props.action}
      {props.onDismiss === undefined ? null : (
        <button
          className="shrink-0 rounded px-1.5 py-0.5 font-medium hover:bg-danger/5"
          onClick={props.onDismiss}
        >
          知道了
        </button>
      )}
    </div>
  )
}
