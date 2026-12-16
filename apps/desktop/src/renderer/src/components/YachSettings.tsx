import { useEffect, useState } from "react"
import type { IpcResponse } from "@pi/shared-types"
import { invoke } from "../ipc.ts"
import { Button, Feedback, Select } from "./ui/index.ts"

type Status = IpcResponse<"yach.status">

export function YachSettings({ disabled }: { readonly disabled: boolean }) {
  const [status, setStatus] = useState<Status>()
  const [mode, setMode] = useState<"user" | "app">("user")
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string>()
  const refresh = async (): Promise<void> => {
    const next = await invoke("yach.status", {})
    setStatus(next); setMode(next.mode)
  }
  useEffect(() => { void refresh().catch(() => setError("无法读取知音楼连接状态。")) }, [])
  const configure = async (enabled: boolean): Promise<void> => {
    setBusy(true); setError(undefined)
    try { await invoke("yach.configure", { enabled, mode }); await refresh() }
    catch { setError("无法更新知音楼连接，请重试。") }
    finally { setBusy(false) }
  }
  return <section aria-label="知音楼连接" className="workpi-field">
    <span className="workpi-field-label">知音楼连接</span>
    <p className="workpi-field-hint">{status === undefined ? "正在检查连接状态…" : !status.installed ? "未找到 yach-cli，请先安装。" : !status.configured ? "已找到 yach-cli；请先通过 yach-cli 配置应用。" : mode === "user" && !status.userLoginPresent ? "已配置应用；个人身份需先运行 yach-cli login。" : mode === "user" ? "已找到个人登录记录；实际权限需查询时验证。" : "应用配置已找到；实际权限需查询时验证。"}</p>
    <Select label="知音楼身份" value={mode} disabled={disabled || busy || status === undefined} options={[{ value: "user", label: "个人身份" }, { value: "app", label: "应用身份" }]} onChange={value => setMode(value === "app" ? "app" : "user")} />
    <p className="workpi-field-hint">开启后，Agent 可按你的要求只读查询知音楼。查询内容会发送给当前模型并保存在会话中；关闭连接会取消正在进行的查询。凭证由 yach-cli 管理。</p>
    <div className="flex flex-wrap gap-2">
      <Button type="button" variant="secondary" size="sm" disabled={disabled || busy || status === undefined || (!status.enabled && (!status.installed || !status.configured))} onClick={() => void configure(!status?.enabled)}>{status?.enabled ? "关闭连接" : "开启连接"}</Button>
      {status?.enabled && mode !== status.mode ? <Button type="button" variant="secondary" size="sm" disabled={disabled || busy} onClick={() => void configure(true)}>切换身份</Button> : null}
      <Button type="button" variant="ghost" size="sm" disabled={disabled || busy} onClick={() => { setBusy(true); setError(undefined); void refresh().catch(() => setError("无法读取知音楼连接状态。" )).finally(() => setBusy(false)) }}>刷新状态</Button>
    </div>
    {error === undefined ? null : <Feedback tone="error">{error}</Feedback>}
  </section>
}
