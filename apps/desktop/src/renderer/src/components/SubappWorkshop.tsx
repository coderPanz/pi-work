import { useState } from "react"
import type { SubappCapabilityName, SubappDiagnosticEvent, SubappInstallation, SubappInstallationState, SubappJobSummary } from "@pi/shared-types"

import knowledgeBase from "../../../../../../subapps/knowledge-base/manifest.json"
import weeklyReport from "../../../../../../subapps/weekly-report/manifest.json"
import { Icon } from "./Icon.tsx"
import { SubappEventPanel } from "./SubappEventPanel.tsx"
import { SubappMethodPanel } from "./SubappMethodPanel.tsx"
import { YachSettings } from "./YachSettings.tsx"
import { Button } from "./ui/Button.tsx"

const STATUS_META: Record<SubappInstallationState, { readonly label: string; readonly className: string; readonly dotClassName: string }> = {
  candidate: { label: "待确认", className: "bg-subtle text-secondary", dotClassName: "bg-tertiary" },
  confirmed: { label: "已确认", className: "bg-subtle text-secondary", dotClassName: "bg-tertiary" },
  installed: { label: "已安装", className: "bg-subtle text-secondary", dotClassName: "bg-tertiary" },
  starting: { label: "启动中", className: "bg-warning-soft text-warning", dotClassName: "bg-warning" },
  ready: { label: "可用", className: "bg-success-soft text-success", dotClassName: "bg-success" },
  disabled: { label: "已停用", className: "bg-subtle text-secondary", dotClassName: "bg-tertiary" },
  failed: { label: "异常", className: "bg-danger-soft text-danger", dotClassName: "bg-danger" },
  upgrading: { label: "升级中", className: "bg-warning-soft text-warning", dotClassName: "bg-warning" },
  removing: { label: "移除中", className: "bg-warning-soft text-warning", dotClassName: "bg-warning" },
}

const JOB_STATE_META: Record<SubappJobSummary["state"], { readonly label: string; readonly dotClassName: string }> = {
  queued: { label: "排队中", dotClassName: "bg-tertiary" },
  running: { label: "运行中", dotClassName: "bg-warning" },
  succeeded: { label: "已完成", dotClassName: "bg-success" },
  failed: { label: "失败", dotClassName: "bg-danger" },
  cancelled: { label: "已取消", dotClassName: "bg-tertiary" },
}

