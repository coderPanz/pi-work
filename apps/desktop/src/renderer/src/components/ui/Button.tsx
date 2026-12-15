import { forwardRef, type ButtonHTMLAttributes } from "react"
import { LoaderCircle } from "lucide-react"

import "../../styles/components.css"

export type ButtonVariant = "primary" | "secondary" | "ghost" | "danger"
export type ButtonProps = ButtonHTMLAttributes<HTMLButtonElement> & {
  readonly variant?: ButtonVariant
  readonly size?: "sm" | "md" | "icon"
  readonly loading?: boolean
}

/** Native button semantics, including refs, form submission and accessible names. */
export const Button = forwardRef<HTMLButtonElement, ButtonProps>(function Button({
  variant = "secondary", size = "md", loading = false, disabled, type = "button", className = "", children, ...props
}, ref) {
  return (
    <button
      {...props}
      ref={ref}
      type={type}
      disabled={disabled || loading}
      aria-busy={loading || props["aria-busy"] || undefined}
      className={`workpi-button workpi-button--${variant} workpi-button--${size} ${className}`}
    >
      {loading ? <LoaderCircle className="workpi-spinner" size={14} strokeWidth={1.75} aria-hidden="true" /> : null}
      {children}
    </button>
  )
})
