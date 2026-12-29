import { useEffect, useMemo, useRef, useState } from "react"
import { createRoot, type Root } from "react-dom/client"
import { EntryKind, userFacingErrorMessage, type ModelSettingsView, type ModelThinkingLevel, type PermissionMode, RESOURCE_LIMITS, type SubappAiSessionEvent, type SubappAiSessionSendResult, type ViewSnapshot } from "@pi/shared-types"

import { Composer } from "../components/Composer.tsx"
import { MessageList } from "../components/MessageList.tsx"
import { ChatDrafts } from "../lib/chatDrafts.ts"
import { toolSlots } from "../docs.ts"
import { SlotMount } from "./SlotMount.tsx"
import type { SharedChatSlot } from "./slots.ts"
import "../styles/globals.css"
import "./shared-chat.css"

export type { SharedChatSlot, SharedChatSlotPlacement } from "./slots.ts"

type SharedChatMessage = { readonly id?: string; readonly role: "user" | "assistant"; readonly content: string }

/** 兼容 v1：由 SubApp 自己维护会话状态和发送逻辑，组件只负责展示。 */
export type SharedChatState = {
  readonly conversationKey: string
  readonly messages: readonly SharedChatMessage[]
  readonly running: boolean
  readonly progress?: ViewSnapshot
  readonly disabled: boolean
  readonly models: readonly { readonly id: string; readonly name: string; readonly thinkingLevels?: readonly ModelThinkingLevel[] }[]
  readonly modelId: string
  readonly mode: string
  readonly modes: readonly { readonly id: string; readonly label: string; readonly hint?: string }[]
  readonly onModeChange: (mode: string) => void
  readonly onModelChange: (model: string) => void
  readonly onSend: (text: string) => Promise<boolean>
  readonly onAbort?: () => void
  /** 兼容旧会话状态：支持输入框上下插槽；after-entry 请使用 v2 会话状态。 */
  readonly slots?: readonly SharedChatSlot[]
}

/** v2：直接绑定宿主统一 AI Session；历史、发送、中断、模型和事件由宿主管理。 */
export type SharedChatSessionState = {
  readonly sessionId: string
  readonly disabled?: boolean
  readonly placeholder?: string
  readonly maxLength?: number
  readonly models?: readonly { readonly id: string; readonly name: string; readonly thinkingLevels?: readonly ModelThinkingLevel[] }[]
  readonly modelId?: string
  readonly thinkingLevel?: ModelThinkingLevel
  readonly onModelChange?: (modelId: string) => void
  readonly onThinkingChange?: (level: ModelThinkingLevel) => void
  readonly onError?: (message: string) => void
  /** 发送前更新会话 instructions/context 等业务上下文。 */
  readonly prepare?: (text: string) => Promise<void> | void
  /** 将宿主保存的原始消息转换为展示文本；streaming=true 表示流式中间态。 */
  readonly formatMessage?: (message: { readonly role: "user" | "assistant"; readonly content: string }, info: { readonly streaming: boolean }) => string
  /** 收到最终模型结果后处理结构化业务结果（例如周报 Patch、知识库文档建议）。 */
  readonly onComplete?: (result: SubappAiSessionSendResult) => Promise<void> | void
  readonly onEvent?: (event: SubappAiSessionEvent) => void
  /** 消息流插槽：节点所有权归 SubApp，宿主只负责挂载/卸载。 */
  readonly slots?: readonly SharedChatSlot[]
}

export type SharedChatBinding = SharedChatState | SharedChatSessionState

type SessionBridge = {
  readonly models?: () => Promise<{ readonly models: readonly { id: string; name: string; thinkingLevels?: readonly ModelThinkingLevel[] }[]; readonly modelId?: string }>
  readonly session?: {
    readonly history: (sessionId: string, limit?: number) => Promise<{ readonly messages: readonly { readonly id: string; readonly role: "user" | "assistant"; readonly content: string }[] }>
    readonly get?: (sessionId: string) => Promise<{ readonly modelId?: string; readonly thinkingLevel?: ModelThinkingLevel; readonly permissionMode?: PermissionMode }>
    readonly send: (input: { readonly sessionId: string; readonly input: string; readonly modelId?: string }) => Promise<SubappAiSessionSendResult>
    readonly abort: (sessionId: string) => Promise<void>
    readonly configure?: (input: { readonly sessionId: string; readonly modelId?: string | null; readonly thinkingLevel?: ModelThinkingLevel | null; readonly permissionMode?: PermissionMode | null }) => Promise<unknown>
    readonly subscribe?: (sessionId: string, listener: (event: SubappAiSessionEvent) => void) => () => void
  }
}

