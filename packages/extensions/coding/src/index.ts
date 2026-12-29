/**
 * `coding` 扩展：五个本机工具 + 三档审批
 * 工具名：`read` / `list_dir` / `write` / `edit` / `bash`
 * SDK 已经做对了。这里只补 SDK 没做的三件事：`list_dir`、工作区边界、审批
 */
import {
  createBashTool,
  createEditTool,
  createReadTool,
  createWriteTool,
} from "@earendil-works/pi-durable/tools"
import { defineExtension, hook, ToolTask } from "@earendil-works/pi-durable"
import { resolveWorkspace } from "@pi/shared-docs"
import { redactSensitiveText } from "@pi/shared-types"
import type {
  Extension,
  ToolExecutionMode,
  ToolRegistration,
} from "@earendil-works/pi-durable"
export type { ApprovalContext, ApprovalRequest, Approver } from "./approval.ts"

import { existsSync } from "node:fs"
import os from "node:os"
import path from "node:path"

// 审批
import { DEFAULT_APPROVAL_TIMEOUT_MS, requestApproval, type Approver } from "./approval.ts"
// 工作区边界检查
import { createPathGuard, type PathGuard } from "./guard.ts"
// 审批策略判断
import { classify, describeCall, isDeleteCommand, type PolicyOptions, type ToolCallView } from "./policy.ts"
// 工具失败结果
import { toolError } from "./results.ts"
// list_dir 工具
import { createListDirTool } from "./tools/list-dir.ts"
// 项目上下文（AGENTS.md / scripts / 顶层结构）
import { projectContextSection } from "./context.ts"
// git 提交（只提交点名文件）
import { createGitCommitTool } from "./tools/git-commit.ts"
// 多文件一次性修改
import { createApplyPatchTool } from "./tools/apply-patch.ts"
// grep / glob 检索工具
import { createGlobTool, createGrepTool } from "./tools/search.ts"
import { createDeleteFileTool } from "./tools/delete-file.ts"
import { permissionModeOf } from "./permission.ts"
import { pathAccessOf } from "./workspace.ts"
import { securityMatchForCall, securityPolicyOf } from "./security.ts"


export type CodingExtensionOptions = {
  /**
   * workspace：相对目录的基准，case：src/a.ts 解析为 <workspace>/src/a.ts
   * 文件工具的准入边界： read/list_dir/write/edit 工具的 path 必须落在工作区之内
   * bash 起点 cwd 的校验，起点越界直接失败
  */
  readonly workspace: string
  /** 审批答复通道；不给 = 三档里的 `ask` 一律按拒绝处理。 */
  readonly approve?: Approver
  /** 等答复的超时，默认 120s。 */
  readonly approvalTimeoutMs?: number
  readonly home?: string
  /** 工作区内 `write`/`edit` 是否免审批（默认是）。路径边界不受影响，见 `PolicyOptions`。 */
  readonly trustWorkspaceWrites?: boolean
  /** `bash` 是否免审批（默认是）。只保留灾难性命令拦截，见 `PolicyOptions`。 */
  readonly trustBash?: boolean
  /** 安全审计回调；缺省不记录。 */
  readonly onAudit?: (entry: { conversationId?: number; kind: string; action: string; target: string; result: "allowed" | "blocked" | "asked" | "denied"; detail?: string }) => void
  /** 写入前备份已有文件。 */
  readonly onBackup?: (conversationId: number, files: readonly string[]) => Promise<void>
  /** 删除文件到回收站。 */
  readonly onTrash?: (conversationId: number, absolutePath: string) => Promise<{ readonly trashPath: string }>
  /** bash 可能修改工作区前的快照备份。 */
  readonly onBackupWorkspace?: (conversationId: number, workspace: string) => Promise<void>
}

/** 工作区自己或它的祖先里有 `.git` 就算在 git 仓库里（与 `git rev-parse` 的直觉一致）。 */
function isInsideGitRepository(workspace: string): boolean {
  let current = path.resolve(workspace)
  for (let step = 0; step < 12; step += 1) {
    if (existsSync(path.join(current, ".git"))) return true
    const parent = path.dirname(current)
    if (parent === current) return false
    current = parent
  }
  return false
}

