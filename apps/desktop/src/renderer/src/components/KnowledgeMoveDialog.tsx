import { useRef } from "react"
import { createPortal } from "react-dom"
import type { KnowledgeFolder, KnowledgeItem } from "@pi/shared-types"
import { useDialogFocus } from "../hooks/useDialogFocus.ts"
import { Icon } from "./Icon.tsx"

export function KnowledgeMoveDialog({ item, folders, busy, error, onCancel, onMove }: {
  readonly item: KnowledgeItem; readonly folders: readonly KnowledgeFolder[]; readonly busy: boolean; readonly error?: string
  readonly onCancel: () => void; readonly onMove: (folderId: string | null) => void
}) {
  const dialog = useRef<HTMLElement>(null)
  const cancel = useRef<HTMLButtonElement>(null)
  useDialogFocus(dialog, cancel, onCancel, busy)
  return createPortal(<div className="fixed inset-0 z-[100] flex items-center justify-center bg-black/30 p-4" onMouseDown={event => { if (event.target === event.currentTarget && !busy) onCancel() }}>
    <section ref={dialog} role="dialog" aria-modal="true" aria-labelledby="knowledge-move-title" tabIndex={-1} className="w-full max-w-[400px] rounded-2xl border border-divider bg-surface p-5 shadow-2xl">
      <h2 id="knowledge-move-title" className="text-[16px] font-semibold">移动文档</h2><p className="mt-2 truncate text-[12px] text-secondary">选择「{item.title}」的位置</p>
      <div className="mt-4 max-h-64 space-y-1 overflow-y-auto"><button disabled={busy || item.folderId === undefined} className="flex w-full items-center gap-2 rounded-lg px-2 py-2 text-left text-[13px] text-secondary hover:bg-hover disabled:opacity-40" onClick={() => onMove(null)}><Icon name="folder" />我的文档</button>{folders.map(folder => <button key={folder.id} disabled={busy || item.folderId === folder.id} className="flex w-full items-center gap-2 rounded-lg px-2 py-2 text-left text-[13px] text-secondary hover:bg-hover disabled:opacity-40" onClick={() => onMove(folder.id)}><Icon name="folder" />{folder.name}</button>)}</div>
      {error ? <p role="alert" className="mt-2 text-[12px] text-danger">{error}</p> : null}<div className="mt-4 flex justify-end"><button ref={cancel} disabled={busy} className="rounded-lg border border-control-border px-3 py-2 text-[12px] hover:bg-hover" onClick={onCancel}>取消</button></div>
    </section>
  </div>, document.body)
}
