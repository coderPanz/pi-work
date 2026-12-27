import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from "react"
import type { KeyboardEvent, PointerEvent } from "react"
import type { ModelSettingsView, ModelThinkingLevel } from "@pi/shared-types"

import { Icon } from "./Icon.tsx"

const LEVEL_LABELS: Record<ModelThinkingLevel, string> = {
  off: "快速响应",
  minimal: "简单想想",
  low: "略作思考",
  medium: "认真推敲",
  high: "深度分析",
  xhigh: "全力思考",
  max: "充分推演",
}

export type ModelPickerProps = {
  readonly models: ModelSettingsView["models"]
  readonly modelId: string | undefined
  readonly thinkingLevel: ModelThinkingLevel
  readonly disabled: boolean
  readonly onModelChange: (modelId: string) => Promise<boolean>
  readonly onThinkingChange: (level: ModelThinkingLevel) => Promise<boolean>
  readonly allowThinking?: boolean
  readonly label?: string
}

type PickerPlacement = {
  readonly above: boolean
  readonly maxHeight: number
  readonly detailSide: "left" | "right"
  readonly detailWidth: number
}

const DETAIL_MIN_WIDTH = 180
const DETAIL_MAX_WIDTH = 300
const SEGMENT_PADDING = 3

type SegmentPress = {
  readonly startX: number
  /** 按下点到该档位中心的偏移：拖动时滑块保持这个抓取偏移，不瞬跳到指针。 */
  readonly offset: number
  readonly trackLeft: number
  readonly trackWidth: number
  readonly width: number
}

type SegmentDrag = {
  readonly press: SegmentPress
  readonly x: number
}

/**
 * 模型切换器：胶囊触发器 + 模型列表浮层；悬浮（或键盘移到）某个模型行时在旁弹出二级浮窗，
 * 在浮窗里调节思考强度。选强度时若不是当前模型，先切模型再应用强度——思考强度按会话存，不按模型存。
 */
