import type { SubappEventAccessEntry, SubappInstallation } from "@pi/shared-types"

import { useSubappEvents } from "../hooks/useSubappEvents.ts"
import { Button } from "./ui/Button.tsx"

const installationName = (installation: SubappInstallation): string => installation.displayName ?? installation.packageId
const entryKey = (entry: SubappEventAccessEntry): string =>
  `${entry.publisher.installationId}:${entry.name}:${entry.apiVersion}:${entry.subscriber === undefined ? "publish" : entry.subscriber === "host" ? "host" : entry.subscriber.installationId}`

export function SubappEventPanel({ installationId, catalog }: { readonly installationId: string; readonly catalog: readonly SubappInstallation[] }) {
  const { entries, changing, error, changeAccess } = useSubappEvents(installationId, catalog)
  if (entries.length === 0) return error === undefined ? null : <p role="alert" className="mt-4 text-xs text-danger">{error}</p>
  const names = new Map(catalog.map(installation => [installation.installationId, installationName(installation)]))

  return (
    <details className="mt-4 rounded-xl border border-divider bg-subtle/55 px-3 py-2.5">
      <summary className="cursor-pointer text-xs font-medium text-secondary">事件互联</summary>
      <div className="mt-3 space-y-2 text-xs">
        {entries.map(entry => {
          const publisherName = names.get(entry.publisher.installationId) ?? entry.publisher.installationId
          const subscriberName = entry.subscriber === undefined ? "发布授权" : entry.subscriber === "host" ? "主窗口" : names.get(entry.subscriber.installationId) ?? entry.subscriber.installationId
          const delivery = entry.subscriber === undefined ? "允许发布事件" : entry.background === true ? "在线订阅 · 后台订阅" : "在线订阅"
          return (
            <div key={entryKey(entry)} className="flex flex-wrap items-start justify-between gap-2 border-t border-divider pt-2 first:border-t-0 first:pt-0">
              <div className="min-w-0 break-words text-secondary">
                <p className="font-medium">{publisherName} → {subscriberName}</p>
                <p className="text-[10px] text-tertiary">{entry.name} · API v{entry.apiVersion}</p>
                <p className="text-tertiary">{delivery}</p>
              </div>
              <Button
                size="sm"
                variant="secondary"
                disabled={changing}
                aria-label={`${entry.granted ? "撤销" : "授权"} ${publisherName} 到 ${subscriberName} 的 ${entry.name} 事件`}
                onClick={() => { void changeAccess(entry) }}
              >
                {entry.granted ? "撤销" : "授权"}
              </Button>
            </div>
          )
        })}
        {changing ? <p role="status" className="text-tertiary">处理中…</p> : null}
        {error === undefined ? null : <p role="alert" className="text-danger">{error}</p>}
      </div>
    </details>
  )
}
