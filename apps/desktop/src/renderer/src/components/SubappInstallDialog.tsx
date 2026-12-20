import { useRef } from "react"

import { useSubappInstallReview } from "../hooks/useSubappInstallReview.ts"
import { Icon } from "./Icon.tsx"
import { Button, Dialog } from "./ui/index.ts"

type Props = { candidateId: string; onClose: () => void; onInstalled?: () => void }

/** 安装确认只说明用户需要做的决定；授权与更新选择由 Host 策略处理。 */
export function SubappInstallDialog({ candidateId, onClose, onInstalled }: Props) {
  const { review, updating, error, busy, confirm, reload } = useSubappInstallReview(candidateId)
  const cancelButton = useRef<HTMLButtonElement>(null)
  const submit = async (): Promise<void> => {
    const succeeded = await confirm()
    if (succeeded) {
      onInstalled?.()
      onClose()
    }
  }

  const savesYachDraft = review?.manifest.capabilities.some(capability => capability.name === "yach.weeklyDraft.save") === true
  const usesKnowledge = review?.manifest.packageId === "knowledge-base"
  const action = updating ? "更新" : "安装"
  return (
    <Dialog title={<span className="flex items-center gap-2"><Icon name="subapp" className="size-[18px]" />{review?.manifest.name ?? "读取应用信息…"}</span>} description={`${action}应用`} className="max-w-[420px]" busy={busy} initialFocusRef={cancelButton} closeLabel={`关闭${action}提示`} onClose={onClose} footer={<>
      <Button ref={cancelButton} disabled={busy} onClick={onClose}>取消</Button>
      <Button variant="primary" loading={busy} disabled={review === undefined} onClick={() => void submit()}>{busy ? `正在${action}…` : savesYachDraft ? `${action}并授权` : action}</Button>
    </>}>
      {review === undefined ? (
        error === undefined ? <p className="py-5 text-center text-[13px] text-secondary">正在准备应用…</p> : null
      ) : (
        <>
          <p className="text-[13px] leading-6 text-secondary">{review.manifest.description || "该应用已准备好。"}</p>
          <div className="mt-4 rounded-xl border border-divider bg-subtle/60 px-4 py-3 text-[12px] leading-5 text-secondary">
            {updating
              ? <>将使用新版本更新当前应用，并保留已有数据和设置。</>
              : <>安装后可随时在应用工坊中打开和管理。</>}
          </div>
          {review.manifest.capabilities.length === 0 ? null : (
            <section className="mt-4 rounded-xl border border-divider px-4 py-3">
              <h3 className="text-[11px] font-semibold text-primary">本次授权</h3>
              <ul className="mt-2 space-y-2">
                {review.manifest.capabilities.map(capability => (
                  <li key={capability.name} className="text-[11px] leading-5 text-secondary">
                    <span className="font-medium text-primary">{capability.name}</span>
                    <span className="ml-1 text-tertiary">{capability.required ? "必需" : "可选"}</span>
                    <span className="mt-0.5 block">{capability.reason}</span>
                  </li>
                ))}
              </ul>
              <p className="mt-2 text-[10px] leading-4 text-tertiary">应用运行时也会逐次校验已授予的权限；可在应用管理中撤销。</p>
            </section>
          )}
          {usesKnowledge ? (
            <p className="mt-3 rounded-xl bg-selection px-4 py-3 text-[11px] leading-5 text-secondary">
              知识文档、Wiki、来源快照与图片仍保存在原知识库中。卸载知识库应用不会删除这些资料，也不会影响 Agent 检索；之后可从应用工坊重新安装。
            </p>
          ) : null}
          {savesYachDraft ? (
            <p className="mt-3 text-[12px] leading-5 text-secondary">此应用请求使用你的知音楼个人身份保存周报草稿。保存会更新知音楼当前周对应类型的周报草稿。</p>
          ) : null}
        </>
      )}
      {error === undefined ? null : (
        <p role="alert" className="mt-4 rounded-xl border border-danger/15 bg-danger-soft px-3.5 py-2.5 text-[12px] leading-5 text-danger">
          {error}
          <button type="button" className="ml-2 underline" disabled={busy} onClick={reload}>重试</button>
        </p>
      )}
    </Dialog>
  )
}
