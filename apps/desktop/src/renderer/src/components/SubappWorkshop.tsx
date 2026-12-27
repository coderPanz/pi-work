import { useId, useMemo, useState } from "react"
import type { SubappCapabilityName, SubappDiagnosticEvent, SubappInstallation, SubappInstallationState, SubappJobSummary } from "@pi/shared-types"

import { Icon } from "./Icon.tsx"
import { SubappEventPanel } from "./SubappEventPanel.tsx"
import { SubappMethodPanel } from "./SubappMethodPanel.tsx"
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

type AppIconKind = "rnd" | "report" | "knowledge" | "todo" | "intelligence" | "app"

const ICON_TONES: Record<AppIconKind, { readonly outer: string; readonly from: string; readonly to: string; readonly detail: string }> = {
  rnd: { outer: "#0b3a82", from: "#3b82f6", to: "#06b6d4", detail: "#0c4a6e" },
  report: { outer: "#9a3412", from: "#fb923c", to: "#f59e0b", detail: "#7c2d12" },
  knowledge: { outer: "#1e3a8a", from: "#60a5fa", to: "#4f46e5", detail: "#1e3a8a" },
  todo: { outer: "#4c1d95", from: "#a78bfa", to: "#7c3aed", detail: "#3b0764" },
  intelligence: { outer: "#134e4a", from: "#14b8a6", to: "#0e7490", detail: "#134e4a" },
  app: { outer: "#18181b", from: "#71717a", to: "#3f3f46", detail: "#18181b" },
}

const iconKindOf = (installation: SubappInstallation): AppIconKind => {
  const key = `${installation.packageId} ${installationName(installation)}`.toLowerCase()
  if (key.includes("intelligence") || key.includes("dashboard") || key.includes("大盘")) return "intelligence"
  if (key.includes("weekly") || key.includes("周报")) return "report"
  if (key.includes("knowledge") || key.includes("知识")) return "knowledge"
  if (key.includes("rnd") || key.includes("研发") || key.includes("workbench")) return "rnd"
  if (key.includes("todo") || key.includes("任务") || key.includes("kanban") || key.includes("task-board")) return "todo"
  return "app"
}

function AppSegments({ kind }: { readonly kind: AppIconKind }) {
  if (kind === "rnd") return <g>
    <rect x="8.5" y="9" width="18" height="38" rx="6" fill="#ffffff" fillOpacity="0.13" />
    <rect x="30" y="9" width="17.5" height="38" rx="6" fill="#ffffff" fillOpacity="0.065" />
    <path d="M12 12.2h11M33.5 12.2h10" stroke="#ffffff" strokeOpacity="0.35" strokeWidth="1.1" strokeLinecap="round" />
  </g>
  if (kind === "report") return <g>
    <rect x="8.5" y="9" width="39" height="17" rx="6" fill="#ffffff" fillOpacity="0.13" />
    <rect x="8.5" y="29" width="39" height="18" rx="6" fill="#ffffff" fillOpacity="0.055" />
    <path d="M12 12.2h27" stroke="#ffffff" strokeOpacity="0.35" strokeWidth="1.1" strokeLinecap="round" />
  </g>
  if (kind === "knowledge") return <g>
    <circle cx="28" cy="28" r="19" fill="#ffffff" fillOpacity="0.12" />
    <circle cx="28" cy="28" r="18.4" fill="none" stroke="#ffffff" strokeOpacity="0.28" strokeWidth="1.1" />
    <path d="M12 14.5c7-2 11.5-1.7 16 1.5" stroke="#ffffff" strokeOpacity="0.32" strokeWidth="1.2" strokeLinecap="round" fill="none" />
  </g>
  if (kind === "todo") return <g>
    <rect x="8.5" y="8.5" width="39" height="39" rx="11" fill="#ffffff" fillOpacity="0.11" />
    <rect x="14.5" y="14.5" width="27" height="27" rx="8" fill="#ffffff" fillOpacity="0.07" stroke="#ffffff" strokeOpacity="0.2" strokeWidth="1" />
    <path d="M12 13.2h25" stroke="#ffffff" strokeOpacity="0.32" strokeWidth="1.1" strokeLinecap="round" />
  </g>
  if (kind === "intelligence") return <g>
    <rect x="8.5" y="9" width="39" height="10.5" rx="5" fill="#ffffff" fillOpacity="0.13" />
    <rect x="8.5" y="22.5" width="39" height="10.5" rx="5" fill="#ffffff" fillOpacity="0.08" />
    <rect x="8.5" y="36" width="39" height="10.5" rx="5" fill="#ffffff" fillOpacity="0.045" />
  </g>
  return <g>
    <rect x="9" y="9" width="17.5" height="17.5" rx="5.5" fill="#ffffff" fillOpacity="0.14" />
    <rect x="29.5" y="9" width="17.5" height="17.5" rx="5.5" fill="#ffffff" fillOpacity="0.08" />
    <rect x="9" y="29.5" width="17.5" height="17.5" rx="5.5" fill="#ffffff" fillOpacity="0.08" />
    <rect x="29.5" y="29.5" width="17.5" height="17.5" rx="5.5" fill="#ffffff" fillOpacity="0.04" />
  </g>
}