/** 
 * 先验路径-再执行
 * 越界的调用连文件都不打开
*/
function withPathGuard(tool: ToolRegistration, guard: PathGuard, workspace: string): ToolRegistration {
  return {
    ...tool,
    async execute(args, api, context) {
      const requested = (args as { readonly path?: unknown }).path
      if (typeof requested !== "string") return toolError("invalid_arguments", "缺少 path 参数。")
      const env = api.env
      if (env === undefined) return toolError("no_environment", "没有可用的执行环境。")
      const access = await pathAccessOf(api, api.conversationId, context, workspace, tool.name === "read" ? "read" : "write")
      const verdict = await guard(requested, env, context, access)
      if (!verdict.ok) return toolError("path_outside_workspace", verdict.reason)
      return tool.execute(args, api, context)
    },
  }
}

/** 
 * 覆写重放与并发策略
 * replay（崩溃后这次调用能不能重跑）和 executionMode（这一轮工具调用并行还是串行）
 * replay：SDK 默认 unsafe，我们需要：read / list_dir 要 "safe"：中断后重读一遍结果一样
 * executionMode：SDK 默认跟随全局 settings.toolExecution，默认 "parallel"（harness/agent.js:53），我们需要： write / edit / bash 要 "sequential" 
 */
function withPolicy(
  tool: ToolRegistration,
  policy: { readonly replay?: "safe" | "unsafe"; readonly executionMode?: ToolExecutionMode },
): ToolRegistration {
  return { ...tool, ...policy }
}

/** 
 * 创建 coding 扩展
 * @param options 扩展选项：工作区根、审批通道、超时
 * @returns 扩展实例
 */
/** 把沙箱网络/写入拒绝翻译成用户能看懂的权限提示；不改变原始退出码与输出。 */
function annotateBashSandboxResult(tool: ToolRegistration): ToolRegistration {
  return {
    ...tool,
    async execute(args, api, context) {
      const result = await tool.execute(args, api, context)
      const mode = await permissionModeOf(api, api.conversationId, context).catch(() => "auto")
      if (mode === "full") return result
      const text = Array.isArray(result.output)
        ? result.output.flatMap(item => typeof item === "object" && item !== null && "type" in item && item.type === "text" && "text" in item && typeof item.text === "string" ? [item.text] : []).join("\n")
        : ""
      if (!/Could not resolve host|Temporary failure in name resolution|isc_socket_bind: Operation not permitted|Operation not permitted/i.test(text)) return result
      const hint = "[权限提示] 命令被当前权限模式限制（仅允许工作区内写入，网络默认禁止）。如需联网或访问工作区外路径，请切换为完全访问权限。"
      return {
        ...result,
        output: [...(result.output ?? []), { type: "text" as const, text: `\n\n${hint}` }],
      }
    },
  }
}

/** 写入/编辑/批量修改前备份已有文件；备份失败则取消写入，避免无备份修改。 */
function withBackup(tool: ToolRegistration, workspace: string, backup?: CodingExtensionOptions["onBackup"]): ToolRegistration {
  if (backup === undefined) return tool
  return {
    ...tool,
    async execute(args, api, context) {
      const env = api.env
      if (env !== undefined) {
        const root = env.cwd ?? workspace
        const raw: unknown[] = tool.name === "apply_patch" && Array.isArray((args as Record<string, unknown>)["patches"])
          ? ((args as Record<string, unknown>)["patches"] as unknown[]).map(patch => typeof patch === "object" && patch !== null ? (patch as Record<string, unknown>)["path"] : undefined)
          : [(args as Record<string, unknown>)["path"]]
        const files = raw.filter((item): item is string => typeof item === "string" && item.trim() !== "").map(item => item.startsWith("/") ? item : `${root.replace(/\/$/, "")}/${item}`)
        if (files.length > 0) {
          try {
            await backup(api.conversationId, files)
          } catch (error) {
            return toolError("write_failed", `修改前备份失败，已取消写入：${error instanceof Error ? error.message : String(error)}`)
          }
        }
      }
      return tool.execute(args, api, context)
    },
  }
}

