import { useCallback, useEffect, useMemo, useState } from "react"
import { Lightbulb } from "lucide-react"
import { HOST_CONNECTOR_CONSUMER, type ConnectorDefinition, type ConnectorGrant, type SubappInstallation } from "@pi/shared-types"

import { useConversation } from "../hooks/useConversation.ts"
import { invoke } from "../ipc.ts"
import { isRunning, toolSlots } from "../docs.ts"
import { AssistantAvatar } from "./AssistantAvatar.tsx"
import { MessageList } from "./MessageList.tsx"
import { Button, Dialog } from "./ui/index.ts"

const NO_CHANGES = { summary: undefined, loadDiff: async () => undefined, round: 0, rounds: 0, setRound: () => {} }
const NOOP = () => {}

function AgentChat(props: { readonly onConnectorsChanged: () => void }) {
  const [conversationId, setConversationId] = useState<number | undefined>()
  const [input, setInput] = useState("")
  const [sending, setSending] = useState(false)
  const [error, setError] = useState<string>()
  const conversation = useConversation(conversationId)
  const snapshot = conversation.snapshot

  useEffect(() => {
    void invoke("connectors.createSession", {}).then(result => setConversationId(result.conversationId)).catch(cause => setError(cause instanceof Error ? cause.message : "无法创建连接器会话。"))
  }, [])

  useEffect(() => {
    const timer = setInterval(() => props.onConnectorsChanged(), 1500)
    return () => clearInterval(timer)
  }, [props.onConnectorsChanged])

  const send = async (): Promise<void> => {
    const text = input.trim()
    if (text === "" || conversationId === undefined || sending) return
    setSending(true)
    setError(undefined)
    try {
      await invoke("conv.submit", { conversationId, text })
      setInput("")
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "发送失败。")
    } finally { setSending(false) }
  }

  const running = snapshot === undefined ? false : isRunning(snapshot)
  const tools = useMemo(() => snapshot === undefined ? [] : toolSlots(snapshot), [snapshot])
  return <div className="flex min-h-0 flex-1 flex-col gap-3">
    <div className="min-h-[260px] flex-1 overflow-y-auto rounded-xl border border-divider bg-surface p-3">
      {snapshot === undefined ? <p className="py-16 text-center text-[12px] text-tertiary">正在准备连接器创建助手…</p> : (
        <MessageList snapshot={snapshot} running={running} tools={tools} queued={[]} installations={undefined} installCandidateId={null} onOpenFile={NOOP} onCopyPath={NOOP} onEdited={NOOP} onRevert={async () => false} changes={NO_CHANGES} touchedPaths={[]} />
      )}
    </div>
    {error === undefined ? null : <p role="alert" className="text-[12px] text-danger">{error}</p>}
    <div className="flex gap-2">
      <textarea
        className="min-h-[64px] flex-1 resize-none rounded-xl border border-divider bg-surface px-3 py-2 text-[13px] outline-none focus:border-control-border"
        placeholder="描述你希望接入的本地工具或外部服务，例如：我在本地安装了一个命令行工具，需要让某个 SubApp 调用它的能力。"
        value={input}
        onChange={event => setInput(event.target.value)}
        onKeyDown={event => { if (event.key === "Enter" && !event.shiftKey) { event.preventDefault(); void send() } }}
      />
      <Button variant="primary" loading={sending || running} disabled={input.trim() === "" || conversationId === undefined} onClick={() => void send()}>发送</Button>
    </div>
    <p className="text-[11px] leading-5 text-tertiary">Agent 会先检查本机工具并生成连接器草稿。草稿不会自动启用，需要在连接器详情确认工具、权限并连接 SubApp。</p>
  </div>
}

