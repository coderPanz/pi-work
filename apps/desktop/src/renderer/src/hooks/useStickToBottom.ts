/**
 * 会话区的「贴着底部」行为：用户已经在底部就跟随新内容，往上翻了就一动不动，「回到最新」按钮负责回去。
 *
 * 为什么用 ResizeObserver 而不是「props 变了就滚」：流式文本是逐帧揭示的（推进在 StreamingMarkdown 内部），
 * 消息列表自己的 props ~100ms 才变一次；只有监听内容盒子高度，才能在每个新行落下时都跟上。
 *
 * 两条阈值（滞回）：离开底部只要超过 16px 就算走开，回到 64px 以内才重新跟随——
 * 避免贴着底部边缘时因为一行高度差在「跟随 / 不跟随」之间来回抖。
 */
import { useCallback, useEffect, useRef, useState } from "react"

const LEAVE_PX = 16
const ENTER_PX = 64

export type StickToBottom = {
  /** 滚动容器（`overflow-y-auto`）。 */
  readonly scroller: React.RefObject<HTMLDivElement | null>
  /** 会不断变高的内容盒子。 */
  readonly content: React.RefObject<HTMLDivElement | null>
  /** 此刻是否贴着底部；false 时显示「回到最新」。 */
  readonly stuck: boolean
  readonly onScroll: () => void
  /** 强制回到最新并恢复跟随：「回到最新」按钮、自己发消息、切会话都用它。 */
  readonly follow: () => void
}

export function useStickToBottom(resetKey: unknown): StickToBottom {
  const scroller = useRef<HTMLDivElement | null>(null)
  const content = useRef<HTMLDivElement | null>(null)
  const [stuck, setStuck] = useState(true)
  /** 滚动回调与 ResizeObserver 都要立刻读到，所以用 ref 镜像，不靠 state。 */
  const sticking = useRef(true)
  const pin = useCallback(() => {
    const el = scroller.current
    if (el === null) return
    el.scrollTop = el.scrollHeight
  }, [])

  const follow = useCallback(() => {
    sticking.current = true
    setStuck(true)
    pin()
  }, [pin])

  const onScroll = useCallback(() => {
    const el = scroller.current
    if (el === null) return
    const distance = el.scrollHeight - el.scrollTop - el.clientHeight
    const next = sticking.current ? distance <= LEAVE_PX : distance <= ENTER_PX
    sticking.current = next
    setStuck(current => (current === next ? current : next))
  }, [])

  // 用户仍处在底部时，任何内容高度变化（包括工具完成后归档、摘要文案变化）都要保持底部锚点。
  // 不能拿旧 scrollTop 判断用户是否移动：浏览器的滚动锚定会在局部重排时主动修正 scrollTop，
  // 这会被误判为用户滚动，进而留下一个突兀的跳位。用户意图由 onScroll / wheel 直接维护。
  useEffect(() => {
    const el = scroller.current
    const inner = content.current
    if (el === null || inner === null) return
    let contentHeight = inner.getBoundingClientRect().height
    let viewportHeight = el.clientHeight
    let frame = 0
    const pinAfterLayout = (): void => {
      if (frame !== 0) return
      frame = requestAnimationFrame(() => {
        frame = 0
        if (sticking.current) pin()
      })
    }
    const observer = new ResizeObserver(entries => {
      let contentChanged = false
      let viewportChanged = false
      for (const entry of entries) {
        if (entry.target === inner) {
          const next = entry.contentRect.height
          contentChanged ||= Math.abs(next - contentHeight) > 0.5
          contentHeight = next
          continue
        }
        if (entry.target === el) {
          const next = entry.contentRect.height
          viewportChanged ||= Math.abs(next - viewportHeight) > 0.5
          viewportHeight = next
        }
      }
      if (!contentChanged && !viewportChanged) return
      if (!sticking.current) return
      pinAfterLayout()
    })
    observer.observe(inner)
    // 窗口高度变化会改变可视区，同样需要重新贴底
    observer.observe(el)
    pin()
    return () => { observer.disconnect(); if (frame !== 0) cancelAnimationFrame(frame) }
  }, [pin])

  // 往上滚的意图立刻生效：不等下一帧被「贴回底部」，否则鼠标慢慢拖也会被拽回去
  useEffect(() => {
    const el = scroller.current
    if (el === null) return
    const onWheel = (event: WheelEvent): void => {
      if (event.deltaY >= 0 || el.scrollTop <= 0) return
      sticking.current = false
      setStuck(false)
    }
    el.addEventListener("wheel", onWheel, { passive: true })
    return () => el.removeEventListener("wheel", onWheel)
  }, [])

  // 换会话：重新贴底（滚动容器的 scrollTop 会被复用，不重置会停在上一个会话的位置）
  useEffect(() => {
    follow()
  }, [resetKey, follow])

  return { scroller, content, stuck, onScroll, follow }
}
