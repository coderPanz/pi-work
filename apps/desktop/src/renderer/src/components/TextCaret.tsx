import { useEffect, useRef, useState } from "react"
import type { RefObject } from "react"

type CaretBox = {
  readonly key: number
  readonly x: number
  readonly y: number
  readonly height: number
}

/** 镜像节点要复制的文字排版属性：换行和行高都跟着 textarea 的实测样式走，不写死。 */
const MIRROR_STYLES = [
  "fontFamily", "fontSize", "fontWeight", "fontStyle", "letterSpacing", "lineHeight", "textTransform", "textIndent",
  "paddingTop", "paddingRight", "paddingBottom", "paddingLeft", "whiteSpace", "overflowWrap", "wordBreak", "tabSize",
] as const

const kebab = (property: string): string => property.replace(/[A-Z]/g, letter => `-${letter.toLowerCase()}`)

/**
 * 输入区自绘插入光标：原生 caret 只能改颜色，调不了宽高也没有渐变。
 * 用镜像节点量出 caret 坐标后叠一条渐变光标，原生 caret 由样式隐藏。
 */
export function TextCaret({ target, value, disabled = false }: {
  readonly target: RefObject<HTMLTextAreaElement | null>
  readonly value: string
  readonly disabled?: boolean
}) {
  const mirror = useRef<HTMLDivElement>(null)
  const counter = useRef(0)
  const [box, setBox] = useState<CaretBox | undefined>(undefined)

  useEffect(() => {
    const input = target.current
    const mirrorElement = mirror.current
    if (input === null || mirrorElement === null) return
    const sync = () => {
      const start = input.selectionStart ?? 0
      const end = input.selectionEnd ?? start
      // Shadow DOM 中 document.activeElement 指向宿主元素，需要读取所在根节点的 activeElement。
      const root = input.getRootNode()
      const activeElement = root instanceof ShadowRoot ? root.activeElement : document.activeElement
      // 未聚焦、禁用或框选了文字时用原生选区表现，不叠自绘光标。
      if (disabled || activeElement !== input || start !== end) {
        setBox(undefined)
        return
      }
      const style = getComputedStyle(input)
      mirrorElement.style.width = `${input.clientWidth}px`
      for (const property of MIRROR_STYLES) mirrorElement.style.setProperty(kebab(property), style[property])
      mirrorElement.textContent = input.value.slice(0, start)
      const marker = document.createElement("span")
      marker.textContent = input.value.slice(start) || "\u200b"
      mirrorElement.append(marker)
      const fragment = marker.getClientRects()[0]
      if (fragment === undefined) {
        setBox(undefined)
        return
      }
      const mirrorTop = mirrorElement.getBoundingClientRect().top
      const lineHeight = Number.parseFloat(style.lineHeight)
      // 光标比行高略矮一点（约 84%），比原生 caret 高而不压到上下行。
      const height = Math.round((Number.isFinite(lineHeight) && lineHeight > 0 ? lineHeight : fragment.height) * 0.84)
      // 片段的矩形是字身框，垂直居中到行高里才和文字对齐。
      const x = Math.round(fragment.left - mirrorElement.getBoundingClientRect().left)
      const y = Math.round(fragment.top - mirrorTop + fragment.height / 2 - height / 2 - input.scrollTop)
      setBox(current => current !== undefined && current.x === x && current.y === y && current.height === height
        ? current
        : { key: counter.current += 1, x, y, height })
    }
    sync()
    document.addEventListener("selectionchange", sync)
    input.addEventListener("input", sync)
    input.addEventListener("scroll", sync)
    input.addEventListener("focus", sync)
    input.addEventListener("blur", sync)
    input.addEventListener("compositionupdate", sync)
    input.addEventListener("compositionend", sync)
    input.addEventListener("keyup", sync)
    input.addEventListener("click", sync)
    input.addEventListener("select", sync)
    window.addEventListener("resize", sync)
    return () => {
      document.removeEventListener("selectionchange", sync)
      input.removeEventListener("input", sync)
      input.removeEventListener("scroll", sync)
      input.removeEventListener("focus", sync)
      input.removeEventListener("blur", sync)
      input.removeEventListener("compositionupdate", sync)
      input.removeEventListener("compositionend", sync)
      input.removeEventListener("keyup", sync)
      input.removeEventListener("click", sync)
      input.removeEventListener("select", sync)
      window.removeEventListener("resize", sync)
    }
  }, [target, disabled, value])

  return <>
    <div ref={mirror} className="pi-caret-mirror" aria-hidden="true" />
    {box === undefined ? null : <span key={box.key} className="pi-caret" aria-hidden="true" style={{ transform: `translate(${box.x}px, ${box.y}px)`, height: `${box.height}px` }} />}
  </>
}
