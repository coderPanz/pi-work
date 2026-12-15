import { forwardRef, useId, type InputHTMLAttributes, type ReactNode } from "react"

import "../../styles/components.css"

export type InputProps = InputHTMLAttributes<HTMLInputElement> & {
  readonly label?: ReactNode
  readonly hint?: ReactNode
  readonly error?: ReactNode
  readonly trailing?: ReactNode
  readonly wrapperClassName?: string
}

/** A labelled field; native input attributes and refs are forwarded to the input. */
export const Input = forwardRef<HTMLInputElement, InputProps>(function Input({
  label, hint, error, trailing, wrapperClassName = "", className = "", id, disabled, ...props
}, ref) {
  const generatedId = useId()
  const inputId = id ?? generatedId
  const hasHint = hint !== undefined && hint !== null && hint !== false && hint !== ""
  const hasError = error !== undefined && error !== null && error !== false && error !== ""
  const describedBy = [props["aria-describedby"], hasHint ? `${inputId}-hint` : undefined, hasError ? `${inputId}-error` : undefined].filter(Boolean).join(" ") || undefined

  return (
    <div className={`workpi-field ${wrapperClassName}`}>
      {label === undefined ? null : <label className="workpi-field-label" htmlFor={inputId}>{label}</label>}
      <div className={`workpi-input-shell ${trailing === undefined ? "" : "workpi-input-shell--adorned"} ${disabled ? "is-disabled" : ""}`}>
        <input {...props} ref={ref} id={inputId} disabled={disabled} aria-describedby={describedBy} aria-invalid={hasError ? true : props["aria-invalid"]} className={`workpi-input ${className}`} />
        {trailing === undefined ? null : <div className="workpi-input-trailing">{trailing}</div>}
      </div>
      {hasHint ? <p id={`${inputId}-hint`} className="workpi-field-hint">{hint}</p> : null}
      {hasError ? <p id={`${inputId}-error`} className="workpi-field-error" role="alert">{error}</p> : null}
    </div>
  )
})
