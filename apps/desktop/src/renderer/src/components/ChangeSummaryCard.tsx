/**
 * 本轮改动卡片：改完给用户 review，不打断 coding 流程。
 *
 * git 仓库才展示逐文件 diff（点开该文件才拉）；非 git 只列本轮触达的路径并说明原因。
 * 故意不落盘 patch：每轮存 diff 会让磁盘长期膨胀。
 */
import { Fragment, useState } from "react"
import { RESOURCE_LIMITS, type ChangeSummaryView } from "@pi/shared-types"

import { Icon } from "./Icon.tsx"
import { InlineFileEditor } from "./InlineFileEditor.tsx"
import { Select } from "./ui/Select.tsx"

const MAX_LINES = RESOURCE_LIMITS.files.maxPatchLines

export type ChangeSummaryCardProps = {
  readonly summary: ChangeSummaryView | undefined
  /** 非 git 时本轮触达的文件（来自工具调用参数），用来给出可读的列表。 */
  readonly touchedPaths: readonly string[]
  readonly onOpenFile: (path: string) => void
  /** 看的是第几轮基线（0 = 本轮）。 */
  readonly round: number
  readonly rounds: number
  readonly onRoundChange: (round: number) => void
  /** 文件写盘后刷新统计与 diff。 */
  readonly onEdited: () => void
  /** 把某个文件撤销到本轮基线；返回是否成功。 */
  readonly onRevert: (path: string) => Promise<boolean>
  readonly loadDiff: (path: string) => Promise<string | undefined>
}