function ConnectorIcon({ name, icon, size = "size-10" }: { readonly name: string; readonly icon?: string; readonly size?: string }) {
  if (icon !== undefined) return <span className={`${size} flex shrink-0 items-center justify-center overflow-hidden rounded-full bg-subtle`}><img src={icon} alt="" className="size-full object-contain" /></span>
  const initial = Array.from(name.trim())[0]?.toUpperCase() ?? "C"
  return <span className={`${size} flex shrink-0 items-center justify-center rounded-xl bg-subtle text-[15px] font-semibold text-secondary`}>{initial}</span>
}


function ConnectorDetailDialog(props: {
  readonly connector: ConnectorDefinition
  readonly installations: readonly SubappInstallation[]
  readonly grants: readonly ConnectorGrant[]
  readonly onChanged: () => Promise<void>
  readonly onClose: () => void
}) {
  const { connector } = props
  const [busy, setBusy] = useState(false)
  const [notice, setNotice] = useState<string>()

  const grantTools = (installationId: string): readonly string[] => props.grants.find(grant => grant.installationId === installationId && grant.connectorId === connector.id)?.tools ?? []
  const run = async (action: () => Promise<unknown>, success?: string): Promise<void> => {
    setBusy(true); setNotice(undefined)
    try { await action(); await props.onChanged(); if (success !== undefined) setNotice(success) } catch (error) { setNotice(error instanceof Error ? error.message : "操作失败。") } finally { setBusy(false) }
  }
  const setTools = async (installationId: string, tools: readonly string[]): Promise<void> => {
    await run(async () => { await invoke("connectors.grant", { installationId, connectorId: connector.id, tools }) })
  }


  const hostConnected = grantTools(HOST_CONNECTOR_CONSUMER).length > 0
  const toggleHost = async (): Promise<void> => {
    await setTools(HOST_CONNECTOR_CONSUMER, hostConnected ? [] : connector.tools.map(tool => tool.name))
  }
  const hostAction = connector.status === "draft"
    ? <Button variant="primary" className="min-w-[104px]" loading={busy} onClick={() => void run(async () => await invoke("connectors.confirm", { connectorId: connector.id }), "连接器已创建。")}>确认创建</Button>
    : <Button variant="primary" className="min-w-[104px]" loading={busy} disabled={connector.status !== "active"} onClick={() => void toggleHost()}>{hostConnected ? "断开连接" : "连接"}</Button>

  return <Dialog
    title={<span className="sr-only">{connector.name}</span>}
    className="max-w-[760px]"
    onClose={props.onClose}
  >
    <div className="max-h-[76vh] overflow-y-auto px-2 pb-2">
      <section className="text-center">
        <div className="flex items-center justify-center gap-4">
          <ConnectorIcon name={connector.name} icon={connector.icon} size="size-16" />
          <span className="workpi-connector-dots text-tertiary" aria-hidden="true"><span /><span /><span /></span>
          <span className="flex size-16 shrink-0 items-center justify-center overflow-hidden rounded-xl"><AssistantAvatar className="size-16" /></span>
        </div>
        <h2 className="mt-5 text-[24px] font-semibold tracking-tight text-primary">连接 {connector.name}</h2>
        <p className="mx-auto mt-4 max-w-[600px] text-[15px] font-semibold leading-7 text-primary">{connector.description || "本地 CLI 连接器"}</p>
        <div className="mt-6 flex flex-col items-center gap-2">
          {hostAction}
          {connector.status === "disabled" ? <span className="text-[11px] text-tertiary">连接器已停用，启用后可连接</span> : null}
        </div>
      </section>

      {connector.status !== "draft" ? <section className="mt-8">
        <div className="flex items-center gap-2 text-[16px] font-semibold text-primary"><Lightbulb className="size-4" strokeWidth={1.75} />连接子应用</div>
        <p className="mt-1 text-[11px] leading-5 text-tertiary">连接后，该子应用可使用此连接器的全部工具；可随时断开。</p>
        <div className="mt-4 space-y-3">
          {props.installations.length === 0 ? <p className="rounded-2xl bg-subtle/60 px-4 py-5 text-center text-[12px] text-tertiary">当前没有已安装的子应用。</p> : props.installations.map(installation => {
            const active = grantTools(installation.installationId).length > 0
            const name = installation.displayName ?? installation.packageId
            return <div key={installation.installationId} className="flex items-center gap-3 rounded-2xl bg-subtle/60 px-4 py-3.5">
              <ConnectorIcon name={name} size="size-9" />
              <div className="min-w-0 flex-1">
                <span className="truncate text-[13px] font-semibold text-primary">{name}</span>
              </div>
              {active
                ? <Button variant="ghost" size="sm" disabled={busy} onClick={() => void setTools(installation.installationId, [])}>断开</Button>
                : <Button variant="primary" size="sm" disabled={busy || connector.status !== "active"} onClick={() => void setTools(installation.installationId, connector.tools.map(tool => tool.name))}>连接</Button>}
            </div>
          })}
        </div>
      </section> : null}

      {notice === undefined ? null : <p className="mt-4 break-all rounded-xl bg-subtle/60 px-3 py-2 text-[11px] text-secondary">{notice}</p>}

      <div className="mt-6 flex items-center justify-center gap-4 text-[11px] text-tertiary">
        {connector.status !== "draft" ? <button type="button" className="hover:text-primary" disabled={busy} onClick={() => void run(async () => await invoke("connectors.setEnabled", { connectorId: connector.id, enabled: connector.status !== "active" }))}>{connector.status === "active" ? "停用连接器" : "启用连接器"}</button> : null}
        <button type="button" className="hover:text-danger" disabled={busy} onClick={() => { if (window.confirm(`删除连接器「${connector.name}」及其全部连接？`)) void run(async () => { await invoke("connectors.remove", { connectorId: connector.id }); props.onClose() }) }}>删除连接器</button>
      </div>
    </div>
  </Dialog>
}

