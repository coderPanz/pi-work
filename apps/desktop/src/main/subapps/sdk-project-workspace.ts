import { RESOURCE_LIMITS, type SubappInstallation, type SubappSdkRequest } from "@pi/shared-types"
import { applyProposal, createProposal, getProposal, parseKnowledgeDocument, ProjectIntelligenceStore, proposalDiff, readContextLogs, rejectProposal, rollbackProposal, scanProject, validateProject } from "@pi/project-intelligence"

import { SubappPackageError } from "./package-store.ts"
import { parseProjectCommandLine, ProjectWorkspace, projectCommandPresetNames, type ProjectWorkspaceBinding, type SubappProjectCheckpoints, type SubappProjectWorkspaces } from "./project-workspace.ts"

export interface ProjectWorkspaceDispatchDeps {
  projectWorkspaces?: SubappProjectWorkspaces
  chooseProjectDirectory?: () => Promise<string | undefined>
  confirmProjectOperation?: (input: { installation: SubappInstallation; binding: ProjectWorkspaceBinding; action: "revert" | "commit" | "branch" | "command" | "rollback"; detail: string; signal?: AbortSignal }) => Promise<boolean>
  projectCheckpoints?: SubappProjectCheckpoints
  confirmProjectBindPath?: (input: { installation: SubappInstallation; rootPath: string; detail: string; signal?: AbortSignal }) => Promise<boolean>
}

