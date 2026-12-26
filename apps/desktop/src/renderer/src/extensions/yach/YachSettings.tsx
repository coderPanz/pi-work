import { Button, Feedback, Input, Select } from "../../components/ui/index.ts"
import { useYachSettings } from "./useYachSettings.ts"

export function YachSettings({ disabled }: { readonly disabled: boolean }) {
  const { status, mode, setMode, executablePath, setExecutablePath, busy, error, configure, refreshStatus } = useYachSettings()
  return <section aria-label="知音楼连接" className="workpi-field">
    <span className="workpi-field-label">知音楼连接</span>
    <p className="workpi-field-hint">{status === undefined ? "正在检查连接状态…" : !status.installed ? "未找到 yach-cli，请先安装或指定可执行文件路径。" : !status.configured ? "已找到 yach-cli；尚未检测到可用配置，请按 CLI 提示完成初始化。" : mode === "user" ? "个人登录状态和资料权限会在实际调用时验证。" : "应用配置已检测到；实际资料权限会在调用时验证。"}</p>
    <Input label="yach-cli 可执行文件路径" value={executablePath} disabled={disabled || busy || status === undefined} maxLength={4096} autoComplete="off" spellCheck={false} placeholder="留空时自动从 PATH 和常见目录查找" hint={"当前使用：" + (status?.executablePath ?? "未找到") + "。显式路径必须是绝对路径。"} onChange={event => setExecutablePath(event.target.value)} />
    <div className="flex flex-wrap gap-2">
      <Button type="button" variant="secondary" size="sm" disabled={disabled || busy || status === undefined} onClick={() => void configure(status?.enabled ?? false, status?.mode ?? mode)}>保存 CLI 路径</Button>
    </div>
    <Select label="知音楼身份" value={mode} disabled={disabled || busy || status === undefined} options={[{ value: "user", label: "个人身份" }, { value: "app", label: "应用身份" }]} onChange={value => setMode(value === "app" ? "app" : "user")} />
    <p className="workpi-field-hint">开启后，Agent 可按你的要求只读查询知音楼。查询内容会发送给当前模型并保存在会话中；关闭连接会取消正在进行的查询。凭证由 yach-cli 管理。</p>
    <div className="flex flex-wrap gap-2">
      <Button type="button" variant="secondary" size="sm" disabled={disabled || busy || status === undefined || (!status.enabled && (!status.installed || !status.configured))} onClick={() => void configure(!status?.enabled)}>{status?.enabled ? "关闭连接" : "开启连接"}</Button>
      {status?.enabled && mode !== status.mode ? <Button type="button" variant="secondary" size="sm" disabled={disabled || busy} onClick={() => void configure(true, mode)}>切换身份</Button> : null}
      <Button type="button" variant="ghost" size="sm" disabled={disabled || busy} onClick={() => void refreshStatus()}>刷新状态</Button>
    </div>
    {error === undefined ? null : <Feedback tone="error">{error}</Feedback>}
  </section>
}
