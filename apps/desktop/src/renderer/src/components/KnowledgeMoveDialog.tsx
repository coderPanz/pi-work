import { useRef } from "react"
import type { KnowledgeFolder, KnowledgeItem } from "@pi/shared-types"
import { Icon } from "./Icon.tsx"
import { Button, Dialog, Feedback } from "./ui/index.ts"

export function KnowledgeMoveDialog({ item, folders, busy, error, onCancel, onMove }: {
  readonly item: KnowledgeItem; readonly folders: readonly KnowledgeFolder[]; readonly busy: boolean; readonly error?: string
  readonly onCancel: () => void; readonly onMove: (folderId: string | null) => void
}) {
  const cancel = useRef<HTMLButtonElement>(null)
  return <Dialog title="移动文档" description={`选择「${item.title}」的位置`} size="sm" busy={busy} initialFocusRef={cancel} onClose={onCancel} footer={<div className="workpi-footer-actions"><Button ref={cancel} disabled={busy} onClick={onCancel}>取消</Button></div>}>
    <div className="max-h-64 space-y-1 overflow-y-auto"><Button variant="ghost" disabled={busy || item.folderId === undefined} className="w-full justify-start" onClick={() => onMove(null)}><Icon name="folder" />文档</Button>{folders.map(folder => <Button key={folder.id} variant="ghost" disabled={busy || item.folderId === folder.id} className="w-full justify-start" onClick={() => onMove(folder.id)}><Icon name="folder" />{folder.name}</Button>)}</div>
    {error ? <Feedback tone="error" className="mt-3">{error}</Feedback> : null}
  </Dialog>
}
