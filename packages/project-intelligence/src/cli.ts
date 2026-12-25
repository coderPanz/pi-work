#!/usr/bin/env node
import path from "node:path"
import process from "node:process"
import { assembleTaskContext, searchKnowledge } from "./context.ts"
import { installDashboard } from "./dashboard.ts"
import { analyzeImpact } from "./impact.ts"
import { applyProposal, createProposal, getProposal, proposalDiff, rejectProposal, rollbackProposal } from "./proposals.ts"
import { initProject } from "./init.ts"
import { scanProject } from "./scanner.ts"
import { PI_DIR, ProjectIntelligenceStore } from "./store.ts"
import { validateProject } from "./validate.ts"

const HELP = `pii — Project Intelligence CLI

用法：
  pii init [--force]                       初始化 .project-intelligence 与项目知识
  pii scan [--json]                        扫描项目并更新 manifest 模块登记
  pii status [--json]                      查看项目知识状态与健康度
  pii validate [--json]                    检查知识一致性、来源与过期状态
  pii impact [--json]                      根据 Git 变更分析受影响的项目知识
  pii context "<任务>" [--type <t>] [--budget <n>] [--json]
                                           组装任务级上下文（t: feature|bugfix|refactor|ui|architecture|review）
  pii onboard                              新 Agent 接入说明
  pii knowledge list [--json]
  pii knowledge search "<关键词>" [--type <t>] [--module <id>] [--json]
  pii knowledge show <id|标题>
  pii module list [--json]
  pii module show <id>
  pii experience search "<关键词>" [--json]
  pii adr list [--json]
  pii adr show <id>
  pii proposals [--json]                   列出知识变更提案
  pii propose --file <proposal.json>       创建知识变更提案
  pii diff <proposal-id>                   查看提案 Diff
  pii apply <proposal-id> --yes            应用提案（需显式 --yes）
  pii reject <proposal-id>                 拒绝提案
  pii rollback <proposal-id>               回滚已应用提案
  pii dashboard install --workspace <dir> [--force]
                                           将 Dashboard SubApp 源码安装到工作区 subapps/

通用选项：
  --root <dir>     指定项目根目录（默认当前目录）
  --json           输出结构化 JSON
  -h, --help       显示帮助
`

type ParsedArgs = {
  readonly command: readonly string[]
  readonly flags: ReadonlyMap<string, string | true>
  readonly positionals: readonly string[]
}

const VALUE_FLAGS = new Set(["--root", "--type", "--module", "--budget", "--file", "--workspace"])

const parseArgs = (argv: readonly string[]): ParsedArgs => {
  const flags = new Map<string, string | true>()
  const positionals: string[] = []
  const command: string[] = []
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index]!
    if (arg === "-h" || arg === "--help") { flags.set("--help", true); continue }
    if (arg.startsWith("--")) {
      const eq = arg.indexOf("=")
      if (eq > 0) {
        flags.set(arg.slice(0, eq), arg.slice(eq + 1))
        continue
      }
      if (VALUE_FLAGS.has(arg)) {
        const value = argv[index + 1]
        if (value === undefined || value.startsWith("--")) throw new Error(`参数 ${arg} 缺少值。`)
        flags.set(arg, value)
        index += 1
        continue
      }
      flags.set(arg, true)
      continue
    }
    if (command.length < 2 && (positionals.length === 0 || command.length > 0)) {
      // 命令名最多两个词：knowledge search / module show / adr list / experience search
      if (command.length === 0 || ["knowledge", "module", "experience", "adr"].includes(command[0]!)) {
        command.push(arg)
        continue
      }
    }
    positionals.push(arg)
  }
  return { command, flags, positionals }
}

const json = (value: unknown): void => { process.stdout.write(`${JSON.stringify(value, null, 2)}\n`) }
const out = (text: string): void => { process.stdout.write(`${text.endsWith("\n") ? text : `${text}\n`}`) }

const rootOf = (flags: ParsedArgs["flags"]): string => {
  const root = flags.get("--root")
  return path.resolve(typeof root === "string" ? root : process.cwd())
}

