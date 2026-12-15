import { useId, useRef, useState, type FormEvent } from "react"
import { Button, Dialog, Input } from "./ui/index.ts"

export function KnowledgeTextDialog({ title, label, initial, busy, error, onCancel, onSave }: {
  readonly title: string; readonly label: string; readonly initial: string; readonly busy: boolean
  readonly error?: string; readonly onCancel: () => void; readonly onSave: (value: string) => void
}) {
  const formId = useId()
  const input = useRef<HTMLInputElement>(null)
  const [value, setValue] = useState(initial)
  const submit = (event: FormEvent): void => { event.preventDefault(); if (!busy && value.trim()) onSave(value.trim()) }
  return <Dialog title={title} size="sm" busy={busy} initialFocusRef={input} onClose={onCancel} footer={<div className="workpi-footer-actions"><Button disabled={busy} onClick={onCancel}>取消</Button><Button type="submit" form={formId} variant="primary" loading={busy} disabled={!value.trim()}>{busy ? "保存中…" : "确定"}</Button></div>}>
    <form id={formId} onSubmit={submit}><Input ref={input} label={label} maxLength={title === "新建文件夹" ? 100 : 200} value={value} disabled={busy} error={error} onChange={event => setValue(event.target.value)} /></form>
  </Dialog>
}
