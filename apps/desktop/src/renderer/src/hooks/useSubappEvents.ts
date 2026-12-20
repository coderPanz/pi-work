import { useEffect, useState } from "react"
import type { SubappEventAccess, SubappEventAccessEntry, SubappInstallation } from "@pi/shared-types"

const eventAccess = (entry: SubappEventAccessEntry): SubappEventAccess => ({
  publisher: entry.publisher,
  name: entry.name,
  apiVersion: entry.apiVersion,
  ...(entry.subscriber === undefined ? {} : { subscriber: entry.subscriber }),
})

/** 由安装实例和包版本标记的应用工坊事件面板使用。 */
export function useSubappEvents(installationId: string, catalog: readonly SubappInstallation[]) {
  const [entries, setEntries] = useState<readonly SubappEventAccessEntry[]>([])
  const [changing, setChanging] = useState(false)
  const [error, setError] = useState<string>()

  useEffect(() => {
    let active = true
    const bridge = window.pi?.subapps
    if (bridge === undefined) return
    void bridge.listEventAccess(installationId).then(value => {
      if (!active) return
      setEntries(value)
      setError(undefined)
    }).catch(cause => {
      if (active) setError(cause instanceof Error ? cause.message : "读取事件授权失败。")
    })
    return () => { active = false }
  }, [installationId, catalog])

  const changeAccess = async (entry: SubappEventAccessEntry): Promise<void> => {
    const bridge = window.pi?.subapps
    if (changing || bridge === undefined) return
    setChanging(true)
    setError(undefined)
    try {
      if (await bridge.setEventAccess(eventAccess(entry), !entry.granted))
        setEntries(await bridge.listEventAccess(installationId))
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "更新事件授权失败。")
    } finally { setChanging(false) }
  }

  return { entries, changing, error, changeAccess }
}
