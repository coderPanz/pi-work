import { useCallback, useEffect, useMemo, useState } from "react"
import type { ConnectorDefinition, ConnectorGrant, SubappInstallation } from "@pi/shared-types"

import { useConversation } from "../hooks/useConversation.ts"
import { invoke } from "../ipc.ts"
import { isRunning, toolSlots } from "../docs.ts"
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
    void invoke("conv.create", {}).then(result => setConversationId(result.conversationId)).catch(cause => setError(cause instanceof Error ? cause.message : "无法创建连接器会话。"))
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
      const prompt = `请帮我创建一个 Workpi 连接器。${text}`
      await invoke("conv.submit", { conversationId, text: prompt })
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
        <MessageList
          snapshot={snapshot}
          running={running}
          tools={tools}
          queued={[]}
          installations={undefined}
          installCandidateId={null}
          onOpenFile={NOOP}
          onCopyPath={NOOP}
          onEdited={NOOP}
          onRevert={async () => false}
          changes={NO_CHANGES}
          touchedPaths={[]}
        />
      )}
    </div>
    {error === undefined ? null : <p role="alert" className="text-[12px] text-danger">{error}</p>}
    <div className="flex gap-2">
      <textarea
        className="min-h-[64px] flex-1 resize-none rounded-xl border border-divider bg-surface px-3 py-2 text-[13px] outline-none focus:border-control-border"
        placeholder="例如：我在本地安装了 yach-cli，我的研发周报 SubApp 需要调用 yach-cli 的能力，通过知音楼保存周报，帮我创建这个连接器。"
        value={input}
        onChange={event => setInput(event.target.value)}
        onKeyDown={event => { if (event.key === "Enter" && !event.shiftKey) { event.preventDefault(); void send() } }}
      />
      <Button variant="primary" loading={sending || running} disabled={input.trim() === "" || conversationId === undefined} onClick={() => void send()}>发送</Button>
    </div>
    <p className="text-[11px] leading-5 text-tertiary">Agent 会先检查本机工具并生成连接器草稿。草稿不会自动启用，需要在连接器列表确认工具、权限后再启用。</p>
  </div>
}

