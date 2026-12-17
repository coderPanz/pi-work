import { useCallback, useEffect, useRef, useState, type PointerEvent } from "react"
import type { BrowserState } from "@pi/shared-types"

import { Icon } from "./Icon.tsx"

export function BrowserPanel(props: {
  readonly state: BrowserState
  readonly suspended: boolean
  readonly onNewTab: () => void
  readonly onSelectTab: (tabId: string) => void
  readonly onCloseTab: (tabId: string) => void
  readonly onNavigate: (url: string) => void
  readonly onAction: (action: "back" | "forward" | "reload") => void
  readonly onClose: () => void
  readonly onBounds: (bounds: { x: number; y: number; width: number; height: number } | null) => void
}) {
  const panel = useRef<HTMLElement>(null)
  const body = useRef<HTMLDivElement>(null)
  const [address, setAddress] = useState(props.state.url)
  const [editing, setEditing] = useState(false)
  const [width, setWidth] = useState<number>()
  const resize = useRef<{ pointerId: number; startX: number; startWidth: number } | undefined>(undefined)
  const constrainWidth = useCallback((value: number): number => {
    const available = panel.current?.parentElement?.getBoundingClientRect().width ?? window.innerWidth
    const minimum = Math.min(360, Math.max(280, available - 360))
    const maximum = Math.max(minimum, Math.min(1080, available - 420))
    return Math.round(Math.min(maximum, Math.max(minimum, value)))
  }, [])
  const panelWidth = width ?? Math.round(panel.current?.getBoundingClientRect().width ?? window.innerWidth / 2)
  useEffect(() => { if (!editing) setAddress(props.state.url) }, [editing, props.state.url])
  const hasUrl = props.state.url !== ""
  useEffect(() => {
    const element = body.current
    if (element === null || props.suspended || !hasUrl) { props.onBounds(null); return }
    const update = (): void => {
      const rect = element.getBoundingClientRect()
      props.onBounds({ x: rect.x, y: rect.y, width: rect.width, height: rect.height })
    }
    const observer = new ResizeObserver(update)
    observer.observe(element)
    window.addEventListener("resize", update)
    update()
    return () => { observer.disconnect(); window.removeEventListener("resize", update); props.onBounds(null) }
  }, [props.onBounds, hasUrl, props.suspended])

  const stopResize = useCallback((): void => {
    resize.current = undefined
    document.body.classList.remove("pi-browser-resizing")
  }, [])
  useEffect(() => () => stopResize(), [stopResize])
  const startResize = (event: PointerEvent<HTMLDivElement>): void => {
    if (event.button !== 0) return
    event.preventDefault()
    resize.current = { pointerId: event.pointerId, startX: event.clientX, startWidth: panel.current?.getBoundingClientRect().width ?? panelWidth }
    document.body.classList.add("pi-browser-resizing")
    const move = (moveEvent: globalThis.PointerEvent): void => {
      const active = resize.current
      if (active === undefined || active.pointerId !== moveEvent.pointerId) return
      setWidth(constrainWidth(active.startWidth + active.startX - moveEvent.clientX))
    }
    const end = (endEvent: globalThis.PointerEvent): void => {
      if (resize.current?.pointerId !== endEvent.pointerId) return
      window.removeEventListener("pointermove", move)
      window.removeEventListener("pointerup", end)
      window.removeEventListener("pointercancel", end)
      stopResize()
    }
    window.addEventListener("pointermove", move)
    window.addEventListener("pointerup", end)
    window.addEventListener("pointercancel", end)
  }
  const resizeByKeyboard = (event: React.KeyboardEvent<HTMLDivElement>): void => {
    const delta = event.key === "ArrowLeft" ? 24 : event.key === "ArrowRight" ? -24 : 0
    if (delta === 0) return
    event.preventDefault()
    setWidth(constrainWidth(panelWidth + delta * (event.shiftKey ? 4 : 1)))
  }

  return (
    <aside ref={panel} aria-label="内置浏览器" className="relative flex min-h-0 min-w-0 basis-1/2 flex-col gap-2.5 border-l border-divider bg-subtle p-3" style={width === undefined ? undefined : { flex: `0 0 ${width}px` }}>
      <div
        role="separator"
        aria-label="调整浏览器宽度"
        aria-orientation="vertical"
        aria-valuemin={280}
        aria-valuemax={1080}
        aria-valuenow={panelWidth}
        tabIndex={0}
        className="pi-browser-resizer"
        onPointerDown={startResize}
        onKeyDown={resizeByKeyboard}
      />
      <div className="flex h-11 shrink-0 items-center gap-1 overflow-x-auto rounded-xl border border-divider bg-toolbar p-1.5" role="tablist" aria-label="浏览器标签页">
        {props.state.tabs.map(tab => {
          const active = tab.id === props.state.activeTabId
          const label = tab.title || tab.url || "新标签页"
          return <div key={tab.id} className={`flex h-8 min-w-0 max-w-44 shrink-0 items-center rounded-lg border transition-colors ${active ? "border-control-border bg-canvas text-primary shadow-sm" : "border-transparent text-secondary hover:bg-hover"}`}>
            <button type="button" role="tab" aria-selected={active} title={label} className="min-w-0 flex-1 truncate px-2.5 text-left text-[12px] font-medium" onClick={() => props.onSelectTab(tab.id)}>{tab.loading ? "正在加载…" : label}</button>
            <button type="button" aria-label={`关闭 ${label}`} className="mr-1 flex size-6 shrink-0 items-center justify-center rounded-md text-tertiary hover:bg-hover hover:text-primary" onClick={event => { event.stopPropagation(); props.onCloseTab(tab.id) }}><Icon name="close" className="size-3" /></button>
          </div>
        })}
        <span className="mx-0.5 h-5 w-px shrink-0 bg-divider" aria-hidden="true" />
        <button type="button" aria-label="新建标签页" data-tooltip="新建标签页" className="flex size-8 shrink-0 items-center justify-center rounded-lg text-secondary hover:bg-hover hover:text-primary" onClick={() => props.onNewTab()}><Icon name="plus" className="size-4" /></button>
      </div>
      <div className="flex h-12 shrink-0 items-center gap-1 rounded-xl border border-divider bg-toolbar px-2">
        <button aria-label="后退" data-tooltip="后退" disabled={!props.state.canGoBack} onClick={() => props.onAction("back")} className="flex size-8 shrink-0 items-center justify-center rounded-lg text-secondary hover:bg-hover"><Icon name="chevron" className="size-4 rotate-180" /></button>
        <button aria-label="前进" data-tooltip="前进" disabled={!props.state.canGoForward} onClick={() => props.onAction("forward")} className="flex size-8 shrink-0 items-center justify-center rounded-lg text-secondary hover:bg-hover"><Icon name="chevron" className="size-4" /></button>
        <button aria-label="刷新" data-tooltip="刷新" onClick={() => props.onAction("reload")} className="flex size-8 shrink-0 items-center justify-center rounded-lg text-secondary hover:bg-hover"><Icon name="refresh" className={`size-3.5 ${props.state.loading ? "animate-spin" : ""}`} /></button>
        <form className="min-w-0 flex-1" onSubmit={event => { event.preventDefault(); props.onNavigate(address); setEditing(false) }}>
          <input aria-label="网址" placeholder="输入网址" value={address} onChange={event => { setEditing(true); setAddress(event.target.value) }} onBlur={() => setEditing(false)} className="pi-field pi-field--compact" />
        </form>
        <button aria-label="关闭浏览器" data-tooltip="关闭浏览器" onClick={props.onClose} className="flex size-8 shrink-0 items-center justify-center rounded-lg text-secondary hover:bg-hover"><Icon name="close" className="size-3.5" /></button>
      </div>
      {props.state.error === undefined ? null : <p role="alert" className="shrink-0 rounded-lg border border-danger/20 bg-danger-soft px-3 py-2 text-[12px] text-danger">{props.state.error}</p>}
      <div ref={body} className="flex min-h-0 flex-1 items-center justify-center overflow-hidden rounded-2xl border border-divider bg-canvas text-[13px] text-tertiary shadow-sm">
        {props.state.url === "" ? "输入网址，或点击对话中的链接" : null}
      </div>
    </aside>
  )
}
