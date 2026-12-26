import { useId } from "react"

export type WelcomeVariant = "default" | "subapp"

/** 问候按时段变化；不猜称呼，也不假装认识用户。 */
function dayGreeting(hour: number): string {
  if (hour >= 5 && hour < 11) return "上午好"
  if (hour >= 11 && hour < 13) return "中午好"
  if (hour >= 13 && hour < 18) return "下午好"
  if (hour >= 18 && hour < 23) return "晚上好"
  return "夜深了"
}

/** 空会话问候放在输入区正上方，与输入区左边界对齐；创建应用沿用专属引导。 */
export function WelcomeGreeting({ variant = "default", loading = false }: { readonly variant?: WelcomeVariant; readonly loading?: boolean }) {
  const titleId = useId()
  const subapp = variant === "subapp"
  return (
    <section className="pi-agent-empty" aria-labelledby={titleId}>
      {subapp ? <span className="pi-agent-empty-eyebrow">应用工坊 · 创建应用</span> : null}
      <h2 id={titleId}>
        {subapp ? <span>想创建什么应用？</span> : <><span>{dayGreeting(new Date().getHours())}</span><span>有什么需要我搞定的？</span></>}
      </h2>
      {subapp ? <p>描述要解决的问题、目标用户和关键功能，WorkPi 会协助设计、构建与验证。</p> : loading ? <p>正在准备工作区…</p> : null}
    </section>
  )
}
