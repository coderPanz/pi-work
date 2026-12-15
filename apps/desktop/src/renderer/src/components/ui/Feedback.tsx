import type { HTMLAttributes } from "react"
import { CircleAlert, CircleCheck, Info } from "lucide-react"

import "../../styles/components.css"

export type FeedbackProps = HTMLAttributes<HTMLDivElement> & {
  readonly tone?: "info" | "success" | "error"
}

/** Quiet inline feedback, with live announcements for action results. */
export function Feedback({ tone = "info", className = "", children, ...props }: FeedbackProps) {
  const Glyph = tone === "error" ? CircleAlert : tone === "success" ? CircleCheck : Info
  return <div role={tone === "error" ? "alert" : tone === "success" ? "status" : "note"} {...props} className={`workpi-feedback workpi-feedback--${tone} ${className}`}>
    <Glyph size={15} strokeWidth={1.75} aria-hidden="true" />
    <div className="workpi-feedback-content">{children}</div>
  </div>
}