const getAiBridge = (): SessionBridge | undefined => {
  const host = (globalThis as unknown as { piSubapp?: { ai?: SessionBridge } }).piSubapp
  return host?.ai
}

const NO_CHANGES = { summary: undefined, loadDiff: async () => undefined, round: 0, rounds: 0, setRound: () => {} }
const NOOP = () => {}

const isSessionState = (state: SharedChatBinding): state is SharedChatSessionState => "sessionId" in state

const errorMessage = (error: unknown): string =>
  userFacingErrorMessage(error, "AI 请求失败，请检查模型配置、应用授权与网络后重试。")

const buildSnapshot = (messages: readonly SharedChatMessage[], progress: ViewSnapshot | undefined, conversationId: number): ViewSnapshot => ({
  conversation: { id: conversationId },
  entries: [
    ...messages.map((message, index) => ({
      id: index + 1,
      conversationId,
      kind: message.role === "user" ? EntryKind.user : EntryKind.assistant,
      model: [{ role: message.role, content: [{ type: "text" as const, text: message.content }] }],
    })),
    ...(progress?.entries ?? []).map((entry, index) => ({ ...entry, id: messages.length + index + 1, conversationId })),
  ],
  docs: progress?.docs ?? {},
})

const modelOptionsOf = (models: readonly { readonly id: string; readonly name: string; readonly thinkingLevels?: readonly ModelThinkingLevel[] }[]): ModelSettingsView["models"] =>
  models.map(model => ({ id: model.id, name: model.name, thinkingLevels: model.thinkingLevels ?? [] }))

function LegacySharedChat({ state, drafts, ids }: { readonly state: SharedChatState; readonly drafts: ChatDrafts; readonly ids: Map<string, number> }) {
  const conversationId = ids.get(state.conversationKey) ?? ids.size + 1
  ids.set(state.conversationKey, conversationId)
  const snapshot = buildSnapshot(state.messages, state.progress, conversationId)
  const slots = state.slots ?? []
  return <div className="pi-embedded-chat">
    <MessageList snapshot={snapshot} running={state.running} tools={toolSlots(snapshot)} queued={[]} installations={undefined} installCandidateId={null} onOpenFile={NOOP} onCopyPath={NOOP} onEdited={NOOP} onRevert={async () => false} changes={NO_CHANGES} touchedPaths={[]} />
    {slots.filter(slot => slot.placement.position === "before-composer").map(slot => <SlotMount key={slot.id} slot={slot} />)}
    <Composer conversationId={conversationId} drafts={drafts} disabled={state.disabled} running={state.running} modelOptions={modelOptionsOf(state.models)} modelId={state.modelId || undefined} thinkingLevel="off" modelDisabled={state.disabled} onModelChange={async id => { state.onModelChange(id); return true }} onThinkingChange={async () => false} onSend={async text => await state.onSend(text)} onAbort={state.onAbort ?? NOOP} allowImages={false} allowAbort={state.onAbort !== undefined} allowThinking={false} maxLength={4000} placeholder="告诉工作台你想做什么…" controls={<div className="pi-embedded-modes" role="group" aria-label="工作台模式">{state.modes.map(mode => <button key={mode.id} type="button" title={mode.hint} aria-pressed={mode.id === state.mode} disabled={state.running || state.disabled} className={mode.id === state.mode ? "is-active" : ""} onClick={() => state.onModeChange(mode.id)}>{mode.label}</button>)}</div>} />
    {slots.filter(slot => slot.placement.position === "after-composer").map(slot => <SlotMount key={slot.id} slot={slot} />)}
  </div>
}

const progressContainsUser = (snapshot: ViewSnapshot | undefined, text: string): boolean => {
  if (snapshot === undefined) return false
  for (const entry of snapshot.entries) {
    const record = entry as unknown as Record<string, unknown>
    const model = record["model"]
    if (!Array.isArray(model)) continue
    for (const message of model) {
      if (typeof message !== "object" || message === null) continue
      const item = message as Record<string, unknown>
      if (item["role"] !== "user") continue
      const content = item["content"]
      if (typeof content === "string" && content.includes(text)) return true
      if (Array.isArray(content) && content.some(part => typeof part === "object" && part !== null && (part as { type?: unknown; text?: unknown }).type === "text" && typeof (part as { text?: unknown }).text === "string" && (part as { text: string }).text.includes(text))) return true
    }
  }
  return false
}