const flagString = (flags: ParsedArgs["flags"], name: string): string | undefined => {
  const value = flags.get(name)
  return typeof value === "string" ? value : undefined
}

const requireArg = (value: string | undefined, usage: string): string => {
  if (value === undefined || value.trim() === "") throw new Error(`缺少参数。用法：${usage}`)
  return value
}

const formatIssue = (issue: { severity: string; code: string; path: string; message: string; evidence?: string; suggestion?: string }): string => [
  `[${issue.severity}] ${issue.code} ${issue.path}`,
  `  ${issue.message}`,
  ...(issue.evidence === undefined ? [] : [`  证据：${issue.evidence}`]),
  ...(issue.suggestion === undefined ? [] : [`  建议：${issue.suggestion}`]),
].join("\n")

async function main(): Promise<number> {
  const parsed = parseArgs(process.argv.slice(2))
  const { command, flags, positionals } = parsed
  const root = rootOf(flags)
  const asJson = flags.get("--json") === true
  const name = command[0]

  if (flags.get("--help") === true || name === undefined || name === "help") {
    out(HELP)
    return 0
  }

  if (name === "init") {
    const result = await initProject(root, { force: flags.get("--force") === true })
    if (asJson) { json(result); return 0 }
    out(`Project Intelligence 初始化完成：${result.root}`)
    out(`已创建 ${result.created.length} 个文件，跳过 ${result.skipped.length} 个已有文件。`)
    out(`模块 ${result.manifest.modules.length} 个；下一步：pnpm pii validate && pnpm pii status`)
    return 0
  }

  if (name === "onboard") {
    const store = new ProjectIntelligenceStore(root)
    const manifest = await store.readManifest()
    if (asJson) {
      json({ project: manifest.project, manifest: `${PI_DIR}/manifest.yaml`, entry: "AGENTS.md", steps: ["读取 AGENTS.md", "读取 .project-intelligence/README.md", "执行 pii context \"<任务>\"", "按需读取模块知识与代码"] })
      return 0
    }
    out([
      `# ${manifest.project.name} · Agent 接入`,
      "",
      "1. 读取根目录 AGENTS.md（统一入口）。",
      "2. 读取 .project-intelligence/README.md 与 manifest.yaml。",
      "3. 执行 pii context \"<当前任务>\" --type <feature|bugfix|refactor|ui|architecture|review>。",
      "4. 只读取上下文指出的模块知识、规范与代码，避免一次加载全部知识。",
    ].join("\n"))
    return 0
  }

  if (name === "scan") {
    const store = new ProjectIntelligenceStore(root)
    const scan = await scanProject(root)
    const manifestPath = `${PI_DIR}/manifest.yaml`
    if (await store.exists(manifestPath)) {
      const current = await store.readManifest()
      await store.writeManifest({
        ...current,
        project: { name: scan.name, ...(scan.description === undefined ? {} : { description: scan.description }) },
        modules: scan.modules,
      })
    }
    if (asJson) { json(scan); return 0 }
    out(`项目：${scan.name}${scan.version === undefined ? "" : ` v${scan.version}`}`)
    out(`模块：${scan.modules.length} 个；内部依赖边：${scan.dependencies.length} 条`)
    out(`Git：${scan.git.available ? `${scan.git.branch ?? "detached"}，${scan.git.changedFiles.length} 个未提交变更` : "不可用"}`)
    if (await store.exists(manifestPath)) out(`已同步 ${manifestPath} 的模块登记。`)
    return 0
  }

  if (name === "status") {
    const store = new ProjectIntelligenceStore(root)
    const manifest = await store.readManifest()
    const docs = await store.listKnowledge()
    const report = await validateProject(root)
    const scan = await scanProject(root)
    const counts = {
      total: docs.length,
      verified: docs.filter(doc => doc.meta.status === "verified").length,
      proposed: docs.filter(doc => doc.meta.status === "proposed").length,
      deprecated: docs.filter(doc => doc.meta.status === "deprecated").length,
      superseded: docs.filter(doc => doc.meta.status === "superseded").length,
      adr: docs.filter(doc => doc.meta.type === "adr").length,
      experience: docs.filter(doc => doc.meta.type === "experience").length,
    }
    const result = {
      project: manifest.project,
      modules: manifest.modules.length,
      knowledge: counts,
      validation: { ok: report.ok, errors: report.errors, warnings: report.warnings },
      git: scan.git,
    }
    if (asJson) { json(result); return 0 }
    out(`${manifest.project.name}`)
    out(`模块：${manifest.modules.length}｜知识：${counts.total}（verified ${counts.verified} / proposed ${counts.proposed} / deprecated ${counts.deprecated} / superseded ${counts.superseded}）`)
    out(`ADR：${counts.adr}｜开发经验：${counts.experience}`)
    out(`校验：${report.ok ? "通过" : "失败"}（${report.errors} 错误 / ${report.warnings} 警告）`)
    out(`Git：${scan.git.available ? `${scan.git.branch ?? "detached"}，变更 ${scan.git.changedFiles.length} 个文件` : "不可用"}`)
    return 0
  }

  if (name === "validate") {
    const report = await validateProject(root)
    if (asJson) { json(report); return report.ok ? 0 : 1 }
    out(`检查 ${report.checked} 篇知识：${report.errors} 个错误，${report.warnings} 个警告。`)
    for (const issue of report.issues) out(formatIssue(issue))
    return report.ok ? 0 : 1
  }


  if (name === "impact") {
    const report = await analyzeImpact(root)
    if (asJson) { json(report); return 0 }
    out(`工作区变更 ${report.changedFiles.length} 个文件；涉及模块：${report.modules.length > 0 ? report.modules.join(", ") : "无"}`)
    if (report.affected.length === 0) { out("没有找到需要重新核对的项目知识。"); return 0 }
    out(`可能受影响的知识 ${report.affected.length} 篇：`)
    for (const item of report.affected) out(`- [${item.status}] ${item.title}（${item.path}）\n  ${item.reason}`)
    return 0
  }

  if (name === "context") {
    const task = requireArg(positionals[0], 'pii context "<任务>"')
    const budgetRaw = flagString(flags, "--budget")
    const budget = budgetRaw === undefined ? undefined : Number(budgetRaw)
    if (budget !== undefined && (!Number.isFinite(budget) || budget < 500)) throw new Error("--budget 必须是 >= 500 的数字。")
    const context = await assembleTaskContext(root, task, {
      ...(flagString(flags, "--type") === undefined ? {} : { type: flagString(flags, "--type") }),
      ...(budget === undefined ? {} : { budgetChars: budget }),
    })
    if (asJson) { json(context); return 0 }
    out(context.text)
    return 0
  }

  if (name === "knowledge") {
    const sub = command[1] ?? "list"
    const store = new ProjectIntelligenceStore(root)
    if (sub === "list") {
      const docs = await store.summarizeKnowledge()
      if (asJson) { json(docs); return 0 }
      if (docs.length === 0) { out("暂无项目知识，请先执行 pii init。"); return 0 }
      for (const doc of docs) out(`- [${doc.type}/${doc.status}] ${doc.title}（${doc.id}）${doc.path}`)
      return 0
    }
    if (sub === "search") {
      const query = requireArg(positionals[0], 'pii knowledge search "<关键词>"')
      const hits = await searchKnowledge(root, query, {
        ...(flagString(flags, "--type") === undefined ? {} : { type: flagString(flags, "--type") }),
        ...(flagString(flags, "--module") === undefined ? {} : { module: flagString(flags, "--module") }),
      })
      if (asJson) { json(hits); return 0 }
      if (hits.length === 0) { out("没有匹配的项目知识。"); return 0 }
      for (const hit of hits) out(`- [${hit.type}/${hit.status}] ${hit.title}（${hit.id}，score ${hit.score}）\n  ${hit.path}\n  ${hit.excerpt}`)
      return 0
    }
    if (sub === "show") {
      const target = requireArg(positionals[0], "pii knowledge show <id|标题>")
      const doc = await store.findKnowledge(target)
      if (doc === undefined) throw new Error(`未找到知识：${target}`)
      if (asJson) { json(doc); return 0 }
      out(`# ${doc.meta.title}\n\nid: ${doc.meta.id}\ntype: ${doc.meta.type}\nstatus: ${doc.meta.status}\npath: ${doc.path}\n\n${doc.body}`)
      return 0
    }
    throw new Error(`未知 knowledge 子命令：${sub}`)
  }

  if (name === "module") {
    const store = new ProjectIntelligenceStore(root)
    const manifest = await store.readManifest()
    const sub = command[1] ?? "list"
    if (sub === "list") {
      if (asJson) { json(manifest.modules); return 0 }
      for (const module of manifest.modules) out(`- ${module.id}（${module.kind}）${module.path} — ${module.description ?? "待补充"}`)
      return 0
    }
    if (sub === "show") {
      const target = requireArg(positionals[0], "pii module show <id>")
      const module = manifest.modules.find(item => item.id === target)
      if (module === undefined) throw new Error(`未找到模块：${target}`)
      const docs = (await store.listKnowledge()).filter(doc => (doc.meta.related_modules ?? []).includes(module.id))
      const result = { module, knowledge: docs.map(doc => ({ id: doc.meta.id, title: doc.meta.title, type: doc.meta.type, status: doc.meta.status, path: doc.path })) }
      if (asJson) { json(result); return 0 }
      out(`${module.id}（${module.name}）\n路径：${module.path}\n类型：${module.kind}\n职责：${module.description ?? "待补充"}\n\n相关知识：`)
      for (const doc of result.knowledge) out(`- [${doc.type}/${doc.status}] ${doc.title}（${doc.path}）`)
      return 0
    }
    throw new Error(`未知 module 子命令：${sub}`)
  }

  if (name === "experience") {
    const sub = command[1] ?? "search"
    if (sub === "search") {
      const query = requireArg(positionals[0], 'pii experience search "<关键词>"')
      const hits = await searchKnowledge(root, query, { type: "experience" })
      if (asJson) { json(hits); return 0 }
      if (hits.length === 0) { out("没有匹配的开发经验。"); return 0 }
      for (const hit of hits) out(`- ${hit.title}（${hit.id}）\n  ${hit.path}\n  ${hit.excerpt}`)
      return 0
    }
    throw new Error(`未知 experience 子命令：${sub}`)
  }

  if (name === "adr") {
    const store = new ProjectIntelligenceStore(root)
    const sub = command[1] ?? "list"
    if (sub === "list") {
      const docs = (await store.listKnowledge()).filter(doc => doc.meta.type === "adr")
      const result = docs.map(doc => ({ id: doc.meta.id, title: doc.meta.title, adr_status: doc.meta.adr_status ?? doc.meta.status, path: doc.path }))
      if (asJson) { json(result); return 0 }
      if (result.length === 0) { out("暂无 ADR。"); return 0 }
      for (const adr of result) out(`- ${adr.id} [${adr.adr_status}] ${adr.title}（${adr.path}）`)
      return 0
    }
    if (sub === "show") {
      const target = requireArg(positionals[0], "pii adr show <id>")
      const doc = await store.findKnowledge(target)
      if (doc === undefined || doc.meta.type !== "adr") throw new Error(`未找到 ADR：${target}`)
      if (asJson) { json(doc); return 0 }
      out(`# ${doc.meta.title}\n\n状态：${doc.meta.adr_status ?? doc.meta.status}\n路径：${doc.path}\n\n${doc.body}`)
      return 0
    }
    throw new Error(`未知 adr 子命令：${sub}`)
  }


  if (name === "proposals") {
    const store = new ProjectIntelligenceStore(root)
    const proposals = await store.listProposals()
    if (asJson) { json(proposals); return 0 }
    if (proposals.length === 0) { out("暂无知识变更提案。"); return 0 }
    for (const proposal of proposals) {
      out(`- ${proposal.id} [${proposal.status}] ${proposal.title}（${proposal.changes.length} 项变更，${proposal.createdAt}）`)
    }
    return 0
  }

  if (name === "propose") {
    const file = flagString(flags, "--file")
    if (file === undefined) throw new Error("用法：pii propose --file <proposal.json>")
    const store = new ProjectIntelligenceStore(root)
    const rawText = await store.readText(path.resolve(root, file))
    const raw: unknown = JSON.parse(rawText)
    if (typeof raw !== "object" || raw === null || Array.isArray(raw)) throw new Error("提案文件必须是 JSON 对象。")
    const record = raw as Record<string, unknown>
    if (typeof record["title"] !== "string") throw new Error("提案缺少 title。")
    if (!Array.isArray(record["changes"])) throw new Error("提案缺少 changes 数组。")
    const changes = record["changes"].map((item, index) => {
      if (typeof item !== "object" || item === null || Array.isArray(item)) throw new Error(`changes[${index}] 无效。`)
      const change = item as Record<string, unknown>
      const action = change["action"]
      if (action !== "create" && action !== "update" && action !== "delete") throw new Error(`changes[${index}].action 无效。`)
      if (typeof change["path"] !== "string") throw new Error(`changes[${index}].path 无效。`)
      const content = change["content"]
      if (content !== undefined && typeof content !== "string") throw new Error(`changes[${index}].content 必须是字符串。`)
      return { path: change["path"], action, ...(typeof content === "string" ? { content } : {}) } as const
    })
    const proposal = await createProposal(root, {
      title: record["title"],
      ...(typeof record["summary"] === "string" ? { summary: record["summary"] } : {}),
      changes,
    })
    if (asJson) { json(proposal); return 0 }
    out(`已创建提案 ${proposal.id}：${proposal.title}`)
    out(`下一步：pii diff ${proposal.id}，确认后执行 pii apply ${proposal.id} --yes`)
    return 0
  }

  if (name === "diff") {
    const id = requireArg(positionals[0], "pii diff <proposal-id>")
    const proposal = await getProposal(root, id)
    if (asJson) { json(proposal); return 0 }
    out(proposalDiff(proposal))
    return 0
  }

  if (name === "apply") {
    const id = requireArg(positionals[0], "pii apply <proposal-id> --yes")
    if (flags.get("--yes") !== true) throw new Error(`请先查看 pii diff ${id}，确认后使用 pii apply ${id} --yes`)
    const proposal = await applyProposal(root, id)
    if (asJson) { json(proposal); return 0 }
    out(`已应用提案 ${proposal.id}：${proposal.title}`)
    out("建议执行 pii validate 复核知识一致性。")
    return 0
  }

  if (name === "reject") {
    const id = requireArg(positionals[0], "pii reject <proposal-id>")
    const proposal = await rejectProposal(root, id)
    if (asJson) { json(proposal); return 0 }
    out(`已拒绝提案 ${proposal.id}。`)
    return 0
  }

  if (name === "rollback") {
    const id = requireArg(positionals[0], "pii rollback <proposal-id>")
    const proposal = await rollbackProposal(root, id)
    if (asJson) { json(proposal); return 0 }
    out(`已回滚提案 ${proposal.id}。`)
    return 0
  }


  if (name === "dashboard") {
    const sub = command[1] ?? "install"
    if (sub !== "install") throw new Error(`未知 dashboard 子命令：${sub}`)
    const workspace = requireArg(flagString(flags, "--workspace"), "pii dashboard install --workspace <dir>")
    const result = await installDashboard(workspace, { force: flags.get("--force") === true })
    if (asJson) { json(result); return 0 }
    out(`Dashboard 源码已安装到：${result.target}`)
    for (const step of result.nextSteps) out(`- ${step}`)
    return 0
  }

  throw new Error(`未知命令：${name}。执行 pii --help 查看用法。`)
}

main().then(code => { process.exitCode = code }).catch(error => {
  process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`)
  process.exitCode = 1
})