export function ModelPicker({ models, modelId, thinkingLevel, disabled, onModelChange, onThinkingChange, allowThinking = true, label = "选择模型与思考强度" }: ModelPickerProps) {
  const [open, setOpen] = useState(false)
  const [pending, setPending] = useState(false)
  const [query, setQuery] = useState("")
  const [activeId, setActiveId] = useState("")
  const [hoverId, setHoverId] = useState<string | undefined>(undefined)
  // 在二级浮窗里操作过后浮窗钉住：不跟鼠标离开而收起，点浮窗外再关。
  const [pinnedId, setPinnedId] = useState<string | undefined>(undefined)
  // 拖动分段控件时的临时档位：松手才提交，提交完成前先用它显示选中态。
  const [dragLevel, setDragLevel] = useState<ModelThinkingLevel | undefined>(undefined)
  // 选中滑块（白色胶囊）的落点：点选时过渡到档位中心，拖动时按指针横坐标连续跟随。
  const [thumb, setThumb] = useState<{ readonly left: number; readonly width: number } | undefined>(undefined)
  const [segmentDrag, setSegmentDrag] = useState<SegmentDrag | undefined>(undefined)
  const [detailPosition, setDetailPosition] = useState({ top: 0, left: 0 })
  const [placement, setPlacement] = useState<PickerPlacement>({ above: true, maxHeight: 420, detailSide: "left", detailWidth: DETAIL_MAX_WIDTH })
  const root = useRef<HTMLDivElement>(null)
  const trigger = useRef<HTMLButtonElement>(null)
  const panel = useRef<HTMLDivElement>(null)
  const detail = useRef<HTMLDivElement>(null)
  const rows = useRef(new Map<string, HTMLDivElement>())
  const segments = useRef<HTMLDivElement>(null)
  const segmentButtons = useRef(new Map<ModelThinkingLevel, HTMLButtonElement>())
  const dragging = useRef(false)
  const dragMode = useRef(false)
  const press = useRef<SegmentPress | undefined>(undefined)
  const search = useRef<HTMLInputElement>(null)
  const detailTimer = useRef<number | undefined>(undefined)
  const saving = useRef(false)
  const listId = useId().replaceAll(":", "")
  const model = models.find(item => item.id === modelId)
  const filtered = useMemo(() => {
    const keyword = query.trim().toLocaleLowerCase()
    return keyword === "" ? models : models.filter(item => item.name.toLocaleLowerCase().includes(keyword) || item.id.toLocaleLowerCase().includes(keyword))
  }, [models, query])
  const active = filtered.find(item => item.id === activeId)
  const previewId = pinnedId ?? hoverId ?? (activeId === "" ? undefined : activeId)
  const preview = previewId === undefined ? undefined : models.find(item => item.id === previewId)
  const previewLevels = preview?.thinkingLevels ?? []
  // 非当前模型只把双方都支持的档位标成当前值；切过去后后端还会按新模型夹取。
  const previewLevel = preview === undefined ? undefined : preview.id === modelId ? thinkingLevel : previewLevels.includes(thinkingLevel) ? thinkingLevel : undefined
  const shownLevel = dragLevel ?? previewLevel

  const cancelDetailClose = () => {
    if (detailTimer.current === undefined) return
    window.clearTimeout(detailTimer.current)
    detailTimer.current = undefined
  }
  // 鼠标从列表行移到二级浮窗要穿过一条缝，留一点宽限再收起。
  const scheduleDetailClose = () => {
    cancelDetailClose()
    detailTimer.current = window.setTimeout(() => {
      detailTimer.current = undefined
      setHoverId(undefined)
    }, 160)
  }
  const close = (restoreFocus: boolean) => {
    cancelDetailClose()
    setOpen(false)
    setHoverId(undefined)
    setActiveId("")
    setPinnedId(undefined)
    setDragLevel(undefined)
    setSegmentDrag(undefined)
    setThumb(undefined)
    dragging.current = false
    dragMode.current = false
    press.current = undefined
    if (restoreFocus) trigger.current?.focus()
  }
  const measurePlacement = () => {
    const rect = trigger.current?.getBoundingClientRect()
    if (rect === undefined) return
    const above = rect.top - 12
    const below = window.innerHeight - rect.bottom - 12
    const useAbove = above >= below
    const panelWidth = Math.min(320, window.innerWidth - 48)
    const spaceLeft = rect.right - panelWidth - 16
    const spaceRight = window.innerWidth - rect.right - 16
    const detailSide: PickerPlacement["detailSide"] = spaceRight >= DETAIL_MAX_WIDTH
      ? "right"
      : spaceLeft >= DETAIL_MAX_WIDTH
        ? "left"
        : spaceRight > spaceLeft ? "right" : "left"
    const sideSpace = detailSide === "right" ? spaceRight : spaceLeft
    setPlacement({
      above: useAbove,
      maxHeight: Math.max(160, Math.min(420, useAbove ? above : below)),
      detailSide,
      detailWidth: Math.min(DETAIL_MAX_WIDTH, Math.max(DETAIL_MIN_WIDTH, sideSpace)),
    })
  }
  const chooseModel = (next: string) => {
    if (saving.current) return
    if (next === modelId) { close(true); return }
    saving.current = true
    setPending(true)
    close(true)
    void onModelChange(next).finally(() => { saving.current = false; setPending(false) })
  }
  const applyThinking = (level: ModelThinkingLevel) => {
    if (preview === undefined) { setDragLevel(undefined); return }
    if (saving.current) return
    const switching = preview.id !== modelId
    if (!switching && level === thinkingLevel) { setDragLevel(undefined); return }
    saving.current = true
    setPending(true)
    setPinnedId(preview.id)
    setDragLevel(level)
    void (async () => {
      try {
        if (switching) {
          const switched = await onModelChange(preview.id)
          if (!switched) { setDragLevel(undefined); return }
          // 切过去后思考强度没变：乐观态直接交还给 props。
          if (level === thinkingLevel) setDragLevel(undefined)
        }
        if (level !== thinkingLevel) {
          // 应用后二级浮窗留在原处，用户点浮窗外面才收起。
          const saved = await onThinkingChange(level)
          if (!saved) setDragLevel(undefined)
        }
      } finally {
        saving.current = false
        setPending(false)
      }
    })()
  }
  // 分段控件：点击时滑块过渡到目标档位，按住拖动时滑块按指针横坐标线性跟随，松手再吸附到位。
  const levelAt = (clientX: number): ModelThinkingLevel | undefined => {
    let nearest: { readonly level: ModelThinkingLevel; readonly distance: number } | undefined
    for (const [level, button] of segmentButtons.current) {
      const rect = button.getBoundingClientRect()
      const distance = clientX < rect.left ? rect.left - clientX : clientX > rect.right ? clientX - rect.right : 0
      if (nearest === undefined || distance < nearest.distance) nearest = { level, distance }
    }
    return nearest?.level
  }
  const dragLeft = (press: SegmentPress, clientX: number): number => {
    const left = clientX - press.offset - press.trackLeft - press.width / 2
    return Math.min(Math.max(left, SEGMENT_PADDING), Math.max(SEGMENT_PADDING, press.trackWidth - SEGMENT_PADDING - press.width))
  }
  const onSegmentsPointerDown = (event: PointerEvent<HTMLDivElement>) => {
    if (disabled || pending || preview === undefined || previewLevels.length < 2 || event.button !== 0) return
    const level = levelAt(event.clientX)
    const trackRect = event.currentTarget.getBoundingClientRect()
    const button = level === undefined ? undefined : segmentButtons.current.get(level)
    if (button === undefined || trackRect.width <= 0) return
    const buttonRect = button.getBoundingClientRect()
    // 防止拖动时选中文字；键盘焦点留在搜索框，分段自身走 radiogroup 的箭头键。
    event.preventDefault()
    event.currentTarget.setPointerCapture(event.pointerId)
    dragging.current = true
    dragMode.current = false
    press.current = {
      startX: event.clientX,
      offset: event.clientX - (buttonRect.left + buttonRect.width / 2),
      trackLeft: trackRect.left,
      trackWidth: trackRect.width,
      width: buttonRect.width,
    }
  }
  const onSegmentsPointerMove = (event: PointerEvent<HTMLDivElement>) => {
    const pressGeometry = press.current
    if (!dragging.current || pressGeometry === undefined) return
    // 先按下未移动时保持原样（等松手按点击处理），移动超过阈值才进入拖动跟随。
    if (!dragMode.current) {
      if (Math.abs(event.clientX - pressGeometry.startX) < 3) return
      dragMode.current = true
      if (preview !== undefined) setPinnedId(preview.id)
    }
    setSegmentDrag({ press: pressGeometry, x: event.clientX })
    const level = levelAt(event.clientX - pressGeometry.offset)
    if (level !== undefined) setDragLevel(level)
  }
  const onSegmentsPointerUp = (event: PointerEvent<HTMLDivElement>) => {
    if (!dragging.current) return
    dragging.current = false
    if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId)
    const pressGeometry = press.current
    press.current = undefined
    const wasDrag = dragMode.current
    dragMode.current = false
    // 拖动松手：先把滑块留在松手位置，再由过渡滑到选中档位，不会闪回旧档位。
    if (wasDrag && pressGeometry !== undefined) {
      setThumb({ left: dragLeft(pressGeometry, event.clientX), width: pressGeometry.width })
    }
    setSegmentDrag(undefined)
    const level = levelAt(event.clientX - (wasDrag && pressGeometry !== undefined ? pressGeometry.offset : 0)) ?? dragLevel
    if (level === undefined) { setDragLevel(undefined); return }
    applyThinking(level)
  }
  const onSegmentsPointerCancel = () => {
    dragging.current = false
    dragMode.current = false
    press.current = undefined
    setSegmentDrag(undefined)
    setDragLevel(undefined)
  }
  const onSegmentKeyDown = (event: KeyboardEvent<HTMLButtonElement>, level: ModelThinkingLevel) => {
    if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return
    event.preventDefault()
    const index = previewLevels.indexOf(level)
    if (index < 0 || previewLevels.length < 2) return
    const next = previewLevels[(index + (event.key === "ArrowRight" ? 1 : -1) + previewLevels.length) % previewLevels.length]
    if (next === undefined) return
    applyThinking(next)
    segmentButtons.current.get(next)?.focus()
  }

  useEffect(() => {
    // 自己正在提交思考强度/切模型时父级会短暂置 disabled，不能把浮层关掉。
    if (!disabled || saving.current) return
    cancelDetailClose()
    setOpen(false)
    setHoverId(undefined)
    setActiveId("")
    setPinnedId(undefined)
    setDragLevel(undefined)
    setSegmentDrag(undefined)
    setThumb(undefined)
    dragging.current = false
    dragMode.current = false
    press.current = undefined
  }, [disabled, pending])

  useEffect(() => {
    if (open) return
    setQuery("")
    setHoverId(undefined)
    setActiveId("")
    setPinnedId(undefined)
    setDragLevel(undefined)
    setSegmentDrag(undefined)
    setThumb(undefined)
    dragging.current = false
    dragMode.current = false
    press.current = undefined
    setDetailPosition({ top: 0, left: 0 })
  }, [open])

  // 底层选中档位跟上后，乐观选中态交还给 props；预览换模型则直接丢弃。
  useEffect(() => {
    setDragLevel(current => current === undefined || current !== thinkingLevel ? current : undefined)
  }, [thinkingLevel])
  useEffect(() => {
    setDragLevel(undefined)
  }, [previewId])

  useEffect(() => {
    if (!open) return
    measurePlacement()
    // 浮层限高后搜索框可能在折下，聚焦时不再滚面板，否则滚动监听会误判成页面滚动把它收掉。
    search.current?.focus({ preventScroll: true })
  }, [open])

  useEffect(() => {
    if (!open) return
    const closeOutside = (event: globalThis.PointerEvent) => {
      const element = root.current
      if (element === null) return
      const path = event.composedPath()
      if (!path.includes(element)) { setOpen(false); return }
      // 点二级浮窗之外的区域（哪怕还在主面板里）就收起二级浮窗。
      const detailElement = detail.current
      if (detailElement !== null && !path.includes(detailElement)) {
        setPinnedId(undefined)
        setHoverId(undefined)
        setActiveId("")
        setDragLevel(undefined)
      }
    }
    // 浮层挂在输入区上方，页面滚动或改窗口尺寸时收起；浮层自己的滚动不算。
    const closeViewport = (event: Event) => {
      if (event.target instanceof Node && root.current?.contains(event.target) === true) return
      setOpen(false)
    }
    document.addEventListener("pointerdown", closeOutside, true)
    window.addEventListener("scroll", closeViewport, true)
    window.addEventListener("resize", closeViewport)
    return () => {
      document.removeEventListener("pointerdown", closeOutside, true)
      window.removeEventListener("scroll", closeViewport, true)
      window.removeEventListener("resize", closeViewport)
    }
  }, [open])

  useEffect(() => () => cancelDetailClose(), [])

  // 键盘换行时把活动行滚进可视区；悬浮行本来就在指针下，不去动滚动位置。
  useLayoutEffect(() => {
    if (!open || activeId === "") return
    rows.current.get(activeId)?.scrollIntoView({ block: "nearest" })
  }, [open, activeId])

  // 二级浮窗贴着当前预览行：悬停或键盘换行后量一次行位置，别让它和行错位。
  useLayoutEffect(() => {
    if (!open || previewId === undefined) return
    const row = rows.current.get(previewId)
    const panelRect = panel.current?.getBoundingClientRect()
    if (row === undefined || panelRect === undefined) return
    const rowRect = row.getBoundingClientRect()
    const left = placement.detailSide === "right"
      ? panelRect.right + 8
      : panelRect.left - placement.detailWidth - 8
    setDetailPosition({ top: rowRect.top, left })
  }, [open, previewId, query, placement.detailSide, placement.detailWidth])

  // 选中档位确定后量一次按钮位置作为滑块落点；拖动中交给指针连续计算。
  useLayoutEffect(() => {
    if (!open || segmentDrag !== undefined) return
    const track = segments.current
    const button = shownLevel === undefined ? undefined : segmentButtons.current.get(shownLevel)
    if (track === null || button === undefined) { setThumb(undefined); return }
    const trackRect = track.getBoundingClientRect()
    const rect = button.getBoundingClientRect()
    if (rect.width <= 0) return
    const next = { left: rect.left - trackRect.left, width: rect.width }
    setThumb(current => current !== undefined && Math.abs(current.left - next.left) < 0.5 && Math.abs(current.width - next.width) < 0.5 ? current : next)
  }, [open, segmentDrag, shownLevel, previewLevels.length, previewId, detailPosition, placement])

  // 二级浮窗使用 top layer，避免被 SubApp 弹窗的 overflow: hidden 裁切。
  useLayoutEffect(() => {
    const element = detail.current
    if (!open || preview === undefined || !allowThinking) return
    if (element === null) return
    if (typeof element.showPopover === "function" && !element.matches(":popover-open")) element.showPopover()
    const overflow = element.getBoundingClientRect().bottom - (window.innerHeight - 8)
    if (overflow > 0) setDetailPosition(current => ({ ...current, top: Math.max(0, current.top - overflow) }))
    return () => {
      if (typeof element.hidePopover === "function" && element.matches(":popover-open")) element.hidePopover()
    }
  }, [open, preview?.id, allowThinking, detailPosition, placement])

  const onSearchKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); close(true); return }
    if (event.key === "Tab") { setOpen(false); return }
    if (filtered.length === 0) return
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault()
      const currentIndex = filtered.findIndex(item => item.id === active?.id)
      const next = currentIndex < 0
        ? (event.key === "ArrowDown" ? 0 : filtered.length - 1)
        : (currentIndex + (event.key === "ArrowDown" ? 1 : -1) + filtered.length) % filtered.length
      setHoverId(undefined)
      setActiveId(filtered[next]!.id)
      return
    }
    const target = active ?? filtered[0]
    if (event.key === "Enter" && !event.nativeEvent.isComposing && target !== undefined) {
      event.preventDefault()
      chooseModel(target.id)
    }
  }

  const thumbBox = segmentDrag === undefined ? thumb : { left: dragLeft(segmentDrag.press, segmentDrag.x), width: segmentDrag.press.width }

  return <div ref={root} className="pi-model-picker relative shrink-0" onKeyDown={event => {
    if (event.key === "Escape" && open) { event.preventDefault(); event.stopPropagation(); close(true) }
  }}>
    {open ? <div className={`pi-model-picker-pop ${placement.above ? "" : "is-below"}`}>
      <div ref={panel} className="pi-model-picker-panel" style={{ maxHeight: `${placement.maxHeight}px` }} role="group" aria-label="模型与思考强度">
        <span className="pi-model-picker-heading">指定模型</span>
        <label className="pi-model-picker-search">
          <Icon name="search" className="size-3.5" />
          <input
            ref={search}
            role="combobox"
            aria-label="搜索当前会话模型"
            aria-expanded
            aria-autocomplete="list"
            aria-controls={listId}
            aria-activedescendant={active === undefined ? undefined : `${listId}-option-${filtered.indexOf(active)}`}
            value={query}
            placeholder="搜索模型…"
            onChange={event => { setQuery(event.target.value); setActiveId(""); setHoverId(undefined) }}
            onKeyDown={onSearchKeyDown}
          />
        </label>
        <div id={listId} role="listbox" aria-label="当前会话模型" className="pi-model-picker-rows">
          {filtered.length === 0 ? <p className="pi-model-picker-note">没有匹配的模型</p> : filtered.map((item, index) => {
            const selected = item.id === modelId
            return <div
              key={item.id}
              id={`${listId}-option-${index}`}
              ref={element => { if (element === null) rows.current.delete(item.id); else rows.current.set(item.id, element) }}
              role="option"
              aria-selected={selected}
              className={`pi-model-picker-row ${previewId === item.id ? "is-active" : ""} ${selected ? "is-selected" : ""}`}
              onMouseEnter={() => { cancelDetailClose(); setActiveId(""); setHoverId(item.id) }}
              onMouseLeave={scheduleDetailClose}
              onMouseDown={event => event.preventDefault()}
              onClick={() => chooseModel(item.id)}
            >
              <Icon name="model" className="pi-model-picker-row-icon size-4" />
              <span className="pi-model-picker-row-label">{item.name}</span>
              {selected ? <Icon name="check" className="pi-model-picker-row-check size-4" /> : null}
            </div>
          })}
        </div>
      </div>
      {allowThinking && preview !== undefined ? <div
        ref={detail}
        popover="manual"
        className={`pi-model-picker-detail is-${placement.detailSide}`}
        style={{ top: `${detailPosition.top}px`, left: `${detailPosition.left}px`, width: `${placement.detailWidth}px` }}
        role="group"
        aria-label="思考强度"
        onMouseEnter={cancelDetailClose}
        onMouseLeave={pinnedId === undefined ? scheduleDetailClose : undefined}
      >
        <p className="pi-model-picker-detail-name">{preview.name}</p>
        {preview.id === preview.name ? null : <p className="pi-model-picker-detail-id">{preview.id}</p>}
        <div className="pi-model-picker-detail-section">
          <span className="pi-model-picker-detail-label">思考强度</span>
          {previewLevels.length > 1 ? <div
            ref={segments}
            className="pi-model-picker-segments"
            role="radiogroup"
            aria-label="思考强度"
            onPointerDown={onSegmentsPointerDown}
            onPointerMove={onSegmentsPointerMove}
            onPointerUp={onSegmentsPointerUp}
            onPointerCancel={onSegmentsPointerCancel}
          >
            {thumbBox === undefined ? null : <span
              aria-hidden="true"
              className={`pi-model-picker-thumb ${segmentDrag === undefined ? "" : "is-dragging"}`}
              style={{ left: `${thumbBox.left}px`, width: `${thumbBox.width}px` }}
            />}
            {previewLevels.map((level, index) => {
              const selected = level === shownLevel
              const focusable = selected || (previewLevel === undefined && index === 0)
              return <button
                key={level}
                ref={element => { if (element === null) segmentButtons.current.delete(level); else segmentButtons.current.set(level, element) }}
                type="button"
                role="radio"
                aria-checked={selected}
                data-level={level}
                disabled={disabled && !pending}
                tabIndex={focusable ? 0 : -1}
                className={`pi-model-picker-segment ${selected ? "is-selected" : ""}`}
                onClick={event => { if (event.detail === 0) applyThinking(level) }}
                onKeyDown={event => onSegmentKeyDown(event, level)}
              >{LEVEL_LABELS[level]}</button>
            })}
          </div> : <p className="pi-model-picker-note">此模型不支持调节思考强度。</p>}
        </div>
      </div> : null}
    </div> : null}
    <button ref={trigger} type="button" aria-label={label} aria-expanded={open} disabled={models.length === 0 || (disabled && !pending)} onClick={() => {
      if (open) { close(false); return }
      setQuery("")
      setActiveId("")
      setHoverId(undefined)
      setPinnedId(undefined)
      measurePlacement()
      setOpen(true)
    }} className="flex max-w-48 min-w-0 items-center gap-1.5 rounded-full px-3 py-2 text-[12px] text-primary hover:bg-subtle disabled:opacity-50" data-tooltip={label}>
      <span className="min-w-0 truncate font-medium">{model?.name ?? modelId ?? "未配置模型"}</span>
      {allowThinking ? <span className="shrink-0 font-medium text-tertiary">{LEVEL_LABELS[thinkingLevel]}</span> : null}
      <Icon name="chevron" className={`size-3.5 shrink-0 text-tertiary transition-transform ${open ? "-rotate-90" : "rotate-90"}`} />
    </button>
  </div>
}
