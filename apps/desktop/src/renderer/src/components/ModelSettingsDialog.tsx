/**
 * 模型设置面板：模型 id / 网关地址 / API Key。
 *
 * 规则由主进程决定：环境变量优先时（locked）不允许改；密钥只显示“已保存/来自环境变量”，不回显。
 * 保存后只影响新会话——旧会话保持原模型，这里明确写出来，避免“改了没生效”的误解。
 */
import { useEffect, useId, useState, type FormEvent } from "react"
import type { ModelSettingsView } from "@pi/shared-types"
import { Eye, EyeOff } from "lucide-react"

import { Button, Dialog, Feedback, Input, Select } from "./ui/index.ts"
import { YachSettings } from "./YachSettings.tsx"

const CUSTOM_MODEL = "__workpi_custom_model__"

export type ModelSettingsDialogProps = {
  readonly view: ModelSettingsView | undefined
  readonly disabled: boolean
  readonly onClose: () => void
  readonly onSave: (input: { modelId: string; baseUrl?: string; apiKey?: string }) => Promise<void>
  readonly onClearKey: () => Promise<void>
}

export function ModelSettingsDialog({ view, disabled, onClose, onSave, onClearKey }: ModelSettingsDialogProps) {
  const [modelId, setModelId] = useState("")
  const [baseUrl, setBaseUrl] = useState("")
  const [apiKey, setApiKey] = useState("")
  const [showKey, setShowKey] = useState(false)
  const [customModel, setCustomModel] = useState(false)
  const [pending, setPending] = useState<"save" | "clear" | undefined>(undefined)
  const [error, setError] = useState<string | undefined>(undefined)
  const [success, setSuccess] = useState<"saved" | "cleared" | undefined>(undefined)
  const formId = useId()

  // 打开时用当前生效值填充；密钥永远留空（不回显）。
  useEffect(() => {
    setModelId(view?.modelId ?? "")
    setBaseUrl(view?.baseUrl ?? "")
    setApiKey("")
    setShowKey(false)
    setCustomModel(false)
    setError(undefined)
    // 保存成功后 view 会变，这里不能清掉提示；用户再次编辑时才清。
  }, [view?.modelId, view?.baseUrl])

  const locked = view?.locked === true
  const busy = pending !== undefined
  const fieldsDisabled = locked || busy || disabled
  const models = view?.models ?? []
  const isCustomModel = customModel || !models.some(model => model.id === modelId)
  const edited = () => setSuccess(undefined)
  const run = async (operation: "save" | "clear", action: () => Promise<void>) => {
    if (busy) return
    setPending(operation)
    setError(undefined)
    setSuccess(undefined)
    try {
      await action()
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause))
    } finally {
      setPending(undefined)
    }
  }

  const save = (event: FormEvent) => {
    event.preventDefault()
    if (fieldsDisabled || modelId.trim() === "") return
    void run("save", async () => {
      await onSave({
        modelId: modelId.trim(),
        ...(baseUrl.trim() === "" ? {} : { baseUrl: baseUrl.trim() }),
        ...(apiKey.trim() === "" ? {} : { apiKey: apiKey.trim() }),
      })
      setApiKey("")
      setShowKey(false)
      setSuccess("saved")
    })
  }

  return (
    <Dialog title="模型设置" description="配置 WorkPi 使用的默认模型与连接" onClose={onClose} busy={busy} className="workpi-model-settings" footer={<>
      <Button variant="ghost" className="workpi-model-settings-clear" loading={pending === "clear"} disabled={fieldsDisabled || view?.key.stored !== true} onClick={() => {
        void run("clear", async () => { await onClearKey(); setSuccess("cleared") })
      }}>{pending === "clear" ? "清除中…" : "清除已保存密钥"}</Button>
      <div className="workpi-footer-actions">
        <Button disabled={busy} onClick={onClose}>取消</Button>
        <Button type="submit" form={formId} variant="primary" loading={pending === "save"} disabled={fieldsDisabled || modelId.trim() === ""}>{pending === "save" ? "保存中…" : "保存"}</Button>
      </div>
    </>}>
      <form id={formId} onSubmit={save} className="workpi-model-settings-form" aria-busy={busy || undefined}>
        {locked ? (
          <Feedback>
            当前由环境变量 ANTHROPIC_* 提供默认配置；可在输入框右下角切换当前会话的模型。要修改默认配置，请先移除环境变量。
          </Feedback>
        ) : null}

        <div className="workpi-field">
          <span className="workpi-field-label">模型</span>
          <Select label="默认模型" searchable value={isCustomModel ? CUSTOM_MODEL : modelId} disabled={fieldsDisabled} options={[
            ...models.map(model => ({ value: model.id, label: model.name })),
            { value: CUSTOM_MODEL, label: "自定义模型 id" },
          ]} onChange={next => {
            if (next === CUSTOM_MODEL) setCustomModel(true)
            else { setModelId(next); setCustomModel(false) }
            edited()
          }} />
          {isCustomModel ? null : <p className="workpi-field-hint">模型 id：{modelId}</p>}
        </div>

        {isCustomModel ? <Input label="模型 id" value={modelId} disabled={fieldsDisabled} placeholder="例如 deepseek-v4.1-flash" autoComplete="off" spellCheck={false} onChange={event => { setModelId(event.target.value); setCustomModel(true); edited() }} /> : null}

        <Input label="网关地址" hint="使用兼容 Anthropic Messages 的网关；可留空使用默认地址。" value={baseUrl} disabled={fieldsDisabled} placeholder="https://api.anthropic.com" inputMode="url" autoComplete="off" spellCheck={false} onChange={event => { setBaseUrl(event.target.value); edited() }} />

        <Input label="API Key" type={showKey ? "text" : "password"} value={apiKey} disabled={fieldsDisabled} autoComplete="new-password" spellCheck={false} autoCapitalize="none" placeholder={view?.key.stored === true ? "已保存（留空表示不修改）" : view?.key.env === true ? "来自环境变量（留空表示不修改）" : "未保存，请填写"} hint={<>密钥用系统密钥链加密保存在本机；不会写入会话库或以明文出现在日志里。<br />当前凭证来源：{describeKey(view)}</>} onChange={event => { setApiKey(event.target.value); edited() }} trailing={
          <Button variant="ghost" size="icon" disabled={fieldsDisabled} aria-label={showKey ? "隐藏 API Key" : "显示 API Key"} aria-pressed={showKey} onClick={() => setShowKey(value => !value)}>
            {showKey ? <EyeOff size={16} strokeWidth={1.75} aria-hidden="true" /> : <Eye size={16} strokeWidth={1.75} aria-hidden="true" />}
          </Button>
        } />

        <YachSettings disabled={busy || disabled} />
        <p className="workpi-model-settings-note">默认配置仅用于新建会话；已有会话保留各自的模型。</p>
        {error === undefined ? null : <Feedback tone="error">{error}</Feedback>}
        {success === "saved" ? <Feedback tone="success">配置已保存，将用于<strong>新建会话</strong>。当前已有会话仍使用各自原来的模型。</Feedback> : null}
        {success === "cleared" ? <Feedback tone="success">已清除保存的密钥。{view?.key.env === true ? "将使用 ANTHROPIC_API_KEY 环境变量作为凭证。" : "请填写 API Key 后保存以配置凭证。"}</Feedback> : null}
      </form>
    </Dialog>
  )
}

function describeKey(view: ModelSettingsView | undefined): string {
  if (view === undefined) return "未知"
  if (view.key.stored) return "应用配置（系统密钥链）"
  if (view.key.env) return "ANTHROPIC_API_KEY 环境变量"
  return "未配置"
}
