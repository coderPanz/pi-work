import { useId, useRef, type ReactNode, type RefObject } from "react"
import { createPortal } from "react-dom"
import { X } from "lucide-react"

import { useDialogFocus } from "../../hooks/useDialogFocus.ts"
import { Button } from "./Button.tsx"
import "../../styles/components.css"

export type DialogProps = {
  readonly title: ReactNode
  readonly description?: ReactNode
  readonly children?: ReactNode
  readonly footer?: ReactNode
  readonly onClose: () => void
  readonly initialFocusRef?: RefObject<HTMLElement | null>
  /** Prevent dismissal by Escape, the backdrop or the close button while an action runs. */
  readonly busy?: boolean
  readonly size?: "sm" | "md" | "lg"
  readonly showCloseButton?: boolean
  readonly closeLabel?: string
  readonly role?: "dialog" | "alertdialog"
  readonly className?: string
}

/** Mount while open. Focus trapping and restoration belong to the existing shared hook. */
export function Dialog({
  title, description, children, footer, onClose, initialFocusRef, busy = false, size = "md",
  showCloseButton = true, closeLabel = "关闭", role = "dialog", className = "",
}: DialogProps) {
  const id = useId()
  const dialog = useRef<HTMLElement>(null)
  const closeButton = useRef<HTMLButtonElement>(null)
  useDialogFocus(dialog, initialFocusRef ?? closeButton, onClose, busy)

  return createPortal(
    <div className="workpi-dialog-backdrop" onMouseDown={event => { if (event.target === event.currentTarget && !busy) onClose() }}>
      <section ref={dialog} role={role} aria-modal="true" aria-label={typeof title === "string" ? title : undefined} aria-labelledby={`${id}-title`} aria-describedby={description === undefined ? undefined : `${id}-description`} aria-busy={busy || undefined} tabIndex={-1} className={`workpi-dialog workpi-dialog--${size} ${className}`}>
        <header className="workpi-dialog-header">
          <div className="workpi-dialog-heading">
            <h2 id={`${id}-title`} className="workpi-dialog-title">{title}</h2>
            {description === undefined ? null : <p id={`${id}-description`} className="workpi-dialog-description">{description}</p>}
          </div>
          {showCloseButton ? <Button ref={closeButton} variant="ghost" size="icon" disabled={busy} aria-label={closeLabel} onClick={onClose}><X size={16} strokeWidth={1.75} aria-hidden="true" /></Button> : null}
        </header>
        {children === undefined ? null : <div className="workpi-dialog-body">{children}</div>}
        {footer === undefined ? null : <footer className="workpi-dialog-footer">{footer}</footer>}
      </section>
    </div>, document.body,
  )
}