function AppGlyph({ kind, tone }: { readonly kind: AppIconKind; readonly tone: (typeof ICON_TONES)[AppIconKind] }) {
  if (kind === "rnd") return <>
    <rect x="12" y="16" width="32" height="24" rx="7.5" fill="#ffffff" />
    <path d="M18.5 23.5l4.2 4.5-4.2 4.5M26.5 32.5h6.5" stroke={tone.detail} strokeWidth="3" strokeLinecap="round" strokeLinejoin="round" fill="none" />
  </>
  if (kind === "report") return <>
    <path d="M18.5 11.5h13.5l6.5 6.5v25a3 3 0 0 1-3 3h-17a3 3 0 0 1-3-3V14.5a3 3 0 0 1 3-3z" fill="#ffffff" />
    <path d="M32 11.5v6.5h6.5" fill="#ffffff" fillOpacity="0.48" />
    <rect x="21.5" y="25" width="13" height="3.1" rx="1.55" fill={tone.detail} fillOpacity="0.82" />
    <rect x="21.5" y="31.2" width="8.5" height="3.1" rx="1.55" fill={tone.detail} fillOpacity="0.48" />
  </>
  if (kind === "knowledge") return <>
    <path d="M11 19.2c5.8-1.6 10.8-1 14.5 2.2 3.7-3.2 8.7-3.8 14.5-2.2v20.2c-5.8-1.6-10.8-1-14.5 2.2-3.7-3.2-8.7-3.8-14.5-2.2V19.2z" fill="#ffffff" />
    <path d="M25.5 21.4v20.2" stroke={tone.detail} strokeWidth="2.6" strokeOpacity="0.55" strokeLinecap="round" />
  </>
  if (kind === "todo") return <>
    <circle cx="28" cy="28" r="15.5" fill="#ffffff" />
    <path d="M21.2 28.7l4.8 4.9 8.9-10.2" stroke={tone.to} strokeWidth="4.2" strokeLinecap="round" strokeLinejoin="round" fill="none" />
  </>
  if (kind === "intelligence") return <>
    <rect x="13" y="28" width="7.5" height="15" rx="3.75" fill="#ffffff" fillOpacity="0.92" />
    <rect x="24.25" y="20" width="7.5" height="23" rx="3.75" fill="#ffffff" />
    <rect x="35.5" y="13" width="7.5" height="30" rx="3.75" fill="#ffffff" />
  </>
  return <>
    <rect x="14" y="14" width="11.5" height="11.5" rx="3.2" fill="#ffffff" />
    <rect x="30.5" y="14" width="11.5" height="11.5" rx="3.2" fill="#ffffff" fillOpacity="0.68" />
    <rect x="14" y="30.5" width="11.5" height="11.5" rx="3.2" fill="#ffffff" fillOpacity="0.68" />
    <rect x="30.5" y="30.5" width="11.5" height="11.5" rx="3.2" fill="#ffffff" fillOpacity="0.4" />
  </>
}

