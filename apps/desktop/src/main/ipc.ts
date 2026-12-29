/**
 * IPC 进程通信
 * 校验发送方、限制通道、把结果原样回给渲染进程
 */
import { ipcMain, type IpcMainInvokeEvent } from "electron"

import { IPC_INVOKE_CHANNEL, IpcError, toIpcErrorPayload } from "@pi/shared-types"
import type { IpcChannel, IpcResult } from "@pi/shared-types"

import type { DesktopRuntime } from "./runtime.ts"
import type { ConnectorService } from "./connectors/service.ts"
import { handleConnectorChannel } from "./connectors/ipc.ts"

// 渲染进程调用命令白名单
const CHANNEL_LIST = [
  "connectors.list",
  "connectors.prepare",
  "connectors.confirm",
  "connectors.setEnabled",
  "connectors.remove",
  "connectors.grants",
  "connectors.grant",
  "connectors.audit",
  "connectors.test",
  "connectors.createSession",
  "app.info", // 应用与环境信息；
  "app.status", // 宿主状态
  "app.restart", // 宿主失效后重启应用
  "app.perf", // 渲染层性能埋点
  "changes.get", // 本轮改动统计
  "changes.diff", // 单文件 patch
  "file.read", // 内置编辑器读文件
  "file.write", // 内置编辑器写回（乐观锁）
  "file.revert", // 单文件撤销到本轮基线
  "file.open", // 用系统程序打开工作区内文件
  "clipboard.copy", // 写系统剪贴板
  "model.get", // 当前模型配置（密钥只说有无）
  "model.save", // 保存模型配置
  "model.clearKey", // 清除应用内保存的密钥
  "conv.list", // 会话列表-含忙碌与排队数
  "conv.open", // 打开会话：返回副本起点 + 起始帧号
  "conv.setModel", // 切换当前会话的模型
  "conv.setThinking", // 切换当前会话的思考强度
  "recovery.get", // 当前会话备份与回收站
  "recovery.restore", // 从备份或回收站恢复文件
  "recovery.clearTrash", // 清空当前会话回收站
  "security.get", // 安全中心规则、工具开关与审计
  "security.addRule", // 添加安全规则
  "security.updateRule", // 修改安全规则
  "security.moveRule", // 调整安全规则顺序
  "security.removeRule", // 移除安全规则
  "security.setToolEnabled", // 启用/禁用内置工具
  "security.clearAudit", // 清空安全审计
  "security.exportAudit", // 导出安全审计
  "workspace.get", // 当前会话工作区、信任与目录授权
  "workspace.bindProject", // 绑定项目文件夹
  "workspace.resetTask", // 恢复任务工作区
  "workspace.setTrust", // 设置工作区信任状态
  "workspace.addGrant", // 添加工作区外目录授权
  "workspace.removeGrant", // 移除目录授权
  "conv.setApproval", // 切换当前会话的权限模式
  "conv.submission", // 最近一次用户输入的持久化状态（含终态失败）
  "conv.create", // 新建空白会话
  "conv.submit", // 提交一条用户输入
  "conv.abort", // 中断该会话
  "conv.fork", // 分叉
  "conv.delete", // 删除会话-从列表移除
  "conv.rename", // 重命名-写会话标题
  "conv.pin", // 置顶 / 取消置顶
  "conv.reset", // 重置上下文-不删历史
  "conv.compact", // 压缩上下文-返回摘要条目 id
  "doc.get", // 读一份 `app.*` 文档的当前值
  "approval.list", // 该会话当前待审批的所有请求
  "approval.respond", // 用户答复该审批
] as const satisfies readonly IpcChannel[]

type MissingChannel = Exclude<IpcChannel, (typeof CHANNEL_LIST)[number]>
const _allChannelsListed: MissingChannel extends never ? true : MissingChannel = true
const CHANNELS: ReadonlySet<string> = new Set(CHANNEL_LIST)

/** 原生 Host 覆盖层只承载设置弹窗；即使 preload 泄露也不能调用会话或文件能力。 */
const HOST_OVERLAY_CHANNELS: ReadonlySet<string> = new Set([
  "model.get",
  "model.save",
  "model.clearKey",
])

function asObject(request: unknown): Record<string, unknown> {
  if (typeof request !== "object" || request === null || Array.isArray(request)) throw new IpcError("INVALID_ARGUMENT", "请求参数必须是对象。")
  return request as Record<string, unknown>
}