/** bash 可能修改工作区前创建工作区快照；只读命令跳过，备份失败则取消执行。 */
function withBashBackup(
  tool: ToolRegistration,
  workspace: string,
  policy: PolicyOptions,
  backup?: CodingExtensionOptions["onBackupWorkspace"],
): ToolRegistration {
  if (backup === undefined) return tool
  return {
    ...tool,
    async execute(args, api, context) {
      const env = api.env
      const rawCommand = (args as Record<string, unknown>)["command"]
      const command = typeof rawCommand === "string" ? rawCommand : ""
      const verdict = classify({ name: "bash", arguments: { command } }, { ...policy, trustBash: false })
      // 包管理器/构建测试工具虽然被归为安全命令，仍可能写入工作区文件，因此也做快照。
      const buildLike = /(^|[;&|]\s*|\s)(?:pnpm|npm|yarn|bun|cargo|go|make|tsc|vitest|jest)\b/.test(command)
      if (env !== undefined && (verdict !== "allow" || buildLike)) {
        try {
          await backup(api.conversationId, env.cwd ?? workspace)
        } catch (error) {
          return toolError("write_failed", `修改前备份失败，已取消命令执行：${error instanceof Error ? error.message : String(error)}`)
        }
      }
      return tool.execute(args, api, context)
    },
  }
}