const formatProgressSnapshot = (
  snapshot: ViewSnapshot,
  formatMessage: SharedChatSessionState["formatMessage"],
): ViewSnapshot => {
  if (formatMessage === undefined) return snapshot
  const entries = snapshot.entries.map(entry => {
    const record = entry as unknown as Record<string, unknown>
    const model = record["model"]
    if (!Array.isArray(model)) return entry
    const transformed = model.map(message => {
      if (typeof message !== "object" || message === null) return message
      const item = message as Record<string, unknown>
      if (item["role"] !== "assistant") return message
      const content = item["content"]
      if (typeof content === "string") {
        return { ...item, content: formatMessage({ role: "assistant", content }, { streaming: true }) }
      }
      if (!Array.isArray(content)) return message
      return {
        ...item,
        content: content.map(part => {
          if (typeof part !== "object" || part === null) return part
          const block = part as Record<string, unknown>
          if (block["type"] !== "text" || typeof block["text"] !== "string") return part
          return { ...block, text: formatMessage({ role: "assistant", content: block["text"] }, { streaming: true }) }
        }),
      }
    })
    return { ...record, model: transformed } as unknown as typeof entry
  })
  return { ...snapshot, entries }
}

function SessionSharedChat({ state, drafts, ids, onSendReady }: { readonly state: SharedChatSessionState; readonly drafts: ChatDrafts; readonly ids: Map<string, number>; readonly onSendReady?: (handler: ((text: string) => Promise<boolean>) | undefined) => void }) {
  const sessionId = state.sessionId
  const conversationId = ids.get(sessionId) ?? ids.size + 1
  ids.set(sessionId, conversationId)
  const stateRef = useRef(state)
  stateRef.current = state
  const [messages, setMessages] = useState<readonly SharedChatMessage[]>([])
  const [pendingUser, setPendingUser] = useState<string | undefined>()
  const [progress, setProgress] = useState<ViewSnapshot>()
  const [running, setRunning] = useState(false)
  const [error, setError] = useState<string>()
  const [models, setModels] = useState<readonly { readonly id: string; readonly name: string; readonly thinkingLevels?: readonly ModelThinkingLevel[] }[]>(state.models ?? [])
  const [modelId, setModelId] = useState(state.modelId ?? "")
  const [thinkingLevel, setThinkingLevel] = useState<ModelThinkingLevel>(state.thinkingLevel ?? "off")
  const [permissionMode, setPermissionMode] = useState<PermissionMode>("auto")

  useEffect(() => {
    let cancelled = false
    setMessages([])
    setPendingUser(undefined)
    setProgress(undefined)
    setError(undefined)
    setRunning(false)
    setPermissionMode("auto")
    if (sessionId.trim() === "") return
    const bridge = getAiBridge()
    const session = bridge?.session
    if (session === undefined) {
      setError("当前宿主未提供统一 AI Session 能力，请更新并重启 WorkPi 后重试。")
      return
    }
    const unsubscribe = session.subscribe?.(sessionId, event => {
      if (cancelled || event.sessionId !== sessionId) return
      if (event.type === "progress") setProgress(event.snapshot)
      stateRef.current.onEvent?.(event)
    })
    void (async () => {
      try {
        const history = await session.history(sessionId, 200)
        if (!cancelled) setMessages(history.messages.map(message => ({ role: message.role, content: message.content })))
      } catch (cause) {
        if (!cancelled) setError(errorMessage(cause))
      }
      try {
        const info = await session.get?.(sessionId)
        if (!cancelled && info !== undefined) {
          if (info.modelId !== undefined) setModelId(current => current !== "" ? current : info.modelId!)
          if (info.thinkingLevel !== undefined) setThinkingLevel(info.thinkingLevel)
          if (info.permissionMode !== undefined) setPermissionMode(info.permissionMode)
        }
      } catch { /* 会话信息读取失败不阻断历史加载。 */ }
      try {
        if (bridge?.models !== undefined) {
          const catalog = await bridge.models()
          if (!cancelled) {
            const levels = new Map(catalog.models.map(model => [model.id, model.thinkingLevels]))
            setModels(current => {
              const base = stateRef.current.models ?? catalog.models
              return base.map(model => ({
                ...model,
                thinkingLevels: model.thinkingLevels ?? levels.get(model.id) ?? current.find(item => item.id === model.id)?.thinkingLevels ?? [],
              }))
            })
            setModelId(current => current !== "" ? current : (stateRef.current.modelId ?? catalog.modelId ?? catalog.models[0]?.id ?? ""))
          }
        } else if (stateRef.current.models !== undefined) {
          setModels(stateRef.current.models)
        }
      } catch { /* 模型目录读取失败不阻断历史加载。 */ }
    })()
    return () => {
      cancelled = true
      unsubscribe?.()
    }
  }, [sessionId])

  useEffect(() => {
    if (state.models !== undefined) {
      setModels(current => state.models!.map(model => ({
        ...model,
        thinkingLevels: model.thinkingLevels ?? current.find(item => item.id === model.id)?.thinkingLevels ?? [],
      })))
    }
    if (state.modelId !== undefined) {
      setModelId(state.modelId)
      setError(undefined)
    }
    if (state.thinkingLevel !== undefined) setThinkingLevel(state.thinkingLevel)
  }, [state.models, state.modelId, state.thinkingLevel])

  const send = async (text: string): Promise<boolean> => {
    if (sessionId.trim() === "" || running || stateRef.current.disabled === true) return false
    const session = getAiBridge()?.session
    if (session === undefined) {
      const message = "当前宿主未提供统一 AI Session 能力，请更新并重启 WorkPi 后重试。"
      setError(message)
      stateRef.current.onError?.(message)
      return false
    }
    setError(undefined)
    setPendingUser(text)
    setRunning(true)
    setProgress(undefined)
    void (async () => {
      try {
        await stateRef.current.prepare?.(text)
        const result = await session.send({ sessionId, input: text, ...(modelId === "" ? {} : { modelId }) })
        try { await stateRef.current.onComplete?.(result) } catch (cause) {
          const message = errorMessage(cause)
          setError(message)
          stateRef.current.onError?.(message)
        }
        const history = await session.history(sessionId, 200).catch(() => undefined)
        if (history !== undefined) setMessages(history.messages.map(message => ({ role: message.role, content: message.content })))
        else setMessages(current => [...current, { role: "user", content: text }, { role: "assistant", content: result.output }])
        setPendingUser(undefined)
      } catch (cause) {
        const message = errorMessage(cause)
        setMessages(current => [...current, { role: "user", content: text }])
        setPendingUser(undefined)
        setError(message)
        stateRef.current.onError?.(message)
      } finally {
        setRunning(false)
        setProgress(undefined)
      }
    })()
    return true
  }

  const abort = (): void => { void getAiBridge()?.session?.abort(sessionId).catch(() => {}) }
  const changeModel = async (next: string): Promise<void> => {
    setError(undefined)
    setModelId(next)
    stateRef.current.onModelChange?.(next)
    const nextModel = models.find(model => model.id === next)
    const levels = nextModel?.thinkingLevels ?? []
    const nextThinking = levels.length === 0 || levels.includes(thinkingLevel)
      ? thinkingLevel
      : (levels.includes("off") ? "off" : (levels[0] ?? "off"))
    if (nextThinking !== thinkingLevel) {
      setThinkingLevel(nextThinking)
      stateRef.current.onThinkingChange?.(nextThinking)
    }
    try { await getAiBridge()?.session?.configure?.({ sessionId, modelId: next, thinkingLevel: nextThinking }) } catch { /* 切换失败时保留当前模型，发送仍可显式指定。 */ }
  }
  const changePermissionMode = async (next: PermissionMode): Promise<boolean> => {
    const previous = permissionMode
    setPermissionMode(next)
    setError(undefined)
    try {
      const info = await getAiBridge()?.session?.configure?.({ sessionId, permissionMode: next })
      const actual = typeof info === "object" && info !== null && "permissionMode" in info
        ? (info as { permissionMode?: PermissionMode }).permissionMode
        : undefined
      if (actual !== undefined) setPermissionMode(actual)
      return true
    } catch (cause) {
      setPermissionMode(previous)
      const message = errorMessage(cause)
      setError(message)
      stateRef.current.onError?.(message)
      return false
    }
  }
  const changeThinking = async (level: ModelThinkingLevel): Promise<boolean> => {
    setThinkingLevel(level)
    stateRef.current.onThinkingChange?.(level)
    try {
      await getAiBridge()?.session?.configure?.({ sessionId, thinkingLevel: level })
      return true
    } catch {
      return false
    }
  }
  const sendRef = useRef<(text: string) => Promise<boolean>>(async () => false)
  sendRef.current = send
  useEffect(() => {
    onSendReady?.(text => sendRef.current(text))
    return () => onSendReady?.(undefined)
  }, [onSendReady])

  const snapshot = useMemo(() => {
    const format = state.formatMessage
    const withPending = pendingUser !== undefined && !progressContainsUser(progress, pendingUser)
      ? [...messages, { role: "user" as const, content: pendingUser }]
      : messages
    const displayMessages = format === undefined ? withPending : withPending.map(message => ({
      role: message.role,
      content: format({ role: message.role, content: message.content }, { streaming: false }),
    }))
    const displayProgress = progress === undefined ? undefined : formatProgressSnapshot(progress, format)
    return buildSnapshot(displayMessages, displayProgress, conversationId)
  }, [messages, pendingUser, progress, conversationId, state.formatMessage])
  const slots = state.slots ?? []
  const entrySlots = slots.filter(slot => slot.placement.position === "after-entry")
  const beforeComposerSlots = slots.filter(slot => slot.placement.position === "before-composer")
  const afterComposerSlots = slots.filter(slot => slot.placement.position === "after-composer")
  return <div className="pi-embedded-chat">
    <MessageList snapshot={snapshot} running={running} tools={toolSlots(snapshot)} queued={[]} installations={undefined} installCandidateId={null} onOpenFile={NOOP} onCopyPath={NOOP} onEdited={NOOP} onRevert={async () => false} changes={NO_CHANGES} touchedPaths={[]} slots={entrySlots} />
    {beforeComposerSlots.map(slot => <SlotMount key={slot.id} slot={slot} />)}
    {error === undefined ? null : <p role="alert" className="pi-embedded-error">{error}</p>}
    <Composer conversationId={conversationId} drafts={drafts} disabled={state.disabled === true} running={running} modelOptions={modelOptionsOf(models)} modelId={modelId || undefined} thinkingLevel={thinkingLevel} modelDisabled={state.disabled === true || running} onModelChange={async id => { await changeModel(id); return true }} onThinkingChange={changeThinking} onSend={async text => await send(text)} onAbort={abort} allowImages={false} allowAbort allowThinking approval={{ mode: permissionMode, disabled: state.disabled === true || running, onChange: changePermissionMode }} maxLength={state.maxLength ?? RESOURCE_LIMITS.subapp.promptMaxChars} placeholder={state.placeholder ?? "告诉工作台你想做什么…"} />
    {afterComposerSlots.map(slot => <SlotMount key={slot.id} slot={slot} />)}
  </div>
}

