import { ModelSettingsDialog } from "./ModelSettingsDialog.tsx"
import { useModelSettings } from "../hooks/useModelSettings.ts"

/**
 * 原生 Host 覆盖层中的设置弹窗。
 *
 * 该页面由主进程单独放入最上层 WebContentsView，背景保持透明；
 * Dialog 自带的半透明 backdrop 会让下方的 Subapp 继续可见但不可交互。
 */
export function HostSettingsOverlay() {
  const modelSettings = useModelSettings(true)
  const close = (): void => {
    const bridge = window.piHostOverlay
    if (bridge === undefined) { window.close(); return }
    void bridge.close().catch(() => {})
  }

  return (
    <ModelSettingsDialog
      view={modelSettings.view}
      disabled={false}
      onClose={close}
      onSave={modelSettings.save}
      onClearKey={modelSettings.clearKey}
    />
  )
}
