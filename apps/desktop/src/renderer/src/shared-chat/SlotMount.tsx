import { useEffect, useRef } from "react"

import type { SharedChatSlot } from "./slots.ts"

/** 将 SubApp 提供的节点挂入宿主容器；同 id 换新节点时只替换该插槽自己的节点。 */
export function SlotMount({ slot, className = "pi-agent-slot" }: { readonly slot: SharedChatSlot; readonly className?: string }) {
  const host = useRef<HTMLDivElement>(null)
  const element = slot.element

  useEffect(() => {
    const container = host.current
    if (container === null) return
    if (element.parentNode !== container) container.appendChild(element)
    return () => {
      if (element.parentNode === container) container.removeChild(element)
    }
  }, [element])

  return <div
    ref={host}
    className={className}
    data-slot-id={slot.id}
    {...(slot.label === undefined ? {} : { role: "group", "aria-label": slot.label })}
  />
}