const dateTime = new Intl.DateTimeFormat("zh-CN", { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit", hour12: false })

const formatTime = (value: number): string => dateTime.format(new Date(value))
const installationName = (installation: SubappInstallation): string => installation.displayName ?? installation.packageId
const canOpen = (installation: SubappInstallation): boolean => installation.state === "ready" || installation.state === "disabled" || installation.state === "failed"
const canToggle = (installation: SubappInstallation): boolean =>
  (installation.state === "ready" || installation.state === "disabled" || installation.state === "failed") && installation.recovery?.retryAllowed !== false
const toggleLabel = (installation: SubappInstallation): string =>
  installation.recovery !== undefined ? "重试升级" : installation.state === "disabled" || installation.state === "failed" ? "启用" : "停用"

function Stat(props: { readonly label: string; readonly value: number; readonly emphasis?: boolean }) {
  return (
    <div className="min-w-0 border-l border-divider pl-4 first:border-l-0 first:pl-0">
      <p className="text-[22px] font-semibold tracking-tight">{props.value}</p>
      <p className={`mt-0.5 text-[11px] ${props.emphasis ? "text-danger" : "text-tertiary"}`}>{props.label}</p>
    </div>
  )
}

function InstallationCard(props: {
  readonly installation: SubappInstallation
  readonly catalog: readonly SubappInstallation[]
  readonly clearing: boolean
  readonly advanced: boolean
  readonly onOpen: () => void
  readonly onToggle: () => void
  readonly onClearJobs: () => void
  readonly onRevokeCapability: (capability: SubappCapabilityName) => void
}) {
  const { installation } = props
  const name = installationName(installation)
  const status = STATUS_META[installation.state]
  const initial = Array.from(name.trim())[0] ?? "A"
  const capabilities = installation.grant.capabilities.filter(capability => capability !== "network.fetch" && capability !== "network.directFetch")

  return (
    <article className="overflow-hidden rounded-2xl border border-divider bg-surface transition-colors hover:border-control-border">
      <div className="p-5">
        <div className="flex items-start gap-4">
          <button
            className="flex size-12 shrink-0 items-center justify-center rounded-2xl border border-divider bg-subtle text-[18px] font-semibold text-primary transition-colors hover:border-control-border hover:bg-hover disabled:cursor-not-allowed disabled:opacity-50"
            disabled={!canOpen(installation)}
            aria-label={`打开 ${name}`}
            data-tooltip={`Package hash: ${installation.packageHash}`}
            onClick={props.onOpen}
          >
            {initial}
          </button>
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-2">
              <button
                className="min-w-0 text-left disabled:cursor-not-allowed disabled:opacity-50"
                disabled={!canOpen(installation)}
                onClick={props.onOpen}
              >
                <h3 className="max-w-full truncate text-[16px] font-semibold tracking-tight">{name}</h3>
              </button>
              <span className={`inline-flex items-center gap-1.5 rounded-full px-2 py-0.5 text-[10px] font-medium ${status.className}`}>
                <span className={`size-1.5 rounded-full ${status.dotClassName}`} />
                {status.label}
              </span>
            </div>
            <p className="mt-1.5 text-[11px] text-tertiary">v{installation.packageVersion} · 更新于 {formatTime(installation.updatedAt)}</p>
          </div>
        </div>

        {installation.recovery === undefined ? null : (
          <p className="mt-4 rounded-xl bg-danger-soft px-3 py-2.5 text-[11px] leading-5 text-danger">{installation.recovery.message}</p>
        )}

        {props.advanced ? <div className="mt-5">
          <div className="flex items-center justify-between gap-3">
            <span className="text-[11px] font-medium text-secondary">已授权权限</span>
            <span className="text-[10px] text-tertiary">{installation.grant.capabilities.length} 项</span>
          </div>
          {capabilities.length === 0 ? (
            <p className="mt-2 text-[11px] text-tertiary">仅使用基础网络能力</p>
          ) : (
            <div className="mt-2 flex flex-wrap gap-1.5">
              {capabilities.map(capability => (
                <button
                  key={capability}
                  className="inline-flex items-center gap-1 rounded-md border border-divider bg-subtle px-2 py-1 text-[10px] text-secondary transition-colors hover:border-control-border hover:text-primary"
                  aria-label={`撤销 ${capability} 权限`}
                  data-tooltip="撤销此权限"
                  onClick={() => props.onRevokeCapability(capability)}
                >
                  {capability}
                  <Icon name="close" className="size-2.5" />
                </button>
              ))}
            </div>
          )}
        </div> : null}
        {props.advanced && installation.state === "ready" ? <SubappMethodPanel key={installation.packageHash} installationId={installation.installationId} catalog={props.catalog} /> : null}
        {props.advanced && installation.state === "ready" ? <SubappEventPanel key={`events-${installation.packageHash}`} installationId={installation.installationId} catalog={props.catalog} /> : null}
      </div>

      <div className="flex flex-wrap items-center gap-2 border-t border-divider bg-subtle/55 px-5 py-3">
        <Button variant="primary" size="sm" disabled={!canOpen(installation)} onClick={props.onOpen}>
          <Icon name="app-window" className="size-3.5" />
          打开
        </Button>
        <Button variant="secondary" size="sm" disabled={!canToggle(installation)} onClick={props.onToggle}>{toggleLabel(installation)}</Button>
        {props.advanced ? <button
          className="ml-auto flex items-center gap-1.5 rounded-md px-2 py-1.5 text-[11px] text-tertiary transition-colors hover:bg-hover hover:text-primary disabled:opacity-50"
          disabled={props.clearing}
          onClick={props.onClearJobs}
        >
          <Icon name="trash" className="size-3" />
          {props.clearing ? "正在清理…" : "清理任务记录"}
        </button> : null}
      </div>
    </article>
  )
}

function JobsPanel(props: {
  readonly jobs: readonly SubappJobSummary[] | undefined
  readonly installations: readonly SubappInstallation[] | undefined
  readonly notice: string | undefined
  readonly onLoad: () => void
  readonly onCancel: (jobId: string) => void
}) {
  const names = new Map((props.installations ?? []).map(installation => [installation.installationId, installationName(installation)]))

  return (
    <section className="rounded-2xl border border-divider bg-surface p-5">
      <div className="flex items-start gap-3">
        <span className="flex size-9 shrink-0 items-center justify-center rounded-xl bg-subtle text-secondary"><Icon name="clock" className="size-4" /></span>
        <div className="min-w-0 flex-1">
          <h3 className="text-[14px] font-semibold">后台任务</h3>
          <p className="mt-0.5 text-[11px] text-tertiary">查看应用排队与执行状态</p>
        </div>
        <Button variant="ghost" size="sm" onClick={props.onLoad}>{props.jobs === undefined ? "加载" : "刷新"}</Button>
      </div>

      {props.jobs === undefined ? (
        <p className="mt-4 rounded-xl bg-subtle px-3 py-4 text-center text-[11px] text-tertiary">加载后显示任务状态</p>
      ) : props.jobs.length === 0 ? (
        <p className="mt-4 rounded-xl bg-subtle px-3 py-4 text-center text-[11px] text-tertiary">暂无后台任务</p>
      ) : (
        <ul className="mt-4 max-h-80 space-y-2 overflow-y-auto pr-1">
          {props.jobs.map(job => {
            const state = JOB_STATE_META[job.state]
            const total = job.progress?.total
            const percent = total === undefined || total <= 0 ? undefined : Math.min(100, Math.round(job.progress!.current / total * 100))
            return (
              <li key={job.jobId} className="rounded-xl border border-divider px-3 py-2.5">
                <div className="flex items-center gap-2">
                  <span className={`size-1.5 shrink-0 rounded-full ${state.dotClassName}`} />
                  <span className="min-w-0 flex-1 truncate text-[11px] font-medium">{names.get(job.installationId) ?? job.installationId}</span>
                  <span className="text-[10px] text-secondary">{state.label}</span>
                </div>
                <div className="mt-1 flex items-center gap-2 text-[10px] text-tertiary">
                  <span>尝试 {job.attempt}</span>
                  <span>·</span>
                  <span>{formatTime(job.updatedAt)}</span>
                  {job.state === "queued" || job.state === "running" ? (
                    <button className="ml-auto text-secondary hover:text-danger" onClick={() => props.onCancel(job.jobId)}>取消</button>
                  ) : null}
                </div>
                {job.progress === undefined ? null : (
                  <div className="mt-2">
                    <div className="h-1 overflow-hidden rounded-full bg-subtle">
                      <div className="h-full rounded-full bg-accent transition-[width]" style={{ width: `${percent ?? 100}%`, opacity: percent === undefined ? .35 : 1 }} />
                    </div>
                    <p className="mt-1 text-[10px] text-tertiary">进度 {job.progress.current}{total === undefined ? "" : ` / ${total}`}</p>
                  </div>
                )}
              </li>
            )
          })}
        </ul>
      )}
      {props.notice === undefined ? null : <p role="status" className="mt-3 text-[11px] leading-5 text-secondary">{props.notice}</p>}
    </section>
  )
}

function DiagnosticsPanel(props: {
  readonly diagnostics: readonly SubappDiagnosticEvent[] | undefined
  readonly installations: readonly SubappInstallation[] | undefined
  readonly onLoad: () => void
}) {
  const names = new Map((props.installations ?? []).map(installation => [installation.installationId, installationName(installation)]))
  const sourceLabels: Record<string, string> = { agent: "主对话 Agent", host: "主窗口", subapp: "其他 SubApp", ui: "本应用界面", service: "Service 后台" }

  return (
    <section className="rounded-2xl border border-divider bg-surface p-5">
      <div className="flex items-start gap-3">
        <span className="flex size-9 shrink-0 items-center justify-center rounded-xl bg-subtle text-secondary"><Icon name="shield" className="size-4" /></span>
        <div className="min-w-0 flex-1">
          <h3 className="text-[14px] font-semibold">运行与审计</h3>
          <p className="mt-0.5 text-[11px] text-tertiary">查看权限调用与资源使用</p>
        </div>
        <Button variant="ghost" size="sm" onClick={props.onLoad}>{props.diagnostics === undefined ? "加载" : "刷新"}</Button>
      </div>

      {props.diagnostics === undefined ? (
        <p className="mt-4 rounded-xl bg-subtle px-3 py-4 text-center text-[11px] text-tertiary">加载后显示脱敏审计记录</p>
      ) : props.diagnostics.length === 0 ? (
        <p className="mt-4 rounded-xl bg-subtle px-3 py-4 text-center text-[11px] text-tertiary">暂无审计事件</p>
      ) : (
        <ul className="mt-4 max-h-80 space-y-2 overflow-y-auto pr-1">
          {props.diagnostics.map((event, index) => (
            <li key={`${event.at}-${event.installationId}-${index}`} className="rounded-xl border border-divider px-3 py-2.5">
              <div className="flex items-center gap-2">
                <span className="min-w-0 flex-1 truncate text-[11px] font-medium">{names.get(event.installationId) ?? event.installationId}</span>
                <span className="shrink-0 text-[10px] text-tertiary">{formatTime(event.at)}</span>
              </div>
              <p className="mt-1 text-[10px] text-secondary">{event.operation ?? event.state ?? "事件"}{event.source === undefined ? "" : ` · 来源：${sourceLabels[event.source] ?? event.source}`}{event.outcome ? ` · ${event.outcome}` : ""}{event.code ? ` · ${event.code}` : ""}</p>
              {event.requestId === undefined ? null : <p className="mt-1 break-all font-mono text-[10px] text-tertiary">{event.method} · {event.requestId}</p>}
              {event.usage === undefined ? null : <p className="mt-1 text-[10px] text-tertiary">AI {event.usage.aiTokens} tokens · 网络 {event.usage.networkBytes} B · Blob {event.usage.blobBytes} B</p>}
            </li>
          ))}
        </ul>
      )}
    </section>
  )
}

export function SubappWorkshop(props: {
  readonly preparingWeeklyReport: boolean
  readonly onPrepareWeeklyReport: () => void
  readonly preparingKnowledgeBase: boolean
  readonly onPrepareKnowledgeBase: () => void
  readonly installations: readonly SubappInstallation[] | undefined
  readonly jobs: readonly SubappJobSummary[] | undefined
  readonly clearingJobsId: string | undefined
  readonly jobNotice: string | undefined
  readonly diagnostics: readonly SubappDiagnosticEvent[] | undefined
  readonly canRotateSigning: boolean
  readonly rotatingSigning: boolean
  readonly signingNotice: string | undefined
  readonly onReturnToConversation: () => void
  readonly onStartConversation: () => void
  readonly onRefresh: () => void
  readonly onLoadJobs: () => void
  readonly onLoadDiagnostics: () => void
  readonly onOpenInstallation: (installation: SubappInstallation) => void
  readonly onToggleInstallation: (installation: SubappInstallation) => void
  readonly onRevokeCapability: (installationId: string, capability: SubappCapabilityName) => void
  readonly onCancelJob: (jobId: string) => void
  readonly onClearCompletedJobs: (installationId: string) => void
  readonly onRotateSigning: () => void
}) {
  const [advancedOpen, setAdvancedOpen] = useState(false)
  const installations = props.installations ?? []
  const installationCount = props.installations?.length ?? 0
  const readyCount = installations.filter(installation => installation.state === "ready").length
  const attentionCount = installations.filter(installation => installation.state === "failed" || installation.recovery !== undefined).length
  const weeklyReports = installations.filter(installation => installation.packageId === weeklyReport.packageId)
  const knowledgeBases = installations.filter(installation => installation.packageId === knowledgeBase.packageId)
  const canInstallWeeklyReport = props.installations !== undefined && weeklyReports.length === 0
  const canUpdateWeeklyReport = weeklyReports.some(installation => (installation.state === "ready" || installation.state === "disabled")
    && installation.recovery === undefined)
    && weeklyReports.every(installation => installation.packageVersion.localeCompare(weeklyReport.packageVersion, "en", { numeric: true }) < 0)
  const canInstallKnowledgeBase = props.installations !== undefined && knowledgeBases.length === 0
  const canUpdateKnowledgeBase = knowledgeBases.some(installation => (installation.state === "ready" || installation.state === "disabled")
    && installation.recovery === undefined)
    && knowledgeBases.every(installation => installation.packageVersion.localeCompare(knowledgeBase.packageVersion, "en", { numeric: true }) < 0)

  return (
    <>
      <div className="pi-titlebar flex h-14 shrink-0 items-center gap-3 border-b border-divider px-6 text-[11px] text-tertiary">
        <Icon name="subapp" className="size-3.5 text-accent" />
        <span className="font-medium text-secondary">应用工坊</span>
        <span className="rounded-full bg-subtle px-2 py-0.5">已安装 {installationCount}</span>
        <button
          className="ml-auto flex items-center gap-1 rounded-md px-2 py-1 text-secondary hover:bg-hover hover:text-primary"
          aria-label="刷新子应用列表"
          data-tooltip="刷新子应用列表"
          onClick={props.onRefresh}
        >
          <Icon name="refresh" className="size-3" />
          刷新
        </button>
        <button
          className={`flex items-center gap-1 rounded-md px-2 py-1 hover:bg-hover hover:text-primary ${advancedOpen ? "bg-selection text-primary" : "text-secondary"}`}
          aria-pressed={advancedOpen}
          data-tooltip="权限、应用互联、任务与审计"
          onClick={() => setAdvancedOpen(value => !value)}
        >
          <Icon name="shield" className="size-3" />
          {advancedOpen ? "收起高级管理" : "高级管理"}
        </button>
        <button
          className="flex items-center gap-1 rounded-md px-2 py-1 text-secondary hover:bg-hover hover:text-primary"
          onClick={props.onReturnToConversation}
        >
          <Icon name="close" className="size-3" />
          返回对话
        </button>
      </div>

      <div className="pi-subapp-workspace min-h-0 flex-1 overflow-y-auto px-6 py-8 sm:px-10 sm:py-10" aria-label="子应用工作台">
        <div className="mx-auto w-full max-w-[1160px]">
          <section className="relative overflow-hidden rounded-[28px] border border-divider bg-surface px-6 py-7 sm:px-8">
            <div className="pointer-events-none absolute -right-20 -top-24 size-72 rounded-full bg-selection/70 blur-3xl" />
            <div className="pointer-events-none absolute right-36 top-10 size-24 rounded-full bg-subtle blur-2xl" />
            <div className="relative grid gap-7 lg:grid-cols-[minmax(0,1.35fr)_minmax(340px,0.75fr)] lg:items-end">
              <div className="max-w-xl">
                <span className="inline-flex items-center gap-1.5 rounded-full border border-divider bg-surface/80 px-2.5 py-1 text-[11px] font-medium text-secondary">
                  <Icon name="sparkles" className="size-3" />
                  应用工坊
                </span>
                <h1 className="mt-4 text-[30px] leading-tight font-semibold tracking-[-0.03em]">把想法做成应用</h1>
                <p className="mt-2.5 text-[13px] leading-6 text-secondary">在对话里描述需求，Agent 会完成设计、构建与验证。安装后，你可以在这里打开应用、管理权限并查看运行状态。</p>
              </div>
              <div className="relative flex flex-col gap-3">
                <Button className="w-full" variant="primary" onClick={props.onStartConversation}>
                  <Icon name="plus" className="size-3.5" />
                  创建应用
                </Button>
                {canInstallWeeklyReport || canUpdateWeeklyReport ? (
                  <Button className="w-full" loading={props.preparingWeeklyReport} onClick={props.onPrepareWeeklyReport}>
                    <Icon name="file" className="size-3.5" />
                    {props.preparingWeeklyReport ? "准备研发周报…" : canUpdateWeeklyReport ? "更新研发周报" : "安装研发周报"}
                  </Button>
                ) : null}
                {canInstallKnowledgeBase || canUpdateKnowledgeBase ? (
                  <Button className="w-full" loading={props.preparingKnowledgeBase} onClick={props.onPrepareKnowledgeBase}>
                    <Icon name="knowledge" className="size-3.5" />
                    {props.preparingKnowledgeBase ? "准备知识库…" : canUpdateKnowledgeBase ? "更新知识库" : "安装知识库"}
                  </Button>
                ) : null}
                <div className="grid grid-cols-3 rounded-2xl border border-divider bg-surface/80 px-5 py-4">
                  <Stat label="已安装" value={installationCount} />
                  <Stat label="当前可用" value={readyCount} />
                  <Stat label="需要处理" value={attentionCount} emphasis={attentionCount > 0} />
                </div>
              </div>
            </div>
          </section>

          <div className={`mt-8 grid items-start gap-6 ${advancedOpen ? "xl:grid-cols-[minmax(0,1.55fr)_minmax(320px,0.8fr)]" : ""}`}>
            <section aria-labelledby="installed-apps-title">
              <div className="flex items-end justify-between gap-4">
                <div>
                  <h2 id="installed-apps-title" className="text-[17px] font-semibold tracking-tight">我的应用</h2>
                  <p className="mt-1 text-[11px] text-tertiary">打开应用，或管理它的状态与授权权限。</p>
                </div>
                <span className="text-[11px] text-tertiary">{installationCount} 个应用</span>
              </div>

              <div className="mt-4 space-y-4">
                {props.installations === undefined ? (
                  <div className="rounded-2xl border border-divider bg-surface p-5">
                    <div className="flex items-center gap-4">
                      <span className="size-12 animate-pulse rounded-2xl bg-subtle" />
                      <div className="flex-1 space-y-2"><span className="block h-3 w-40 animate-pulse rounded bg-subtle" /><span className="block h-2.5 w-56 animate-pulse rounded bg-subtle" /></div>
                    </div>
                  </div>
                ) : props.installations.length === 0 ? (
                  <div className="rounded-2xl border border-dashed border-control-border bg-surface px-6 py-12 text-center">
                    <span className="mx-auto flex size-12 items-center justify-center rounded-2xl bg-subtle text-secondary"><Icon name="app-window" className="size-5" /></span>
                    <h3 className="mt-4 text-[15px] font-semibold">还没有应用</h3>
                    <p className="mx-auto mt-1.5 max-w-sm text-[12px] leading-5 text-tertiary">回到对话，告诉 Agent 你想解决什么问题，它会为你构建并准备安装。</p>
                    <Button className="mt-5" variant="primary" onClick={props.onStartConversation}>
                      <Icon name="plus" className="size-3.5" />
                      创建应用
                    </Button>
                  </div>
                ) : props.installations.map(installation => (
                  <InstallationCard
                    key={installation.installationId}
                    installation={installation}
                    catalog={installations}
                    clearing={props.clearingJobsId === installation.installationId}
                    advanced={advancedOpen}
                    onOpen={() => props.onOpenInstallation(installation)}
                    onToggle={() => props.onToggleInstallation(installation)}
                    onClearJobs={() => props.onClearCompletedJobs(installation.installationId)}
                    onRevokeCapability={capability => props.onRevokeCapability(installation.installationId, capability)}
                  />
                ))}
              </div>
            </section>

            {advancedOpen ? <aside className="space-y-4">
              <div>
                <h2 className="text-[17px] font-semibold tracking-tight">运行管理</h2>
                <p className="mt-1 text-[11px] text-tertiary">任务、审计、连接与本机签名。</p>
              </div>
              <JobsPanel
                jobs={props.jobs}
                installations={props.installations}
                notice={props.jobNotice}
                onLoad={props.onLoadJobs}
                onCancel={props.onCancelJob}
              />
              <DiagnosticsPanel diagnostics={props.diagnostics} installations={props.installations} onLoad={props.onLoadDiagnostics} />
              {!props.canRotateSigning ? null : (
                <section className="rounded-2xl border border-divider bg-surface p-5">
                  <div className="flex items-start gap-3">
                    <span className="flex size-9 shrink-0 items-center justify-center rounded-xl bg-subtle text-secondary"><Icon name="shield" className="size-4" /></span>
                    <div className="min-w-0 flex-1">
                      <h3 className="text-[14px] font-semibold">本机签名</h3>
                      <p className="mt-0.5 text-[11px] text-tertiary">更换未来构建使用的签名密钥</p>
                    </div>
                    <Button variant="secondary" size="sm" loading={props.rotatingSigning} onClick={props.onRotateSigning}>轮换密钥</Button>
                  </div>
                  {props.signingNotice === undefined ? null : <p role="status" className="mt-3 text-[11px] leading-5 text-secondary">{props.signingNotice}</p>}
                </section>
              )}
              <section className="rounded-2xl border border-divider bg-surface p-5">
                <YachSettings disabled={false} />
              </section>
            </aside> : null}
          </div>
        </div>
      </div>
    </>
  )
}