export function ChangeSummaryCard({ summary, touchedPaths, onOpenFile, onEdited, onRevert, loadDiff, round, rounds, onRoundChange }: ChangeSummaryCardProps) {
  const [open, setOpen] = useState(false)
  /** 正在内联编辑的文件（点路径进入编辑态，再点收起）。 */
  const [editing, setEditing] = useState<string | undefined>(undefined)
  /** 等待二次确认的撤销目标：撤销会改磁盘，不做静默。 */
  const [confirming, setConfirming] = useState<string | undefined>(undefined)
  const [revertError, setRevertError] = useState<string | undefined>(undefined)
  const [patches, setPatches] = useState<Readonly<Record<string, string | undefined>>>({})

  const files = summary?.files ?? []
  const repo = summary?.repo === true
  // 两种数据源都空就不显示卡片：没改东西不必占版面
  if (summary === undefined || summary.submissionId === 0 || (round === 0 && files.length === 0 && (repo || touchedPaths.length === 0))) return null

  const added = files.reduce((sum, file) => sum + file.added, 0)
  const removed = files.reduce((sum, file) => sum + file.removed, 0)

  const toggle = (): void => setOpen(value => !value)

  const showPatch = async (file: string): Promise<void> => {
    if (patches[file] !== undefined) return
    const patch = await loadDiff(file)
    setPatches(current => ({ ...current, [file]: patch }))
  }

  return (
    <section aria-label="本轮改动" className="pi-agent-changes">
      <div className="pi-agent-changes-header flex min-w-0 flex-wrap items-center gap-2">
        <button type="button" className="pi-agent-disclosure-heading min-w-0 flex-1 text-left" onClick={toggle} aria-expanded={open}>
          <Icon name="changes" />
          <span className="pi-agent-disclosure-title">本轮改动</span>
          <span className="pi-agent-disclosure-meta">{repo ? files.length : touchedPaths.length} 个文件</span>
          {repo ? <span className="pi-agent-change-count tabular-nums" aria-label={`新增 ${added} 行，删除 ${removed} 行`}>+{added} <span className="ml-1">−{removed}</span></span> : null}
          <Icon name="chevron" className={`ml-auto size-3.5 transition-transform ${open ? "rotate-90" : ""}`} />
        </button>
        {open && repo && rounds > 1 ? <Select compact label="对比基线" value={String(round)} options={Array.from({ length: Math.min(rounds, 10) }, (_, index) => ({ value: String(index), label: index === 0 ? "本轮" : index === 1 ? "上一轮" : `上 ${index} 轮` }))} onChange={value => onRoundChange(Number(value))} /> : null}
      </div>

      {open ? (
        <div className="pi-agent-changes-content">
          {repo && files.length === 0 ? <p className="pi-agent-note">所选基线没有可显示的改动。</p> : null}
          {repo ? null : (
            <>
              <p className="pi-agent-note">写入工具报告涉及 {touchedPaths.length} 个文件。</p>
              <ul className="my-2 space-y-2" aria-label="涉及的文件">
                {touchedPaths.map(file => <li key={file} className="flex min-w-0 items-start gap-2 text-[12px] text-primary"><Icon name="file" className="mt-0.5 size-3.5 text-secondary" /><span className="min-w-0 break-all font-mono">{file}</span></li>)}
              </ul>
              <p className="pi-agent-note">当前工作区不在 Git 仓库，无法核对差异或统计命令产生的改动。</p>
            </>
          )}
          {(repo ? files : []).map(({ path: file, added, removed, binary }) => (
            <div key={file} className="pi-agent-change-file">
              <div className="pi-agent-change-file-heading flex min-w-0 flex-wrap items-center gap-2">
                <Icon name="file" className="size-3.5 text-secondary" />
                <button
                  type="button"
                  className={`pi-agent-file-path min-w-0 flex-1 truncate text-left font-mono text-[12px] hover:text-primary ${editing === file ? "text-primary" : "text-secondary"}`}
                  data-tooltip={`${file}（点击${editing === file ? "收起" : "编辑"}）`}
                  aria-label={`${editing === file ? "收起编辑" : "编辑文件"} ${file}`}
                  aria-expanded={editing === file}
                  onClick={() => setEditing(current => (current === file ? undefined : file))}
                >
                  {file}
                </button>
                <span className="pi-agent-change-count tabular-nums">{binary ? "二进制" : `+${added} −${removed}`}</span>
                <div className="pi-agent-file-actions flex flex-wrap items-center gap-1.5">
                  <button type="button" className="pi-agent-action" aria-label={`查看差异 ${file}`} onClick={() => { void showPatch(file) }}>差异</button>
                  {confirming === file ? (
                    <>
                      <button
                        type="button"
                        className="pi-agent-action pi-agent-action-confirm"
                        onClick={() => {
                          setConfirming(undefined)
                          void onRevert(file).then(ok => {
                            if (!ok) {
                              setRevertError(`${file} 撤销失败：可能不在 git 仓库、没有基线，或被外部改过。`)
                              return
                            }
                            setRevertError(undefined)
                            setPatches(current => {
                              const next = { ...current }
                              delete next[file]
                              return next
                            })
                            onEdited()
                          })
                        }}
                      >
                        确认撤销
                      </button>
                      <button type="button" className="pi-agent-action" onClick={() => setConfirming(undefined)}>取消</button>
                    </>
                  ) : (
                    <>
                      <button type="button" className="pi-agent-action" onClick={() => setConfirming(file)}>撤销</button>
                      <button type="button" className="pi-agent-action" onClick={() => onOpenFile(file)}>打开</button>
                    </>
                  )}
                </div>
              </div>
              {editing === file ? <InlineFileEditor path={file} onSaved={onEdited} /> : null}
              {patches[file] === undefined ? null : <DiffView patch={patches[file] ?? ""} />}
            </div>
          ))}
          {revertError === undefined ? null : <p role="alert" className="pi-agent-note mt-3 font-medium text-primary">{revertError}</p>}
          {repo ? <p className="pi-agent-note mt-3">撤销只针对所选基线：已跟踪文件回到基线版本，新增文件会被删除。</p> : null}
          {summary?.truncated === true ? <p className="pi-agent-note mt-2">改动较多，只统计了前 {RESOURCE_LIMITS.files.maxChangeFiles} 个文件。</p> : null}
        </div>
      ) : null}
    </section>
  )
}

function DiffView({ patch }: { readonly patch: string }) {
  if (patch === "") return <p className="pi-agent-note mt-2">（没有可显示的差异）</p>
  const allLines = patch.split("\n")
  const lines = allLines.slice(0, MAX_LINES)
  return (
    <details open className="pi-agent-diff mt-2">
      <summary className="pi-agent-disclosure-heading"><Icon name="changes" className="size-3.5" /><span>文件差异</span><Icon name="chevron" className="pi-agent-chevron ml-auto size-3" /></summary>
      <pre className="max-h-72 overflow-auto font-mono text-[12px] leading-5"><code>
        {lines.map((line, index) => (
          <Fragment key={index}><span className={`pi-agent-diff-line ${line.startsWith("+") && !line.startsWith("+++") ? "pi-agent-diff-added" : line.startsWith("-") && !line.startsWith("---") ? "pi-agent-diff-removed" : ""}`}>{line === "" ? " " : line}</span>{"\n"}</Fragment>
        ))}
      </code></pre>
      {allLines.length > MAX_LINES ? <p className="pi-agent-note px-3 py-2">差异较长，仅显示前 {MAX_LINES} 行。</p> : null}
    </details>
  )
}