function ConnectorCard(props: { readonly connector: ConnectorDefinition; readonly installations: readonly SubappInstallation[]; readonly grants: readonly ConnectorGrant[]; readonly onChanged: () => void }) {
  const { connector } = props
  const [busy, setBusy] = useState(false)
  const [notice, setNotice] = useState<string>()
  const [testInput, setTestInput] = useState<Record<string, string>>({})
  const [testTool, setTestTool] = useState(connector.tools[0]?.name ?? "")

  const run = async (label: string, action: () => Promise<unknown>): Promise<void> => {
    setBusy(true); setNotice(undefined)
    try { await action(); await props.onChanged() } catch (error) { setNotice(`${label}失败：${error instanceof Error ? error.message : "未知错误"}`) } finally { setBusy(false) }
  }
  const grantOf = (installationId: string): readonly string[] => props.grants.find(grant => grant.installationId === installationId && grant.connectorId === connector.id)?.tools ?? []
  const toggleGrant = async (installationId: string, toolName: string, granted: boolean): Promise<void> => {
    const current = new Set(grantOf(installationId))
    if (granted) current.add(toolName); else current.delete(toolName)
    await invoke("connectors.grant", { installationId, connectorId: connector.id, tools: [...current] })
  }
  const test = async (): Promise<void> => {
    const tool = connector.tools.find(item => item.name === testTool) ?? connector.tools[0]
    if (tool === undefined) return
    const input: Record<string, unknown> = {}
    for (const [key, value] of Object.entries(testInput)) if (value !== "") input[key] = value
    await run("测试调用", async () => {
      const result = await invoke("connectors.test", { connectorId: connector.id, toolName: tool.name, input })
      setNotice(`退出码 ${result.exitCode}：${result.stdout.slice(0, 400)}${result.stderr === "" ? "" : `；stderr：${result.stderr.slice(0, 200)}`}`)
    })
  }

  return <article className="rounded-2xl border border-divider bg-surface p-5">
    <div className="flex items-start justify-between gap-3">
      <div className="min-w-0">
        <div className="flex items-center gap-2"><h3 className="text-[14px] font-semibold">{connector.name}</h3><span className="rounded-full bg-subtle px-2 py-0.5 text-[10px] text-secondary">{connector.status === "draft" ? "待确认" : connector.status === "active" ? "已启用" : "已停用"}</span></div>
        <p className="mt-1 text-[12px] text-secondary">{connector.description || "本地 CLI 连接器"}</p>
        <p className="mt-1 font-mono text-[11px] text-tertiary">{connector.id} · {connector.runtime} · {connector.executable}</p>
      </div>
      <div className="flex shrink-0 gap-2">
        {connector.status === "draft" ? <Button variant="primary" size="sm" loading={busy} onClick={() => void run("确认", async () => await invoke("connectors.confirm", { connectorId: connector.id }))}>确认创建</Button> : (
          <Button variant="secondary" size="sm" loading={busy} onClick={() => void run("切换", async () => await invoke("connectors.setEnabled", { connectorId: connector.id, enabled: connector.status !== "active" }))}>{connector.status === "active" ? "停用" : "启用"}</Button>
        )}
        <Button variant="ghost" size="sm" loading={busy} onClick={() => { if (window.confirm(`删除连接器「${connector.name}」及其授权？`)) void run("删除", async () => await invoke("connectors.remove", { connectorId: connector.id })) }}>删除</Button>
      </div>
    </div>
    <div className="mt-4 space-y-2">
      {connector.tools.map(tool => <div key={tool.name} className="rounded-xl border border-divider px-3 py-2">
        <div className="flex items-center gap-2 text-[12px]"><span className="font-medium">{tool.name}</span><span className="rounded bg-subtle px-1.5 py-0.5 text-[10px] text-secondary">{tool.effect === "write" ? "写入" : "只读"}</span></div>
        <p className="mt-1 text-[11px] text-secondary">{tool.description}</p>
        <p className="mt-1 font-mono text-[10px] text-tertiary">{connector.executable} {tool.args.join(" ")}</p>
        <p className="mt-1 font-mono text-[10px] text-tertiary">参数：{JSON.stringify(tool.parameters).slice(0, 240)}</p>
      </div>)}
    </div>
    {connector.status !== "draft" ? <section className="mt-4">
      <h4 className="text-[11px] font-semibold text-secondary">SubApp 工具授权</h4>
      {props.installations.length === 0 ? <p className="mt-1 text-[11px] text-tertiary">当前没有已安装的 SubApp。</p> : <div className="mt-2 space-y-2">{props.installations.map(installation => <div key={installation.installationId} className="flex flex-wrap items-center gap-2 rounded-lg bg-subtle/50 px-3 py-2 text-[11px]">
        <span className="font-medium">{installation.displayName ?? installation.packageId}</span>
        {connector.tools.map(tool => <label key={tool.name} className="flex items-center gap-1 text-secondary">
          <input type="checkbox" checked={grantOf(installation.installationId).includes(tool.name)} onChange={event => { void toggleGrant(installation.installationId, tool.name, event.target.checked).then(() => props.onChanged()).catch(error => setNotice(error instanceof Error ? error.message : "授权失败")) }} />
          {tool.name}
        </label>)}
      </div>)}</div>}
    </section> : null}
    {connector.status === "active" ? <section className="mt-4 rounded-xl border border-divider p-3">
      <h4 className="text-[11px] font-semibold text-secondary">测试调用</h4>
      <div className="mt-2 flex flex-wrap gap-2">
        <select className="rounded-lg border border-divider bg-surface px-2 py-1 text-[11px]" value={testTool} onChange={event => setTestTool(event.target.value)}>{connector.tools.map(tool => <option key={tool.name} value={tool.name}>{tool.name}</option>)}</select>
        {(connector.tools.find(tool => tool.name === testTool)?.parameters["properties"] ? Object.keys((connector.tools.find(tool => tool.name === testTool)?.parameters["properties"] ?? {}) as Record<string, unknown>) : []).map(key => <input key={key} className="rounded-lg border border-divider bg-surface px-2 py-1 text-[11px]" placeholder={key} value={testInput[key] ?? ""} onChange={event => setTestInput(value => ({ ...value, [key]: event.target.value }))} />)}
        <Button size="sm" variant="secondary" loading={busy} onClick={() => void test()}>运行</Button>
      </div>
    </section> : null}
    {notice === undefined ? null : <p className="mt-2 break-all text-[11px] text-secondary">{notice}</p>}
  </article>
}

