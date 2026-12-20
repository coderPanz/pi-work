import { useState } from "react"
import type { SubappInstallation } from "@pi/shared-types"

import { operationKey, useSubappMethods } from "../hooks/useSubappMethods.ts"
import { Button } from "./ui/Button.tsx"
import { Select } from "./ui/Select.tsx"

const jobLabels = { queued: "排队中", running: "运行中", succeeded: "已完成", failed: "失败", cancelled: "已取消" }

export function SubappMethodPanel({ installationId, catalog }: { readonly installationId: string; readonly catalog: readonly SubappInstallation[] }) {
  const [selected, setSelected] = useState<string>()
  const [input, setInput] = useState<string>()
  const { methods, method, callers, busy, changingAccess, result, job, error, changeAccess, call, readJob, clearResult } = useSubappMethods(installationId, catalog, selected)
  if (method === undefined) return error === undefined ? null : <p role="alert" className="mt-4 text-xs text-danger">{error}</p>
  const options = methods.map(operationKey).map(label => ({ value: label, label }))
  const data = "resource" in method
  const writes = data ? method.operation === "write" : method.effect === "write"
  const agentAllowed = !data && method.allowedCallers.includes("agent")
  const agentGranted = !data && method.agentGranted
  const showSchema = method.granted || agentGranted
  const value = input ?? (data ? '{"input":{}}' : "{}")
  const jobId = result?.ok === true && "jobId" in result ? result.jobId : undefined
  const output = jobId === undefined ? result : job?.result

  return (
    <details className="mt-4 rounded-xl border border-divider bg-subtle/55 px-3 py-2.5">
      <summary className="cursor-pointer text-xs font-medium text-secondary">应用互联</summary>
      <div className="mt-3 flex flex-col gap-2.5 text-xs">
        {methods.length === 1 ? <p className="break-words font-medium text-secondary">{options[0]?.label}</p> : (
          <Select
            compact
            label="公开操作"
            value={operationKey(method)}
            options={options}
            disabled={busy}
            onChange={value => { setSelected(value); setInput(undefined); clearResult() }}
          />
        )}
        <p className="break-words leading-5 text-secondary">{method.description}</p>
        {data && method.fields !== undefined ? <p className="text-tertiary">可读取字段：{method.fields.join("、")}</p> : null}
        {!data && method.writeCollection !== undefined ? <p className="text-tertiary">写入集合：{method.writeCollection}</p> : null}
        {showSchema ? (
          <>
            <details className="text-tertiary">
              <summary className="cursor-pointer">输入结构</summary>
              <pre className="mt-1 max-h-40 overflow-auto rounded-md bg-surface p-2 font-mono text-[11px] text-primary">{JSON.stringify(method.inputSchema, null, 2)}</pre>
            </details>
            {method.granted ? (
              <label className="flex flex-col gap-1.5 font-medium text-secondary">
                {data ? "数据请求（JSON）" : "输入（JSON）"}
                {data && !writes ? <span className="font-normal text-tertiary">可通过 fields 选择字段{method.operation === "query" ? "，通过 cursor 读取下一页" : ""}。</span> : null}
                <textarea className="min-h-14 rounded-md border border-control-border bg-surface p-2 font-mono text-primary" value={value} onChange={event => setInput(event.target.value)} disabled={busy} spellCheck={false} />
              </label>
            ) : null}
          </>
        ) : null}
        <div className="flex flex-wrap items-center gap-2">
          {method.granted ? <Button size="sm" variant="primary" disabled={busy} onClick={() => { void call(method, value) }}>{data ? writes ? "写入" : "读取" : method.execution === "job" ? "提交后台调用" : "调用"}</Button> : null}
          {method.allowedCallers.includes("host") ? <Button size="sm" variant="secondary" disabled={changingAccess} onClick={() => { void changeAccess(method) }}>{method.granted ? "撤销主窗口授权" : "授权主窗口"}</Button> : null}
          {agentAllowed ? (
            <Button size="sm" variant="secondary" disabled={changingAccess} onClick={() => { void changeAccess(method, "agent") }}>
              {agentGranted ? "撤销 Agent 授权" : "授权 Agent"}
            </Button>
          ) : null}
          {busy ? <span role="status" className="text-tertiary">处理中…</span> : null}
        </div>
        {agentAllowed ? <p className="text-tertiary">主对话 Agent 可调用此方法{writes ? "，每次写入前由你确认" : ""}。</p> : null}
        {method.allowedCallers.includes("subapp") ? (
          <div className="space-y-2 border-t border-divider pt-2">
            <p className="font-medium text-secondary">调用方应用</p>
            {callers.length === 0 ? <p className="text-tertiary">没有已启用的应用请求此操作。</p> : callers.map(caller => (
              <div key={caller.installationId} className="flex flex-wrap items-center justify-between gap-2">
                <div className="min-w-0 break-words text-secondary">
                  <p>{caller.displayName}</p>
                  <p className="text-[10px] text-tertiary">{caller.packageId} · {caller.installationId.slice(0, 8)}</p>
                  {caller.fields === undefined ? null : <p className="text-tertiary">字段：{caller.fields.join("、")}</p>}
                </div>
                <Button size="sm" variant="secondary" disabled={changingAccess}
                  aria-label={`${caller.granted ? "撤销" : "授权"} ${caller.displayName} 调用`}
                  onClick={() => { void changeAccess(method, caller) }}>{caller.granted ? "撤销" : "授权"}</Button>
              </div>
            ))}
          </div>
        ) : null}
        {error === undefined ? null : <p role="alert" className="text-danger">{error}</p>}
        {result === undefined ? null : (
          <div role="status" className="rounded-md bg-surface p-2">
            {jobId === undefined ? null : (
              <div className="mb-2 flex flex-wrap items-center gap-2">
                <span>{job === undefined ? "已提交后台任务" : job === null ? "任务已不可查看" : jobLabels[job.state]}</span>
                <Button size="sm" disabled={busy} onClick={() => { void readJob(jobId) }}>刷新任务状态</Button>
                {job === undefined || job?.state === "queued" || job?.state === "running" ?
                  <Button size="sm" disabled={busy} onClick={() => { void readJob(jobId, true) }}>取消任务</Button> : null}
              </div>
            )}
            {output === undefined ? null : <p className={output.ok ? "text-secondary" : "text-danger"}>{output.ok ? "调用结果" : output.message}</p>}
            {output?.ok === true ? <pre className="mt-1 max-h-52 overflow-auto font-mono text-[11px]">{JSON.stringify(output.value, null, 2)}</pre> : null}
            <p className="mt-1 break-all font-mono text-[10px] text-tertiary">请求 ID {result.requestId}</p>
          </div>
        )}
      </div>
    </details>
  )
}
