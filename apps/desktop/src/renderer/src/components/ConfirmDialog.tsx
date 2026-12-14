import { useRef } from "react"
import { createPortal } from "react-dom"
import { useDialogFocus } from "../hooks/useDialogFocus.ts"

export function ConfirmDialog({ title, description, confirmLabel, onCancel, onConfirm }: {
  readonly title: string
  readonly description: string
  readonly confirmLabel: string
  readonly onCancel: () => void
  readonly onConfirm: () => void
}) {
  const dialog = useRef<HTMLElement>(null)
  const cancel = useRef<HTMLButtonElement>(null)
  useDialogFocus(dialog, cancel, onCancel)
  return createPortal(
    <div className="fixed inset-0 z-[100] flex items-center justify-center bg-black/30 p-4" onMouseDown={event => { if (event.target === event.currentTarget) onCancel() }}>
      <section ref={dialog} role="dialog" aria-modal="true" aria-labelledby="confirm-title" aria-describedby="confirm-description" tabIndex={-1} className="w-full max-w-[400px] rounded-2xl border border-divider bg-surface p-5 shadow-2xl">
        <h2 id="confirm-title" className="text-[16px] font-semibold">{title}</h2>
        <p id="confirm-description" className="mt-2 text-[13px] leading-6 text-secondary">{description}</p>
        <div className="mt-5 flex justify-end gap-2">
          <button ref={cancel} className="rounded-lg border border-control-border px-3 py-2 text-[12px] hover:bg-hover" onClick={onCancel}>取消</button>
          <button className="rounded-lg bg-primary px-3 py-2 text-[12px] font-medium text-white hover:opacity-85" onClick={onConfirm}>{confirmLabel}</button>
        </div>
      </section>
    </div>, document.body,
  )
}