function SharedChat({ state, drafts, ids, onSendReady }: { readonly state: SharedChatBinding; readonly drafts: ChatDrafts; readonly ids: Map<string, number>; readonly onSendReady?: (handler: ((text: string) => Promise<boolean>) | undefined) => void }) {
  return isSessionState(state)
    ? <SessionSharedChat state={state} drafts={drafts} ids={ids} onSendReady={onSendReady} />
    : <LegacySharedChat state={state} drafts={drafts} ids={ids} />
}

/** 主应用组件在子应用中独立渲染，v1 不调用 SDK，v2 直接绑定宿主统一 AI Session。 */
class PiSharedChat extends HTMLElement {
  private chatRoot: Root | undefined
  private readonly container: HTMLDivElement
  private readonly drafts = new ChatDrafts()
  private readonly ids = new Map<string, number>()
  private value: SharedChatBinding | undefined
  private sendHandler: ((text: string) => Promise<boolean>) | undefined

  constructor() {
    super()
    const shadow = this.attachShadow({ mode: "open" })
    const style = document.createElement("link")
    style.rel = "stylesheet"
    style.href = "/__pi_host/chat/v1/chat.css"
    shadow.append(style)
    this.container = document.createElement("div")
    this.container.className = "pi-embedded-root"
    shadow.append(this.container)
  }

  set state(value: SharedChatBinding) { this.value = value; this.renderChat() }
  async send(text: string): Promise<boolean> { return await this.sendHandler?.(text) ?? false }
  connectedCallback() { this.chatRoot ??= createRoot(this.container); this.renderChat() }
  disconnectedCallback() {
    queueMicrotask(() => {
      if (!this.isConnected) { this.sendHandler = undefined; this.chatRoot?.unmount(); this.chatRoot = undefined }
    })
  }
  private renderChat() {
    if (this.value !== undefined) this.chatRoot?.render(<SharedChat state={this.value} drafts={this.drafts} ids={this.ids} onSendReady={handler => { this.sendHandler = handler }} />)
  }
}

if (!customElements.get("pi-shared-chat")) customElements.define("pi-shared-chat", PiSharedChat)