export async function dispatchProjectWorkspaceOperation(
  input: { installation: SubappInstallation; source: "ui" | "service"; request: SubappSdkRequest; signal?: AbortSignal },
  deps: ProjectWorkspaceDispatchDeps,
): Promise<unknown> {
  const { installation, request } = input
    if (request.operation.startsWith("workspace.project.")) {
      if (!installation.grant.capabilities.includes("workspace.project")) throw new SubappPackageError("用户未授予 workspace.project capability。")
      if (deps.projectWorkspaces === undefined) throw new SubappPackageError("Host 未启用项目工作区绑定。")
      const workspaces = deps.projectWorkspaces
      const bindingOf = async (bindingId: unknown): Promise<ProjectWorkspaceBinding> => {
        if (typeof bindingId !== "string" || bindingId.length === 0 || bindingId.length > 512) throw new SubappPackageError("项目工作区绑定 ID 无效。")
        const binding = await workspaces.get(installation.installationId, bindingId)
        if (binding === undefined) throw new SubappPackageError("项目工作区绑定不存在或已移除。")
        return binding
      }
      if (request.operation === "workspace.project.list") return (await workspaces.list(installation.installationId)).map(binding => ({ ...binding }))
      if (request.operation === "workspace.project.bind") {
        if (input.source !== "ui") throw new SubappPackageError("项目目录只能在本地 UI 中由用户选择。")
        if (deps.chooseProjectDirectory === undefined) throw new SubappPackageError("Host 未提供项目目录选择器。")
        const selected = await deps.chooseProjectDirectory()
        if (selected === undefined) return undefined
        return { ...await workspaces.bind(installation.installationId, selected) }
      }
      if (request.operation === "workspace.project.bindPath") {
        if (input.source !== "ui") throw new SubappPackageError("项目目录只能由本地 UI 在用户确认后绑定。")
        const rootPath = request.payload["rootPath"]
        if (typeof rootPath !== "string" || rootPath.trim().length === 0 || rootPath.length > 4_096) throw new SubappPackageError("项目目录路径无效。")
        if (deps.confirmProjectBindPath === undefined) throw new SubappPackageError("Host 未提供项目目录授权确认器。")
        const confirmed = await deps.confirmProjectBindPath({
          installation,
          rootPath: rootPath.trim(),
          detail: `项目目录：${rootPath.trim()}\n允许后该应用的 AI 可在宿主确认下读取和修改此目录内文件，并执行项目命令。`,
          ...(input.signal === undefined ? {} : { signal: input.signal }),
        })
        if (!confirmed) throw new SubappPackageError("项目目录未获授权或已取消。")
        return { ...await workspaces.bind(installation.installationId, rootPath.trim()) }
      }
      if (request.operation === "workspace.project.remove") {
        const binding = await bindingOf(request.payload["bindingId"])
        return await workspaces.remove(installation.installationId, binding.bindingId)
      }
      if (request.operation === "workspace.project.gitStatus") {
        const binding = await bindingOf(request.payload["bindingId"])
        return await new ProjectWorkspace(binding.rootPath).gitStatus(input.signal)
      }
      if (request.operation === "workspace.project.gitDiff") {
        const binding = await bindingOf(request.payload["bindingId"])
        const relative = request.payload["path"]
        if (relative !== undefined && typeof relative !== "string") throw new SubappPackageError("Git diff 路径无效。")
        return await new ProjectWorkspace(binding.rootPath).gitDiff(relative, input.signal)
      }
      if (request.operation === "workspace.project.gitLog") {
        const binding = await bindingOf(request.payload["bindingId"])
        const limitValue = request.payload["limit"]
        if (limitValue !== undefined && (typeof limitValue !== "number" || !Number.isSafeInteger(limitValue))) throw new SubappPackageError("Git 历史条数无效。")
        return await new ProjectWorkspace(binding.rootPath).gitLog(typeof limitValue === "number" ? limitValue : 10, input.signal)
      }
      if (request.operation === "workspace.project.revert") {
        if (input.source !== "ui") throw new SubappPackageError("回滚项目文件只能由本地 UI 发起。")
        const binding = await bindingOf(request.payload["bindingId"])
        const relative = request.payload["path"]
        if (typeof relative !== "string" || relative.length === 0 || relative.length > 4_096) throw new SubappPackageError("回滚文件路径无效。")
        if (deps.confirmProjectOperation === undefined) throw new SubappPackageError("Host 未提供项目操作确认器。")
        const confirmed = await deps.confirmProjectOperation({ installation, binding, action: "revert", detail: `项目：${binding.name}\n目录：${binding.rootPath}\n将把文件恢复到最后一次提交（或删除未跟踪的新文件）：\n${relative}`, ...(input.signal === undefined ? {} : { signal: input.signal }) })
        if (!confirmed) throw new SubappPackageError("项目操作未获确认或已取消。")
        input.signal?.throwIfAborted()
        return await new ProjectWorkspace(binding.rootPath).gitRevert(relative, input.signal)
      }
      if (request.operation === "workspace.project.checkpointsList") {
        if (input.source !== "ui") throw new SubappPackageError("检查点列表仅允许本地 UI 查看。")
        if (deps.projectCheckpoints === undefined) throw new SubappPackageError("Host 未启用项目检查点。")
        const binding = await bindingOf(request.payload["bindingId"])
        return { checkpoints: await deps.projectCheckpoints.list(installation.installationId, binding.bindingId) }
      }
      if (request.operation === "workspace.project.rollbackCheckpoint") {
        if (input.source !== "ui") throw new SubappPackageError("回滚检查点只能由本地 UI 发起。")
        if (deps.projectCheckpoints === undefined) throw new SubappPackageError("Host 未启用项目检查点。")
        const binding = await bindingOf(request.payload["bindingId"])
        const checkpointId = request.payload["checkpointId"]
        if (typeof checkpointId !== "string" || checkpointId.length === 0 || checkpointId.length > 512) throw new SubappPackageError("检查点标识无效。")
        const checkpoints = await deps.projectCheckpoints.list(installation.installationId, binding.bindingId)
        const target = checkpoints.find(item => item.checkpointId === checkpointId)
        if (target === undefined) throw new SubappPackageError("检查点不存在或已被清理。")
        if (deps.confirmProjectOperation === undefined) throw new SubappPackageError("Host 未提供项目操作确认器。")
        const confirmed = await deps.confirmProjectOperation({
          installation, binding, action: "rollback",
          detail: `项目：${binding.name}\n目录：${binding.rootPath}\n将恢复 ${target.files.length} 个文件到该次 AI 运行前的状态：\n${target.files.slice(0, 30).join("\n")}${target.files.length > 30 ? "\n…" : ""}\n\n注意：不会回滚已经创建的 Git 提交，只恢复项目工作区文件。`,
          ...(input.signal === undefined ? {} : { signal: input.signal }),
        })
        if (!confirmed) throw new SubappPackageError("项目操作未获确认或已取消。")
        input.signal?.throwIfAborted()
        return await deps.projectCheckpoints.rollback(installation.installationId, binding.bindingId, checkpointId, binding.rootPath)
      }
      if (request.operation === "workspace.project.intelligence") {
        const binding = await bindingOf(request.payload["bindingId"])
        const store = new ProjectIntelligenceStore(binding.rootPath)
        const publicBinding = { bindingId: binding.bindingId, name: binding.name, rootPath: binding.rootPath, createdAt: binding.createdAt }
        if (!(await store.exists(".project-intelligence/manifest.yaml"))) return { binding: publicBinding, initialized: false, docs: [], proposals: [] }
        const manifest = await store.readManifest()
        const docs = await store.listKnowledge()
        const validation = await validateProject(binding.rootPath)
        const proposals = await store.listProposals()
        const scan = await scanProject(binding.rootPath)
        const contextLogs = await readContextLogs(binding.rootPath, 20)
        return {
          binding: publicBinding,
          initialized: true,
          manifest,
          docs,
          validation,
          proposals,
          contextLogs,
          scan: { git: scan.git, modules: scan.modules, dependencies: scan.dependencies, scripts: scan.scripts, topLevel: scan.topLevel },
        }
      }
      if (request.operation === "workspace.project.intelligence.save") {
        if (input.source !== "ui") throw new SubappPackageError("知识编辑只能由本地 UI 发起。")
        const binding = await bindingOf(request.payload["bindingId"])
        const relative = request.payload["path"]
        const content = request.payload["content"]
        if (typeof relative !== "string" || typeof content !== "string") throw new SubappPackageError("知识保存参数无效。")
        const normalized = relative.replaceAll("\\", "/").replace(/^\.\//, "")
        const inside = normalized.startsWith(".project-intelligence/") ? normalized.slice(".project-intelligence/".length) : ""
        const allowedRoots = ["project/", "standards/", "modules/", "decisions/", "experiences/", "workflows/"]
        if (inside === "" || !inside.endsWith(".md") || !allowedRoots.some(root => inside.startsWith(root)) || normalized.includes("..") || Buffer.byteLength(content, "utf8") > 256 * 1024)
          throw new SubappPackageError("只能保存 .project-intelligence 知识目录下的 Markdown 文档（最大 256 KiB）。")
        const parsed = parseKnowledgeDocument(content, normalized)
        const today = new Date().toISOString().slice(0, 10)
        const store = new ProjectIntelligenceStore(binding.rootPath)
        await store.writeKnowledge(normalized, { meta: { ...parsed.meta, updated_at: today }, body: parsed.body, path: normalized })
        return { path: normalized, updated_at: today }
      }
      if (request.operation === "workspace.project.intelligence.proposal") {
        if (input.source !== "ui") throw new SubappPackageError("知识提案操作只能由本地 UI 发起。")
        const binding = await bindingOf(request.payload["bindingId"])
        const action = request.payload["action"]
        if (action === "create") {
          const title = request.payload["title"]
          const changesRaw = request.payload["changes"]
          if (typeof title !== "string" || !Array.isArray(changesRaw) || changesRaw.length === 0 || changesRaw.length > 200) throw new SubappPackageError("提案参数无效。")
          const changes: { readonly path: string; readonly action: "create" | "update" | "delete"; readonly content?: string }[] = changesRaw.map((item, index) => {
            if (typeof item !== "object" || item === null || Array.isArray(item)) throw new SubappPackageError(`changes[${index}] 无效。`)
            const record = item as Record<string, unknown>
            const changeAction = record["action"]
            if (changeAction !== "create" && changeAction !== "update" && changeAction !== "delete") throw new SubappPackageError(`changes[${index}].action 无效。`)
            if (typeof record["path"] !== "string") throw new SubappPackageError(`changes[${index}].path 无效。`)
            const content = record["content"]
            if (content !== undefined && typeof content !== "string") throw new SubappPackageError(`changes[${index}].content 无效。`)
            return { path: record["path"], action: changeAction as "create" | "update" | "delete", ...(typeof content === "string" ? { content } : {}) }
          })
          const proposal = await createProposal(binding.rootPath, { title, ...(typeof request.payload["summary"] === "string" ? { summary: request.payload["summary"] } : {}), changes })
          return { proposal, diff: proposalDiff(proposal) }
        }
        const id = request.payload["id"]
        if (typeof id !== "string" || id.length === 0 || id.length > 512) throw new SubappPackageError("提案 ID 无效。")
        if (action === "show") {
          const proposal = await getProposal(binding.rootPath, id)
          return { proposal, diff: proposalDiff(proposal) }
        }
        if (action === "apply") return { proposal: await applyProposal(binding.rootPath, id) }
        if (action === "reject") return { proposal: await rejectProposal(binding.rootPath, id) }
        if (action === "rollback") return { proposal: await rollbackProposal(binding.rootPath, id) }
        throw new SubappPackageError("未知的知识提案操作。")
      }
      if (request.operation === "workspace.project.commandsGet") {
        const binding = await bindingOf(request.payload["bindingId"])
        return { commands: await workspaces.getCommands(installation.installationId, binding.bindingId) }
      }
      if (request.operation === "workspace.project.commandsSave") {
        if (input.source !== "ui") throw new SubappPackageError("项目命令预设只能由本地 UI 修改。")
        const binding = await bindingOf(request.payload["bindingId"])
        return { commands: await workspaces.saveCommands(installation.installationId, binding.bindingId, request.payload["commands"]) }
      }
      if (request.operation === "workspace.project.runPreset") {
        if (input.source !== "ui") throw new SubappPackageError("项目命令预设只能由本地 UI 执行。")
        const binding = await bindingOf(request.payload["bindingId"])
        const name = request.payload["name"]
        if (typeof name !== "string" || !(projectCommandPresetNames as readonly string[]).includes(name)) throw new SubappPackageError("项目命令预设名称无效。")
        const commands = await workspaces.getCommands(installation.installationId, binding.bindingId)
        const line = commands[name as keyof typeof commands]
        if (line === undefined) throw new SubappPackageError(`项目尚未配置 ${name} 命令预设。`)
        const parsed = parseProjectCommandLine(line)
        if (deps.confirmProjectOperation === undefined) throw new SubappPackageError("Host 未提供项目操作确认器。")
        const confirmed = await deps.confirmProjectOperation({ installation, binding, action: "command", detail: `项目：${binding.name}\n目录：${binding.rootPath}\n预设：${name}\n命令：${line}`, ...(input.signal === undefined ? {} : { signal: input.signal }) })
        if (!confirmed) throw new SubappPackageError("项目操作未获确认或已取消。")
        input.signal?.throwIfAborted()
        const started = Date.now()
        const result = await new ProjectWorkspace(binding.rootPath).runCommand(parsed.program, parsed.args, input.signal)
        return { ...result, command: line, durationMs: Date.now() - started }
      }
      if (request.operation === "workspace.project.gitBranches") {
        const binding = await bindingOf(request.payload["bindingId"])
        return await new ProjectWorkspace(binding.rootPath).gitBranches(input.signal)
      }
      if (request.operation === "workspace.project.gitCreateBranch" || request.operation === "workspace.project.gitSwitchBranch") {
        if (input.source !== "ui") throw new SubappPackageError("Git 分支操作只能由本地 UI 发起。")
        const binding = await bindingOf(request.payload["bindingId"])
        const name = request.payload["name"]
        if (typeof name !== "string" || name.trim().length === 0 || name.length > 500) throw new SubappPackageError("Git 分支名称无效。")
        if (deps.confirmProjectOperation === undefined) throw new SubappPackageError("Host 未提供项目操作确认器。")
        const creating = request.operation === "workspace.project.gitCreateBranch"
        const confirmed = await deps.confirmProjectOperation({ installation, binding, action: "branch", detail: `项目：${binding.name}\n目录：${binding.rootPath}\n${creating ? "创建并切换到新分支" : "切换到分支"}：${name.trim()}`, ...(input.signal === undefined ? {} : { signal: input.signal }) })
        if (!confirmed) throw new SubappPackageError("项目操作未获确认或已取消。")
        input.signal?.throwIfAborted()
        const workspace = new ProjectWorkspace(binding.rootPath)
        return creating ? await workspace.gitCreateBranch(name.trim(), input.signal) : await workspace.gitSwitchBranch(name.trim(), input.signal)
      }
      if (request.operation === "workspace.project.gitCommit") {
        if (input.source !== "ui") throw new SubappPackageError("Git 提交只能由本地 UI 发起。")
        const binding = await bindingOf(request.payload["bindingId"])
        const message = request.payload["message"]
        if (typeof message !== "string" || message.trim().length === 0 || message.length > RESOURCE_LIMITS.subapp.maxProjectCommitMessageChars) throw new SubappPackageError("提交说明须为 1–4000 个字符。")
        const pathsValue = request.payload["paths"]
        if (pathsValue !== undefined && (!Array.isArray(pathsValue) || pathsValue.length === 0 || pathsValue.length > 1_000 || pathsValue.some(item => typeof item !== "string"))) throw new SubappPackageError("提交文件列表无效。")
        if (deps.confirmProjectOperation === undefined) throw new SubappPackageError("Host 未提供项目操作确认器。")
        const confirmed = await deps.confirmProjectOperation({ installation, binding, action: "commit", detail: `项目：${binding.name}\n目录：${binding.rootPath}\n提交说明：${message.trim()}\n提交范围：${Array.isArray(pathsValue) ? pathsValue.join("\n") : "当前 Git 状态中的全部变更文件（自动排除敏感环境文件）"}`, ...(input.signal === undefined ? {} : { signal: input.signal }) })
        if (!confirmed) throw new SubappPackageError("项目操作未获确认或已取消。")
        input.signal?.throwIfAborted()
        return await new ProjectWorkspace(binding.rootPath).gitCommit(message, pathsValue as readonly string[] | undefined, input.signal)
      }
      throw new SubappPackageError("未知的项目工作区操作。")
    }

}