export type RegisterIpcOptions = {
  readonly runtime: DesktopRuntime
  readonly connectors?: ConnectorService
  /** 创建连接器 Agent 专用隔离会话（不进入主聊天列表）。 */
  readonly createConnectorSession?: () => Promise<{ readonly conversationId: number }>
  /** 检查是否为信任窗口发来的调用；不是就拒绝。 */
  readonly isTrustedSender: (event: IpcMainInvokeEvent) => boolean
  /** 原生 Host 覆盖层 sender；它只能调用 `HOST_OVERLAY_CHANNELS`。 */
  readonly isTrustedOverlaySender?: (event: IpcMainInvokeEvent) => boolean
  /** 性能埋点回调（首屏/可交互/知识库打开耗时）。 */
  readonly onPerfMark?: (mark: { readonly stage: "first-commit" | "interactive" | "subapp-open"; readonly at: number; readonly durationMs?: number; readonly detail?: string }) => void
}

/** 注册命令通道，返回注销函数（退出时用）。 */
export function registerIpc(options: RegisterIpcOptions): () => void {
  const { runtime, isTrustedSender, isTrustedOverlaySender } = options

  // 监听【渲染进程】发来的 IPC 调用
  ipcMain.handle(
    IPC_INVOKE_CHANNEL, // export const IPC_INVOKE_CHANNEL = "pi:invoke"， 监听渲染进程的 pi:invoke 调用
    async (
      event,
      channel: unknown,
      request: unknown,
    ): Promise<IpcResult<IpcChannel>> => {
      const trustedHost = isTrustedSender(event)
      const trustedOverlay = !trustedHost && isTrustedOverlaySender?.(event) === true
      if (!trustedHost && !trustedOverlay) {
        return {
          ok: false,
          error: { code: "UNKNOWN", message: "不受信任的调用方" },
        }
      }
      if (typeof channel !== "string" || !CHANNELS.has(channel)) {
        return {
          ok: false,
          error: {
            code: "INVALID_ARGUMENT",
            message: `未知通道：${String(channel)}`,
          },
        }
      }
      if (trustedOverlay && !HOST_OVERLAY_CHANNELS.has(channel)) {
        return {
          ok: false,
          error: {
            code: "UNKNOWN",
            message: `Host 覆盖层不允许调用：${channel}`,
          },
        }
      }
      if (channel === "app.perf") {
        try {
          const input = asObject(request)
          const stage = input["stage"]
          const at = input["at"]
          if ((stage !== "first-commit" && stage !== "interactive" && stage !== "subapp-open") || typeof at !== "number" || !Number.isFinite(at)) {
            throw new IpcError("INVALID_ARGUMENT", "性能埋点参数无效。")
          }
          const durationMs = input["durationMs"]
          if (durationMs !== undefined && (typeof durationMs !== "number" || !Number.isFinite(durationMs))) throw new IpcError("INVALID_ARGUMENT", "性能埋点耗时无效。")
          const detail = input["detail"]
          if (detail !== undefined && typeof detail !== "string") throw new IpcError("INVALID_ARGUMENT", "性能埋点详情无效。")
          options.onPerfMark?.({ stage, at, ...(typeof durationMs === "number" ? { durationMs } : {}), ...(typeof detail === "string" ? { detail } : {}) })
          return { ok: true, value: {} } as IpcResult<IpcChannel>
        } catch (error) {
          return { ok: false, error: toIpcErrorPayload(error) }
        }
      }
      if (channel === "connectors.createSession") {
        try {
          if (options.createConnectorSession === undefined) throw new IpcError("INVALID_ARGUMENT", "连接器 Agent 会话未启用。")
          return { ok: true, value: await options.createConnectorSession() } as IpcResult<IpcChannel>
        } catch (error) {
          return { ok: false, error: toIpcErrorPayload(error) }
        }
      }
      if (channel.startsWith("connectors.")) {
        try {
          if (options.connectors === undefined) throw new IpcError("INVALID_ARGUMENT", "连接器服务未启用。")
          return { ok: true, value: await handleConnectorChannel(options.connectors, channel as Parameters<typeof handleConnectorChannel>[1], request) } as IpcResult<IpcChannel>
        } catch (error) {
          return { ok: false, error: toIpcErrorPayload(error) }
        }
      }
      /**
       * DesktopRuntime 声明了 router: IpcRouter 属性
       * handle方法：返回命令的调用结果
       * IpcRouter 在构造时在应用启动阶段，并传入了 Harness-manager 所以可以进行进行任务分发执行。
       */
      return await runtime.router.handle(channel as IpcChannel, request)
    },
  )

  return () => {
    // 注销 IPC 回调
    ipcMain.removeHandler(IPC_INVOKE_CHANNEL)
  }
}
