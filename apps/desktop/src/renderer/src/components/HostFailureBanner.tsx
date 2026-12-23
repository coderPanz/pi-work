import type { HostStatus } from "@pi/shared-types"
import { hostUnavailable } from "@pi/shared-types"
import { Button, Dialog } from "./ui/index.ts"
import { Icon } from "./Icon.tsx"

export function HostFailureBanner(props: {
  readonly status: HostStatus | undefined
  readonly restarting: boolean
  readonly onRestart: () => void
}) {
  if (!hostUnavailable(props.status)) return null
  const failed = props.status?.scheduling === "failed"
  return (
    <Dialog
      title={failed ? "运行时不可用" : "运行时正在关闭"}
      description={props.status?.error?.message ?? "发送、审批与会话操作已停用。"}
      role="alertdialog"
      size="sm"
      showCloseButton={false}
      onClose={() => {}}
      footer={failed ? (
        <Button variant="primary" disabled={props.restarting} onClick={props.onRestart}>
          {props.restarting ? "正在重启…" : "重启应用"}
        </Button>
      ) : undefined}
    >
      <div data-host-state={props.status?.scheduling} className="flex items-start gap-2 text-[12px] leading-5 text-secondary">
        <Icon name="alert" className="mt-0.5 shrink-0 text-danger" />
        <p>已加载的历史副本仍可查看。状态不明的旧工具调用不会自动重放。</p>
      </div>
    </Dialog>
  )
}