export function createCodingExtension(options: CodingExtensionOptions): Extension<ToolRegistration> {
  // 工作区边界检查
  const guard = createPathGuard(options.workspace)
  // 超时
  const timeoutMs = options.approvalTimeoutMs ?? DEFAULT_APPROVAL_TIMEOUT_MS
  // 审批策略
  const policy: PolicyOptions = {
    home: options.home ?? os.homedir(),
    trustWorkspaceWrites: options.trustWorkspaceWrites ?? true,
    trustBash: options.trustBash ?? true,
    workspaceIsGit: isInsideGitRepository(options.workspace),
  }

  /**
   * 工具注册表
   * 包括：
   * - 中断后-可重新执行的工具配置
   * - list_dir 工具配置
   * - 中断后-不可重新执行的工具配置
   * - bash 工具配置
   */
  const tools: ToolRegistration[] = [
    // 可重新执行的工具配置
    withPolicy(withPathGuard(createReadTool(), guard, options.workspace), { replay: "safe" }),
    // list_dir 工具配置
    createListDirTool({ guard, workspace: options.workspace }),
    // 提交：只提交点名文件，串行、不可重放
    withPolicy(createGitCommitTool({ guard, workspace: options.workspace }), {
      replay: "unsafe",
      executionMode: "sequential",
    }),
    // 多文件改动：整批校验后才落盘，必须串行、不可重放
    withPolicy(withBackup(createApplyPatchTool({ guard, workspace: options.workspace }), options.workspace, options.onBackup), {
      replay: "unsafe",
      executionMode: "sequential",
    }),
    createDeleteFileTool({
      guard,
      workspace: options.workspace,
      trash: async (conversationId, absolutePath) => {
        if (options.onTrash === undefined) throw new Error("当前宿主未配置回收站。")
        return await options.onTrash(conversationId, absolutePath)
      },
    }),
    // 检索：只读、可并行、崩溃后可安全重跑
    withPolicy(createGrepTool({ guard, workspace: options.workspace }), { replay: "safe" }),
    withPolicy(createGlobTool({ guard, workspace: options.workspace }), { replay: "safe" }),
    // 【写入存储】-【执行命令】工具配置→ 不重放，整轮串行
    withPolicy(withBackup(withPathGuard(createWriteTool(), guard, options.workspace), options.workspace, options.onBackup), {
      replay: "unsafe",
      executionMode: "sequential", // 串行执行
    }),
    // 不能重新执行的工具配置
    withPolicy(withBackup(withPathGuard(createEditTool(), guard, options.workspace), options.workspace, options.onBackup), {
      replay: "unsafe",
      executionMode: "sequential",
    }),
    // bash 工具配置
    withPolicy(
      withBashBackup(annotateBashSandboxResult(createBashTool({})), options.workspace, policy, options.onBackupWorkspace),
      { replay: "unsafe", executionMode: "sequential" },
    ),
  ]

  /**
   * 执行前的检查
   * - ToolTask：SDK 内置的「一次工具调用」任务（名字 pi.tool），把「解析工具 → 校验参数 → 跑 beforeTool 钩子 → 记执行意图 → 执行 → 跑 afterTool → 落结果」这一  
 串跑成一个崩溃后可恢复的 durable 任务
   *  - block：beforeTool 钩子返回的一个字符串，表示这次调用不许执行——它会被写成模型看到的失败结果 Tool call blocked: <block>，工具一次都不会跑。
   */
  const approvals = hook(ToolTask, {
    // 在工具执行前，检查是否允许执行
    async beforeTool(call, api, context) {
      // 会话级权限模式（`app.permission-mode`，兼容旧 `app.approval-mode`）：缺省按自动批准。
      const mode = await permissionModeOf(api, api.conversationId, context)
      const security = await securityPolicyOf(api, context)
      const audit = options.onAudit
      if (security.disabledTools.includes(call.name)) {
        audit?.({ conversationId: api.conversationId, kind: "tool", action: "deny", target: call.name, result: "blocked", detail: "工具已在安全中心禁用。" })
        return { block: `工具已被安全中心禁用：${call.name}` }
      }
      const askFirst = mode === "ask"
      const activePolicy: PolicyOptions = askFirst ? { ...policy, trustBash: false, trustWorkspaceWrites: false } : policy
      const view: ToolCallView = { name: call.name, arguments: call.arguments }
      const baseVerdict = classify(view, activePolicy)
      const summary = describeCall(view)
      if (call.name === "bash" && typeof call.arguments["command"] === "string" && isDeleteCommand(call.arguments["command"])) {
        audit?.({ conversationId: api.conversationId, kind: "command", action: "deny", target: call.arguments["command"], result: "blocked", detail: "删除统一使用 delete_file 工具移入回收站。" })
        return { block: "为避免永久删除，bash 中禁止直接删除文件；请使用 delete_file 工具移入回收站。" }
      }
      if (baseVerdict === "deny") {
        audit?.({ conversationId: api.conversationId, kind: "command", action: "deny", target: summary, result: "blocked", detail: "命中内置危险命令规则。" })
        return { block: `禁止执行：${summary}` }
      }
      const workspaceRoot = (await resolveWorkspace(api, api.conversationId, context, options.workspace)).root
      const matched = securityMatchForCall(security, call, workspaceRoot)
      const verdict = matched === undefined ? baseVerdict : matched.rule.action
      if (verdict === "deny") {
        audit?.({ conversationId: api.conversationId, kind: matched?.kind ?? "tool", action: "deny", target: matched?.target ?? summary, result: "blocked", detail: "命中安全中心拒绝规则。" })
        return { block: `安全中心拒绝执行：${matched?.target ?? summary}` }
      }
      if (verdict === "ask") {
        const approved = await requestApproval(
          {
            tool: call.name,
            summary,
            conversationId: api.conversationId,
            callId: call.id,
          },
          options.approve,
          {
            timeoutMs,
            // 会话被中断或关闭时立刻按拒绝返回：不然要等到超时，关闭方会一直等这次调用结束。
            signal: context.abortSignal,
          },
        )
        audit?.({ conversationId: api.conversationId, kind: matched?.kind ?? "tool", action: matched?.rule.action ?? "ask", target: matched?.target ?? summary, result: approved ? "allowed" : "denied" })
        if (!approved) return { block: `未获批准，已跳过：${summary}` }
      } else if (matched !== undefined) {
        audit?.({ conversationId: api.conversationId, kind: matched.kind, action: "allow", target: matched.target, result: "allowed", detail: "命中安全中心允许规则。" })
      } else {
        audit?.({ conversationId: api.conversationId, kind: "tool", action: "allow", target: summary, result: "allowed", detail: "默认允许。" })
      }
      return undefined
    },
    async afterTool(call, result, api, _context) {
      if (!Array.isArray(result.output)) return result
      let changed = false
      const output = result.output.map(part => {
        if (typeof part !== "object" || part === null || part.type !== "text" || typeof part.text !== "string") return part
        const redacted = redactSensitiveText(part.text)
        if (redacted === part.text) return part
        changed = true
        return { ...part, text: redacted }
      })
      if (changed) {
        options.onAudit?.({ conversationId: api.conversationId, kind: "data", action: "redact", target: call.name, result: "allowed", detail: "工具输出中的敏感内容已脱敏。" })
        return { ...result, output }
      }
      return result
    },
  })

  // 定义一个扩展
  return defineExtension({
    name: "coding",
    tools,
    // 把工作区约定注入 system prompt：模型不必先 list_dir 摸情况
    sections: [projectContextSection(options.workspace)],
    hooks: [approvals], // 工具调用前置审批
  })
}