function AppIcon({ kind }: { readonly kind: AppIconKind }) {
  const uid = useId().replaceAll(":", "")
  const tone = ICON_TONES[kind]
  const rim = `rim-${uid}`
  const plate = `plate-${uid}`
  const glow = `glow-${uid}`
  const glass = `glass-${uid}`
  const shadow = `shadow-${uid}`
  const glyphShadow = `glyph-${uid}`
  return <svg width="52" height="52" viewBox="0 0 56 56" className="size-[52px] overflow-visible" aria-hidden="true">
    <defs>
      <linearGradient id={rim} x1="4" y1="2" x2="52" y2="54" gradientUnits="userSpaceOnUse">
        <stop stopColor={tone.outer} />
        <stop offset="0.52" stopColor={tone.from} />
        <stop offset="1" stopColor={tone.to} />
      </linearGradient>
      <linearGradient id={plate} x1="8" y1="6" x2="48" y2="50" gradientUnits="userSpaceOnUse">
        <stop stopColor={tone.from} />
        <stop offset="0.48" stopColor={tone.to} />
        <stop offset="1" stopColor={tone.outer} />
      </linearGradient>
      <radialGradient id={glow} cx="0" cy="0" r="1" gradientUnits="userSpaceOnUse" gradientTransform="translate(13 8) rotate(45) scale(42)">
        <stop stopColor="#ffffff" stopOpacity="0.5" />
        <stop offset="0.55" stopColor="#ffffff" stopOpacity="0.08" />
        <stop offset="1" stopColor="#ffffff" stopOpacity="0" />
      </radialGradient>
      <linearGradient id={glass} x1="26" y1="4" x2="30" y2="52" gradientUnits="userSpaceOnUse">
        <stop stopColor="#ffffff" stopOpacity="0.3" />
        <stop offset="0.45" stopColor="#ffffff" stopOpacity="0.05" />
        <stop offset="1" stopColor="#000000" stopOpacity="0.12" />
      </linearGradient>
      <filter id={shadow} x="-24%" y="-24%" width="148%" height="160%">
        <feDropShadow dx="0" dy="2.4" stdDeviation="1.8" floodColor="#000000" floodOpacity="0.28" />
      </filter>
      <filter id={glyphShadow} x="-30%" y="-30%" width="160%" height="180%">
        <feDropShadow dx="0" dy="1.8" stdDeviation="1.2" floodColor="#000000" floodOpacity="0.22" />
      </filter>
    </defs>
    <g filter={`url(#${shadow})`}>
      <rect x="1.5" y="1.5" width="53" height="53" rx="17" fill={tone.outer} />
      <rect x="2.5" y="2.5" width="51" height="51" rx="16" fill={`url(#${rim})`} />
      <rect x="4.5" y="4.5" width="47" height="47" rx="14" fill={`url(#${plate})`} />
      <rect x="4.5" y="4.5" width="47" height="47" rx="14" fill={`url(#${glow})`} />
      <rect x="4.5" y="4.5" width="47" height="47" rx="14" fill={`url(#${glass})`} />
    </g>
    <AppSegments kind={kind} />
    <rect x="5.4" y="5.4" width="45.2" height="45.2" rx="13.2" fill="none" stroke="#ffffff" strokeOpacity="0.34" strokeWidth="1.1" />
    <path d="M10.5 8.8c8.2-3.8 19.5-4.9 30.5-3.2" stroke="#ffffff" strokeOpacity="0.36" strokeWidth="1.4" strokeLinecap="round" fill="none" />
    <rect x="22" y="4.9" width="12" height="1.2" rx="0.6" fill="#ffffff" fillOpacity="0.75" />
    <g filter={`url(#${glyphShadow})`}>
      <AppGlyph kind={kind} tone={tone} />
    </g>
  </svg>
}

type AppFilter = "all" | "ready" | "disabled" | "attention"