export function ConnectorsPage() {
  const [connectors, setConnectors] = useState<readonly ConnectorDefinition[]>([])
  const [grants, setGrants] = useState<readonly ConnectorGrant[]>([])
  const [installations, setInstallations] = useState<readonly SubappInstallation[]>([])
  const [query, setQuery] = useState("")
  const [selectedId, setSelectedId] = useState<string>()
  const [addOpen, setAddOpen] = useState(false)
  const [error, setError] = useState<string>()
  const refresh = useCallback(async (): Promise<void> => {
    try {
      const [nextConnectors, nextGrants, nextInstallations] = await Promise.all([
        invoke("connectors.list", {}),
        invoke("connectors.grants", {}),
        window.pi?.subapps.listInstallations() ?? Promise.resolve([]),
      ])
      setConnectors(nextConnectors); setGrants(nextGrants); setInstallations(nextInstallations)
    } catch (cause) { setError(cause instanceof Error ? cause.message : "无法读取连接器。") }
  }, [])
  useEffect(() => { void refresh() }, [refresh])

  const filtered = connectors.filter(connector => query.trim() === "" || `${connector.name} ${connector.description} ${connector.id}`.toLowerCase().includes(query.trim().toLowerCase()))
  const selected = connectors.find(connector => connector.id === selectedId)
  const connectedNames = (connector: ConnectorDefinition): readonly string[] => {
    const names = installations.filter(installation => grants.some(grant => grant.installationId === installation.installationId && grant.connectorId === connector.id && grant.tools.length > 0)).map(installation => installation.displayName ?? installation.packageId)
    if (grants.some(grant => grant.installationId === HOST_CONNECTOR_CONSUMER && grant.connectorId === connector.id && grant.tools.length > 0)) names.unshift("WorkPi 宿主")
    return names
  }

  return <div className="flex min-h-0 flex-1 flex-col">
    <div className="pi-titlebar flex h-14 shrink-0 items-center gap-3 border-b border-divider px-6 text-[11px] text-tertiary">
      <span className="font-medium text-secondary">连接器</span>
      <span className="rounded-full bg-subtle px-2 py-0.5">已创建 {connectors.length}</span>
      <input className="ml-auto h-8 w-[200px] rounded-lg border border-divider bg-surface px-3 text-[12px] text-primary outline-none placeholder:text-tertiary focus:border-control-border" placeholder="搜索连接器" value={query} onChange={event => setQuery(event.target.value)} />
      <Button size="sm" variant="secondary" onClick={() => void refresh()}>刷新</Button>
      <Button size="sm" variant="primary" onClick={() => setAddOpen(true)}>自定义连接器</Button>
    </div>
    <div className="min-h-0 flex-1 overflow-y-auto px-6 py-8 sm:px-10">
      <div className="mx-auto w-full max-w-[1160px]">
        {error === undefined ? null : <p role="alert" className="mb-4 text-[12px] text-danger">{error}</p>}
        {connectors.length === 0 ? <section className="rounded-[28px] border border-divider bg-surface px-8 py-16 text-center">
          <h1 className="text-[24px] font-semibold tracking-tight">连接外部工具与业务系统</h1>
          <p className="mx-auto mt-3 max-w-[560px] text-[13px] leading-6 text-secondary">连接器用于把本地 CLI、外部服务和业务系统接入 Workpi，为 Agent 与 SubApp 提供可复用、可授权、可审计的工具能力。</p>
          <p className="mx-auto mt-2 max-w-[560px] text-[12px] leading-6 text-tertiary">你不需要了解命令和参数，只需描述希望完成的事情，Agent 会检查本机环境并生成可确认的连接器草稿。</p>
          <Button className="mt-6" variant="primary" onClick={() => setAddOpen(true)}>自定义连接器</Button>
        </section> : filtered.length === 0 ? <p className="py-16 text-center text-[12px] text-tertiary">没有匹配的连接器。</p> : (
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
            {filtered.map(connector => {
              const connected = connectedNames(connector)
              return <button key={connector.id} type="button" onClick={() => setSelectedId(connector.id)} className="group flex flex-col justify-center rounded-2xl border border-divider bg-surface p-4 text-left transition-colors hover:border-control-border hover:bg-hover/40">
                <div className="flex items-center gap-3">
                  <ConnectorIcon name={connector.name} icon={connector.icon} />
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-2">
                      <h3 className="truncate text-[13px] font-semibold text-primary">{connector.name}</h3>
                      {connector.status === "draft" ? <span className="shrink-0 rounded-full bg-warning-soft px-1.5 py-0.5 text-[9px] text-warning">待确认</span> : connector.status === "disabled" ? <span className="shrink-0 rounded-full bg-subtle px-1.5 py-0.5 text-[9px] text-tertiary">已停用</span> : null}
                    </div>
                    <p className="mt-1 line-clamp-2 text-[11px] leading-4 text-secondary">{connector.description || "本地 CLI 连接器"}</p>
                  </div>
                </div>
                {connected.length > 0 ? <p className="mt-1.5 truncate text-[10px] text-tertiary">已连接：{connected.join("、")}</p> : null}
              </button>
            })}
          </div>
        )}
      </div>
    </div>
    {selected === undefined ? null : <ConnectorDetailDialog connector={selected} installations={installations} grants={grants} onChanged={refresh} onClose={() => setSelectedId(undefined)} />}
    {addOpen ? <Dialog title="自定义连接器" description="通过对话描述需求，由 Agent 生成可确认的连接器草稿" className="max-w-[760px]" onClose={() => { setAddOpen(false); void refresh() }} footer={<Button onClick={() => { setAddOpen(false); void refresh() }}>关闭</Button>}>
      <div className="flex h-[520px] flex-col"><AgentChat onConnectorsChanged={() => { void refresh() }} /></div>
    </Dialog> : null}
  </div>
}