export function ConnectorsPage() {
  const [connectors, setConnectors] = useState<readonly ConnectorDefinition[]>([])
  const [grants, setGrants] = useState<readonly ConnectorGrant[]>([])
  const [installations, setInstallations] = useState<readonly SubappInstallation[]>([])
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

  return <div className="flex min-h-0 flex-1 flex-col">
    <div className="pi-titlebar flex h-14 shrink-0 items-center gap-3 border-b border-divider px-6 text-[11px] text-tertiary">
      <span className="font-medium text-secondary">连接器</span>
      <span className="rounded-full bg-subtle px-2 py-0.5">已创建 {connectors.length}</span>
      <Button className="ml-auto" size="sm" variant="secondary" onClick={() => void refresh()}>刷新</Button>
      <Button size="sm" variant="primary" onClick={() => setAddOpen(true)}>添加连接器</Button>
    </div>
    <div className="min-h-0 flex-1 overflow-y-auto px-6 py-8 sm:px-10">
      <div className="mx-auto w-full max-w-[960px]">
        {error === undefined ? null : <p role="alert" className="mb-4 text-[12px] text-danger">{error}</p>}
        {connectors.length === 0 ? <section className="rounded-[28px] border border-divider bg-surface px-8 py-16 text-center">
          <h1 className="text-[24px] font-semibold tracking-tight">连接外部工具与业务系统</h1>
          <p className="mx-auto mt-3 max-w-[560px] text-[13px] leading-6 text-secondary">连接器用于把本地 CLI、外部服务和业务系统接入 Workpi，为 Agent 与 SubApp 提供可复用、可授权、可审计的工具能力。</p>
          <p className="mx-auto mt-2 max-w-[560px] text-[12px] leading-6 text-tertiary">你不需要了解命令和参数，只需描述希望完成的事情，Agent 会检查本机环境并生成可确认的连接器草稿。</p>
          <Button className="mt-6" variant="primary" onClick={() => setAddOpen(true)}>添加连接器</Button>
          <p className="mx-auto mt-6 max-w-[620px] rounded-xl bg-subtle/60 px-4 py-3 text-left text-[12px] leading-6 text-secondary">例如：我在本地安装了 yach-cli，我的研发周报 SubApp 需要调用 yach-cli 的能力，通过知音楼保存周报，帮我创建这个连接器。</p>
        </section> : <div className="space-y-4">
          {connectors.map(connector => <ConnectorCard key={connector.id} connector={connector} installations={installations} grants={grants} onChanged={refresh} />)}
        </div>}
      </div>
    </div>
    {addOpen ? <Dialog title="添加连接器" description="通过对话描述需求，由 Agent 生成可确认的连接器草稿" className="max-w-[760px]" onClose={() => { setAddOpen(false); void refresh() }} footer={<Button onClick={() => { setAddOpen(false); void refresh() }}>关闭</Button>}>
      <div className="flex h-[520px] flex-col"><AgentChat onConnectorsChanged={() => { void refresh() }} /></div>
    </Dialog> : null}
  </div>
}
