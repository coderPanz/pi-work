import { useRef } from "react"
import { Button, Dialog } from "./ui/index.ts"

export function ConfirmDialog({ title, description, confirmLabel, onCancel, onConfirm }: {
  readonly title: string
  readonly description: string
  readonly confirmLabel: string
  readonly onCancel: () => void
  readonly onConfirm: () => void
}) {
  const cancel = useRef<HTMLButtonElement>(null)
  return (
    <Dialog title={title} description={description} size="sm" onClose={onCancel} initialFocusRef={cancel} showCloseButton={false} footer={<>
      <Button ref={cancel} onClick={onCancel}>取消</Button>
      <Button variant="primary" onClick={onConfirm}>{confirmLabel}</Button>
    </>} />
  )
}
