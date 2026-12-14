import { useRef, useState, type FormEvent } from "react"
import { createPortal } from "react-dom"
import { useDialogFocus } from "../hooks/useDialogFocus.ts"

export function KnowledgeTextDialog({ title, label, initial, busy, error, onCancel, onSave }: {
  readonly title: string; readonly label: string; readonly initial: string; readonly busy: boolean
  readonly error?: string; readonly onCancel: () => void; readonly onSave: (value: string) => void
}) {
  const dialog = useRef<HTMLElement>(null)
  const input = useRef<HTMLInputElement>(null)
  const [value, setValue] = useState(initial)
  useDialogFocus(dialog, input, onCancel, busy)
  const submit = (event: FormEvent): void => { event.preventDefault(); if (value.trim()) onSave(value.trim()) }
  return createPortal(<div className="fixed inset-0 z-[100] flex items-center justify-center bg-black/30 p-4" onMouseDown={event => { if (event.target === event.currentTarget && !busy) onCancel() }}>
    <section ref={dialog} role="dialog" aria-modal="true" aria-labelledby="knowledge-dialog-title" tabIndex={-1} className="w-full max-w-[400px] rounded-2xl border border-divider bg-surface p-5 shadow-2xl">
      <h2 id="knowledge-dialog-title" className="text-[16px] font-semibold">{title}</h2>
      <form onSubmit={submit}><label className="sr-only" htmlFor="knowledge-dialog-input">{label}</label><input id="knowledge-dialog-input" ref={input} className="pi-field mt-4" maxLength={title === "新建文件夹" ? 100 : 200} value={value} disabled={busy} onChange={event => setValue(event.target.value)} />{error ? <p role="alert" className="mt-2 text-[12px] text-danger">{error}</p> : null}
        <div className="mt-5 flex justify-end gap-2"><button type="button" disabled={busy} className="rounded-lg border border-control-border px-3 py-2 text-[12px] hover:bg-hover" onClick={onCancel}>取消</button><button type="submit" disabled={busy || !value.trim()} className="rounded-lg bg-primary px-3 py-2 text-[12px] font-medium text-white hover:opacity-85">{busy ? "保存中…" : "确定"}</button></div>
      </form>
    </section>
  </div>, document.body)
}