const dateTime = new Intl.DateTimeFormat("zh-CN", { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit", hour12: false })
const formatTime = (value: number): string => dateTime.format(new Date(value))
const installationName = (installation: SubappInstallation): string => installation.displayName ?? installation.packageId
const canOpen = (installation: SubappInstallation): boolean => installation.state === "ready" || installation.state === "disabled" || installation.state === "failed"
const canToggle = (installation: SubappInstallation): boolean =>
  (installation.state === "ready" || installation.state === "disabled" || installation.state === "failed") && installation.recovery?.retryAllowed !== false
const toggleLabel = (installation: SubappInstallation): string =>
  installation.recovery !== undefined ? "重试升级" : installation.state === "disabled" || installation.state === "failed" ? "启用" : "停用"
const needsAttention = (installation: SubappInstallation): boolean =>
  installation.state === "failed" || installation.recovery !== undefined || installation.state === "starting" || installation.state === "upgrading"

function HeroStat(props: { readonly label: string; readonly value: number; readonly accent?: boolean }) {
  return (
    <div className={`rounded-2xl border px-3.5 py-3 backdrop-blur ${props.accent ? "border-danger/20 bg-danger-soft/60" : "border-black/[0.06] bg-white/65"}`}>
      <p className={`text-[22px] leading-7 font-semibold tracking-[-0.03em] ${props.accent ? "text-danger" : "text-primary"}`}>{props.value}</p>
      <p className={`mt-0.5 truncate text-[10px] ${props.accent ? "text-danger/75" : "text-tertiary"}`}>{props.label}</p>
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
  const iconKind = iconKindOf(installation)
  const capabilities = installation.grant.capabilities.filter(capability => capability !== "network.fetch" && capability !== "network.directFetch")

  return (
    <article className="group relative flex min-w-0 flex-col overflow-hidden rounded-[20px] border border-black/[0.075] bg-surface shadow-[0_1px_2px_rgba(24,24,27,0.025)] transition-[border-color,box-shadow,transform] duration-200 hover:-translate-y-0.5 hover:border-black/15 hover:shadow-[0_16px_38px_rgba(24,24,27,0.085)]">
      <div className="flex items-start gap-3.5 p-5 pb-4">
        <button
          className="flex size-[52px] shrink-0 items-center justify-center rounded-[16px] transition-transform duration-200 group-hover:scale-[1.04] disabled:cursor-not-allowed disabled:opacity-50 disabled:group-hover:scale-100"
          disabled={!canOpen(installation)}
          aria-label={`打开 ${name}`}
          data-tooltip={`Package hash: ${installation.packageHash}`}
          onClick={props.onOpen}
        >
          <AppIcon kind={iconKind} />
        </button>
        <div className="min-w-0 flex-1">
          <div className="flex items-start justify-between gap-2">
            <button className="min-w-0 text-left disabled:cursor-not-allowed disabled:opacity-50" disabled={!canOpen(installation)} onClick={props.onOpen}>
              <h3 className="truncate text-[15px] leading-5 font-semibold tracking-[-0.015em] text-primary">{name}</h3>
            </button>
            <span className={`inline-flex shrink-0 items-center gap-1.5 rounded-full px-2 py-0.5 text-[10px] font-medium ${status.className}`}>
              <span className={`size-1.5 rounded-full ${status.dotClassName}`} />
              {status.label}
            </span>
          </div>
          <p className="mt-1 truncate font-mono text-[10px] text-tertiary/80">{installation.packageId}</p>
          <div className="mt-2 flex flex-wrap items-center gap-x-2 gap-y-1 text-[10px] text-tertiary">
            <span className="rounded-md bg-subtle px-1.5 py-0.5 font-medium text-secondary">v{installation.packageVersion}</span>
            <span>更新于 {formatTime(installation.updatedAt)}</span>
          </div>
        </div>
      </div>

      {installation.recovery === undefined ? null : (
        <div className="mx-5 mb-4 rounded-xl border border-danger/15 bg-danger-soft px-3 py-2.5 text-[11px] leading-5 text-danger">{installation.recovery.message}</div>
      )}

      {props.advanced ? <div className="mx-5 mb-4 rounded-xl border border-divider bg-subtle/25 p-3.5">
        <div className="flex items-center justify-between gap-3">
          <span className="text-[11px] font-semibold text-secondary">已授权权限</span>
          <span className="text-[10px] text-tertiary">{capabilities.length} 项</span>
        </div>
        {capabilities.length === 0 ? (
          <p className="mt-2 text-[11px] text-tertiary">仅使用基础网络能力</p>
        ) : (
          <div className="mt-2.5 flex flex-wrap gap-1.5">
            {capabilities.map(capability => (
              <button
                key={capability}
                className="inline-flex items-center gap-1 rounded-md border border-divider bg-surface px-2 py-1 text-[10px] text-secondary transition-colors hover:border-control-border hover:text-primary"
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
      {props.advanced && installation.state === "ready" ? <div className="mx-5 mb-4 space-y-3"><SubappMethodPanel key={installation.packageHash} installationId={installation.installationId} catalog={props.catalog} /><SubappEventPanel key={`events-${installation.packageHash}`} installationId={installation.installationId} catalog={props.catalog} /></div> : null}

      <div className="mt-auto flex flex-wrap items-center gap-2 border-t border-black/[0.055] bg-[#fafafa] px-4 py-3">
        <Button variant="primary" size="sm" className="min-w-[78px]" disabled={!canOpen(installation)} onClick={props.onOpen}>
          <Icon name="app-window" className="size-3.5" />
          打开
        </Button>
        <Button variant="ghost" size="sm" className="text-secondary" disabled={!canToggle(installation)} onClick={props.onToggle}>{toggleLabel(installation)}</Button>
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
    <section className="rounded-2xl border border-divider bg-surface p-[18px]">
      <div className="flex items-start gap-3">
        <span className="flex size-9 shrink-0 items-center justify-center rounded-xl bg-subtle text-secondary"><Icon name="clock" className="size-4" /></span>
        <div className="min-w-0 flex-1">
          <h3 className="text-[13px] font-semibold text-primary">后台任务</h3>
          <p className="mt-0.5 text-[11px] text-tertiary">查看应用排队与执行状态</p>
        </div>
        <Button variant="ghost" size="sm" onClick={props.onLoad}>{props.jobs === undefined ? "加载" : "刷新"}</Button>
      </div>

      {props.jobs === undefined ? (
        <p className="mt-4 rounded-xl bg-subtle/60 px-3 py-4 text-center text-[11px] text-tertiary">加载后显示任务状态</p>
      ) : props.jobs.length === 0 ? (
        <p className="mt-4 rounded-xl bg-subtle/60 px-3 py-4 text-center text-[11px] text-tertiary">暂无后台任务</p>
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
    <section className="rounded-2xl border border-divider bg-surface p-[18px]">
      <div className="flex items-start gap-3">
        <span className="flex size-9 shrink-0 items-center justify-center rounded-xl bg-subtle text-secondary"><Icon name="shield" className="size-4" /></span>
        <div className="min-w-0 flex-1">
          <h3 className="text-[13px] font-semibold text-primary">运行与审计</h3>
          <p className="mt-0.5 text-[11px] text-tertiary">查看权限调用与资源使用</p>
        </div>
        <Button variant="ghost" size="sm" onClick={props.onLoad}>{props.diagnostics === undefined ? "加载" : "刷新"}</Button>
      </div>

      {props.diagnostics === undefined ? (
        <p className="mt-4 rounded-xl bg-subtle/60 px-3 py-4 text-center text-[11px] text-tertiary">加载后显示脱敏审计记录</p>
      ) : props.diagnostics.length === 0 ? (
        <p className="mt-4 rounded-xl bg-subtle/60 px-3 py-4 text-center text-[11px] text-tertiary">暂无审计事件</p>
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

const FILTER_LABELS: Record<AppFilter, string> = {
  all: "全部",
  ready: "可用",
  disabled: "已停用",
  attention: "需处理",
}

export function SubappWorkshop(props: {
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
  const [query, setQuery] = useState("")
  const [filter, setFilter] = useState<AppFilter>("all")
  const installations = props.installations ?? []
  const installationCount = props.installations?.length ?? 0
  const readyCount = installations.filter(installation => installation.state === "ready").length
  const attentionCount = installations.filter(needsAttention).length

  const filtered = useMemo(() => {
    const keyword = query.trim().toLocaleLowerCase()
    return installations.filter(installation => {
      if (filter === "ready" && installation.state !== "ready") return false
      if (filter === "disabled" && installation.state !== "disabled") return false
      if (filter === "attention" && !needsAttention(installation)) return false
      if (keyword === "") return true
      return `${installationName(installation)} ${installation.packageId} ${installation.packageVersion}`.toLocaleLowerCase().includes(keyword)
    })
  }, [installations, query, filter])

  return (
    <>
      <div className="pi-titlebar flex h-14 shrink-0 items-center gap-3 border-b border-divider px-6 text-[11px] text-tertiary">
        <span className="flex size-6 items-center justify-center rounded-lg bg-subtle text-secondary"><Icon name="subapp" className="size-3.5" /></span>
        <span className="text-[13px] font-semibold text-primary">子应用</span>
        <button
          className="ml-auto flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-secondary transition-colors hover:bg-hover hover:text-primary"
          aria-label="刷新子应用列表"
          data-tooltip="刷新子应用列表"
          onClick={props.onRefresh}
        >
          <Icon name="refresh" className="size-3" />
          刷新
        </button>
        <button
          className={`flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 transition-colors hover:bg-hover hover:text-primary ${advancedOpen ? "bg-selection text-primary" : "text-secondary"}`}
          aria-pressed={advancedOpen}
          data-tooltip="权限、应用互联、任务与审计"
          onClick={() => setAdvancedOpen(value => !value)}
        >
          <Icon name="shield" className="size-3" />
          {advancedOpen ? "收起高级管理" : "高级管理"}
        </button>
        <button
          className="flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-secondary transition-colors hover:bg-hover hover:text-primary"
          onClick={props.onReturnToConversation}
        >
          <Icon name="close" className="size-3" />
          返回对话
        </button>
      </div>

      <div className="pi-subapp-workspace min-h-0 flex-1 overflow-y-auto bg-[#fbfbfc] px-6 py-8 sm:px-10 sm:py-9" aria-label="子应用工作台">
        <div className="mx-auto w-full max-w-[1240px]">
          <section
            className="relative overflow-hidden rounded-[28px] border border-black/[0.07] px-6 py-8 shadow-[0_1px_2px_rgba(24,24,27,0.025)] sm:px-9 sm:py-10"
            style={{ background: "radial-gradient(ellipse 65% 120% at 88% -20%, rgba(24,24,27,0.12) 0%, rgba(24,24,27,0.045) 38%, transparent 68%), linear-gradient(135deg, #ffffff 0%, #f7f7f8 58%, #ededef 100%)" }}
          >
            <div
              aria-hidden="true"
              className="pointer-events-none absolute inset-0 opacity-[0.35]"
              style={{ backgroundImage: "linear-gradient(rgba(24,24,27,.05) 1px, transparent 1px), linear-gradient(90deg, rgba(24,24,27,.05) 1px, transparent 1px)", backgroundSize: "38px 38px", maskImage: "linear-gradient(90deg, transparent 0%, black 55%, black 100%)" }}
            />
            <div aria-hidden="true" className="pointer-events-none absolute -top-36 right-[-6%] size-[380px] rounded-full bg-black/[0.045] blur-3xl" />
            <div className="relative grid gap-8 lg:grid-cols-[minmax(0,1fr)_350px] lg:items-end">
              <div className="min-w-0">
                <h1 className="text-[40px] leading-[1.1] font-semibold tracking-[-0.03em] text-primary sm:text-[48px]">心想事成</h1>
                <p className="mt-3 max-w-[580px] text-[13px] leading-6 text-secondary">在对话里描述需求，Agent 会完成设计、构建与验证。安装后，你可以在这里打开应用、管理权限并查看运行状态。</p>
              </div>
              <div className="flex min-w-0 flex-col gap-3">
                <button
                  type="button"
                  className="flex h-11 w-full items-center justify-center gap-2 rounded-2xl bg-[#111113] px-4 text-[13px] font-semibold text-white shadow-[0_10px_24px_rgba(17,17,19,0.18)] transition-[background-color,transform] hover:-translate-y-px hover:bg-[#242428]"
                  onClick={props.onStartConversation}
                >
                  <Icon name="plus" className="size-4" />
                  创建应用
                </button>
                <div className="grid grid-cols-3 gap-2">
                  <HeroStat label="已安装" value={installationCount} />
                  <HeroStat label="当前可用" value={readyCount} />
                  <HeroStat label="需要处理" value={attentionCount} accent={attentionCount > 0} />
                </div>
              </div>
            </div>
          </section>

          <div className={`mt-8 grid items-start gap-6 ${advancedOpen ? "xl:grid-cols-[minmax(0,1fr)_340px]" : ""}`}>
            <section aria-labelledby="installed-apps-title" className="min-w-0">
              <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
                <div className="min-w-0">
                  <div className="flex items-center gap-2">
                    <h2 id="installed-apps-title" className="text-[17px] font-semibold tracking-[-0.02em] text-primary">我的应用</h2>
                    <span className="rounded-full bg-subtle px-2 py-0.5 text-[10px] text-tertiary">{filtered.length}{filtered.length === installationCount ? "" : ` / ${installationCount}`}</span>
                  </div>
                  <p className="mt-1 text-[11px] leading-5 text-tertiary">打开应用，或管理它的状态与授权权限。</p>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <label className="flex h-9 w-full items-center gap-2 rounded-xl border border-divider bg-surface px-3 text-tertiary focus-within:border-control-border sm:w-[200px]">
                    <Icon name="search" className="size-3.5 shrink-0" />
                    <input
                      className="min-w-0 flex-1 bg-transparent text-[12px] text-primary outline-none placeholder:text-tertiary"
                      placeholder="搜索应用…"
                      value={query}
                      onChange={event => setQuery(event.target.value)}
                    />
                  </label>
                  <div className="flex items-center rounded-xl border border-divider bg-surface p-1" role="tablist" aria-label="筛选应用">
                    {(Object.keys(FILTER_LABELS) as AppFilter[]).map(item => (
                      <button
                        key={item}
                        type="button"
                        role="tab"
                        aria-selected={filter === item}
                        className={`rounded-lg px-2.5 py-1.5 text-[11px] font-medium transition-colors ${filter === item ? "bg-[#111113] text-white" : "text-tertiary hover:bg-hover hover:text-primary"}`}
                        onClick={() => setFilter(item)}
                      >
                        {FILTER_LABELS[item]}
                      </button>
                    ))}
                  </div>
                </div>
              </div>

              <div className={`mt-5 grid gap-4 ${advancedOpen ? "" : "md:grid-cols-2 xl:grid-cols-3"}`}>
                {props.installations === undefined ? (
                  Array.from({ length: 3 }, (_, index) => (
                    <div key={index} className="rounded-[20px] border border-divider bg-surface p-5">
                      <div className="flex items-center gap-3.5">
                        <span className="size-12 animate-pulse rounded-[15px] bg-subtle" />
                        <div className="flex-1 space-y-2"><span className="block h-3 w-32 animate-pulse rounded bg-subtle" /><span className="block h-2.5 w-44 animate-pulse rounded bg-subtle" /></div>
                      </div>
                      <div className="mt-6 h-9 animate-pulse rounded-xl bg-subtle/70" />
                    </div>
                  ))
                ) : props.installations.length === 0 ? (
                  <div className="rounded-[22px] border border-dashed border-control-border bg-surface px-6 py-16 text-center md:col-span-2 xl:col-span-3">
                    <span className="mx-auto flex size-12 items-center justify-center rounded-2xl bg-subtle text-secondary"><Icon name="app-window" className="size-5" /></span>
                    <h3 className="mt-4 text-[15px] font-semibold">还没有应用</h3>
                    <p className="mx-auto mt-1.5 max-w-sm text-[12px] leading-5 text-tertiary">回到对话，告诉 Agent 你想解决什么问题，它会为你构建并准备安装。</p>
                    <Button className="mt-5" variant="primary" onClick={props.onStartConversation}>
                      <Icon name="plus" className="size-3.5" />
                      创建应用
                    </Button>
                  </div>
                ) : filtered.length === 0 ? (
                  <div className="rounded-[22px] border border-dashed border-control-border bg-surface px-6 py-14 text-center md:col-span-2 xl:col-span-3">
                    <span className="mx-auto flex size-11 items-center justify-center rounded-2xl bg-subtle text-secondary"><Icon name="search" className="size-4" /></span>
                    <h3 className="mt-3 text-[14px] font-semibold">没有匹配的应用</h3>
                    <p className="mt-1 text-[11px] text-tertiary">试试其他关键词或筛选条件。</p>
                  </div>
                ) : filtered.map(installation => (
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
                <h2 className="text-[17px] font-semibold tracking-[-0.02em] text-primary">运行管理</h2>
                <p className="mt-1 text-[11px] leading-5 text-tertiary">任务、审计、连接与本机签名。</p>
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
                <section className="rounded-2xl border border-divider bg-surface p-[18px]">
                  <div className="flex items-start gap-3">
                    <span className="flex size-9 shrink-0 items-center justify-center rounded-xl bg-subtle text-secondary"><Icon name="shield" className="size-4" /></span>
                    <div className="min-w-0 flex-1">
                      <h3 className="text-[13px] font-semibold text-primary">本机签名</h3>
                      <p className="mt-0.5 text-[11px] text-tertiary">更换未来构建使用的签名密钥</p>
                    </div>
                    <Button variant="secondary" size="sm" loading={props.rotatingSigning} onClick={props.onRotateSigning}>轮换密钥</Button>
                  </div>
                  {props.signingNotice === undefined ? null : <p role="status" className="mt-3 text-[11px] leading-5 text-secondary">{props.signingNotice}</p>}
                </section>
              )}
            </aside> : null}
          </div>
        </div>
      </div>
    </>
  )
}
