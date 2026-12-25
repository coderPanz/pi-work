import { stat } from "node:fs/promises"
import path from "node:path"
import { scanProject } from "./scanner.ts"
import { PI_DIR, ProjectIntelligenceStore } from "./store.ts"
import type { KnowledgeDoc, KnowledgeMeta, KnowledgeStatus, KnowledgeType, Manifest, ProjectScan } from "./types.ts"

export type InitResult = {
  readonly root: string
  readonly created: readonly string[]
  readonly skipped: readonly string[]
  readonly manifest: Manifest
  readonly scan: ProjectScan
}

const dateOnly = (): string => new Date().toISOString().slice(0, 10)

const fileExists = async (root: string, relative: string): Promise<boolean> => {
  try { return (await stat(path.join(root, relative))).isFile() } catch { return false }
}

const existingSources = async (root: string, candidates: readonly string[]): Promise<readonly string[]> => {
  const result: string[] = []
  for (const candidate of candidates) {
    if (await fileExists(root, candidate)) result.push(candidate)
  }
  return result
}

const meta = (input: {
  readonly id: string
  readonly title: string
  readonly type: KnowledgeType
  readonly status: KnowledgeStatus
  readonly source: readonly string[]
  readonly related_modules?: readonly string[]
  readonly related_files?: readonly string[]
  readonly tags?: readonly string[]
  readonly adrStatus?: KnowledgeMeta["adr_status"]
}): KnowledgeMeta => {
  const today = dateOnly()
  return {
    id: input.id,
    title: input.title,
    type: input.type,
    status: input.status,
    ...(input.adrStatus === undefined ? {} : { adr_status: input.adrStatus }),
    source: input.source,
    ...(input.related_modules === undefined ? {} : { related_modules: input.related_modules }),
    ...(input.related_files === undefined ? {} : { related_files: input.related_files }),
    ...(input.tags === undefined ? {} : { tags: input.tags }),
    created_at: today,
    updated_at: today,
    ...(input.status === "verified" ? { verified_at: today } : {}),
  }
}

const moduleRow = (module: ProjectScan["modules"][number]): string =>
  `| \`${module.id}\` | \`${module.path}\` | ${module.kind} | ${module.description ?? "待补充"} |`

const generateDocs = async (scan: ProjectScan): Promise<readonly KnowledgeDoc[]> => {
  const today = dateOnly()
  const docs: KnowledgeDoc[] = []
  const rootSources = await existingSources(scan.root, ["package.json", "AGENTS.md", "AGENT.md", "README.md", "pnpm-workspace.yaml"])
  const sourceWithFallback = rootSources.length > 0 ? rootSources : ["package.json"]

  docs.push({
    path: `${PI_DIR}/project/overview.md`,
    meta: meta({
      id: "project-overview",
      title: "项目概述",
      type: "project",
      status: "verified",
      source: sourceWithFallback,
      tags: ["overview"],
    }),
    body: [
      `# 项目概述`,
      "",
      `- 名称：\`${scan.name}\``,
      ...(scan.version === undefined ? [] : [`- 版本：\`${scan.version}\``]),
      ...(scan.description === undefined ? [] : [`- 定位：${scan.description}`]),
      ...(scan.readmeTitle === undefined ? [] : [`- README 标题：${scan.readmeTitle}`]),
      ...(scan.packageManager === undefined ? [] : [`- 包管理器：\`${scan.packageManager}\``]),
      `- 工作区模块数：${scan.modules.length}`,
      `- 已发现 Agent 约定文件：${scan.agentsFiles.length > 0 ? scan.agentsFiles.map(file => `\`${file}\``).join("、") : "无"}`,
      "",
      "## 可用脚本",
      "",
      ...Object.entries(scan.scripts).slice(0, 30).map(([name, command]) => `- \`${name}\`：\`${command}\``),
      "",
      "> 本文件由 `pii init` 基于仓库扫描生成；架构判断与业务规则见对应知识文档。",
    ].join("\n"),
  })

  docs.push({
    path: `${PI_DIR}/project/tech-stack.md`,
    meta: meta({
      id: "project-tech-stack",
      title: "技术栈",
      type: "project",
      status: "verified",
      source: sourceWithFallback,
      tags: ["tech-stack"],
    }),
    body: [
      "# 技术栈",
      "",
      `- 语言与类型：TypeScript（严格模式，见 \`tsconfig.base.json\`）。`,
      `- 包管理与工作区：${scan.packageManager ?? "pnpm workspace"}。`,
      `- 工作区模块：`,
      "",
      ...scan.modules.map(module => `  - \`${module.id}\`（${module.kind}，\`${module.path}\`）：${module.description ?? "待补充"}`),
      "",
      "## 主要脚本",
      "",
      ...Object.entries(scan.scripts).filter(([name]) => ["dev", "build", "typecheck", "lint", "smoke", "gate", "check"].includes(name)).map(([name, command]) => `- \`${name}\`：\`${command}\``),
      "",
      "> 依赖版本以各包 `package.json` 与 `pnpm-lock.yaml` 为准。",
    ].join("\n"),
  })

  docs.push({
    path: `${PI_DIR}/project/architecture.md`,
    meta: meta({
      id: "project-architecture",
      title: "整体架构",
      type: "project",
      status: "verified",
      source: sourceWithFallback,
      tags: ["architecture"],
    }),
    body: [
      "# 整体架构",
      "",
      "## 模块划分",
      "",
      "| 模块 | 路径 | 类型 | 职责 |",
      "|---|---|---|---|",
      ...scan.modules.map(moduleRow),
      "",
      "## 工作区内部依赖",
      "",
      ...(scan.dependencies.length === 0
        ? ["扫描未发现工作区内部依赖声明。"]
        : scan.dependencies.map(edge => `- \`${edge.from}\` → \`${edge.to}\``)),
      "",
      "## 依赖方向说明",
      "",
      "依赖边来自各模块 `package.json` 的 dependencies；更详细的工程约束见 `standards/coding.md` 与 `AGENTS.md` / `AGENT.md`。",
    ].join("\n"),
  })

  const modulePaths = new Set(scan.modules.map(module => module.path))
  const dirDescriptions: Readonly<Record<string, string>> = {
    apps: "应用入口（CLI / 桌面）。",
    packages: "共享包与运行时。",
    docs: "架构、方案与项目文档。",
    "local-docs": "本地临时文档与笔记。",
    scripts: "构建与维护脚本。",
    ".project-intelligence": "Project Intelligence 项目知识目录。",
    ".github": "GitHub 配置与工作流。",
  }
  docs.push({
    path: `${PI_DIR}/project/directory-map.md`,
    meta: meta({
      id: "project-directory-map",
      title: "目录地图",
      type: "project",
      status: "verified",
      source: sourceWithFallback,
      tags: ["directory-map"],
    }),
    body: [
      "# 目录地图",
      "",
      "## 顶层结构",
      "",
      ...scan.topLevel.map(entry => {
        const clean = entry.replace(/\/$/, "")
        const description = modulePaths.has(clean)
          ? scan.modules.find(module => module.path === clean)?.description ?? "工作区模块"
          : dirDescriptions[clean] ?? "待补充"
        return `- \`${entry}\`：${description}`
      }),
      "",
      "## 工作区模块路径",
      "",
      ...scan.modules.map(module => `- \`${module.path}\` → \`${module.id}\`（${module.description ?? "待补充"}）`),
    ].join("\n"),
  })

  for (const module of scan.modules) {
    const status: KnowledgeStatus = module.description === undefined ? "proposed" : "verified"
    docs.push({
      path: `${PI_DIR}/modules/${module.id}/overview.md`,
      meta: meta({
        id: `module-${module.id}`,
        title: `模块：${module.id}`,
        type: "module",
        status,
        source: ["package.json", `${module.path}/package.json`],
        related_modules: [module.id],
        related_files: [module.path],
        tags: ["module-overview", module.kind],
      }),
      body: [
        `# 模块：${module.id}`,
        "",
        `- 包名：\`${module.name}\``,
        `- 路径：\`${module.path}\``,
        `- 类型：${module.kind}`,
        `- 职责：${module.description ?? "待补充"}`,
        "",
        "## 待补充",
        "",
        "- 模块架构与关键入口",
        "- 业务规则与约束",
        "- 模块间依赖与调用链路",
      ].join("\n"),
    })
  }

  const agentSource = await existingSources(scan.root, ["AGENTS.md", "AGENT.md"])
  if (agentSource.length > 0) {
    docs.push({
      path: `${PI_DIR}/standards/coding.md`,
      meta: meta({
        id: "standard-coding",
        title: "通用代码规范",
        type: "standard",
        status: "verified",
        source: agentSource,
        tags: ["standard", "coding"],
      }),
      body: [
        "# 通用代码规范",
        "",
        "项目工程约定的权威来源是根目录 `AGENTS.md`（统一入口）与 `AGENT.md`（工程约定正文）。",
        "",
        "## 核心约束摘要",
        "",
        "- 依赖方向与导入边界以 ESLint `no-restricted-imports` 与 `AGENT.md` 为准。",
        "- Extension / Tool / Document kind / Entry kind / Task name / provider id 一旦写入库不再改名。",
        "- 唯一写者：Harness 只存在于主进程或 CLI 进程，渲染进程通过 IPC 请求变更。",
        "- 错误按范围分级：`UserError`、`ConfigError`、`SessionFailed`。",
        "- 提交前必须通过：`pnpm typecheck && pnpm lint && pnpm smoke && pnpm build`。",
        "- 不新增或维护 `.test.*` 自动化测试文件；不自动 commit / push。",
        "",
        "> 修改规范前请先核对 `AGENT.md` 原文，本页只是索引与摘要。",
      ].join("\n"),
    })
  }

  const designSource = await existingSources(scan.root, ["apps/desktop/DESIGN_SYSTEM.md"])
  if (designSource.length > 0) {
    docs.push({
      path: `${PI_DIR}/standards/ui-ux.md`,
      meta: meta({
        id: "standard-ui-ux",
        title: "UI/UX 设计规范",
        type: "standard",
        status: "verified",
        source: designSource,
        related_modules: ["desktop"],
        tags: ["standard", "ui"],
      }),
      body: [
        "# UI/UX 设计规范",
        "",
        "权威来源：`apps/desktop/DESIGN_SYSTEM.md`。",
        "",
        "## 设计基线",
        "",
        "- 白色主背景、黑白灰主色调，简约克制，避免大面积渐变、发光与装饰性图形。",
        "- 复用全局 CSS 变量与 `components/ui` 共用组件，不新建第二套控件体系。",
        "- 字体：系统无衬线；代码使用 SF Mono / Consolas。",
        "- 间距以 4px 为基础单位；圆角：控件 8px、面板 12px、模态 16px。",
        "- 图标使用 Lucide，通常 16px、线宽 1.75。",
        "- 状态必须同时提供文字或图标，不只依靠颜色。",
        "",
        "> 具体变量、布局约束与验收项以 `apps/desktop/DESIGN_SYSTEM.md` 为准。",
      ].join("\n"),
    })
  }

  docs.push({
    path: `${PI_DIR}/standards/review.md`,
    meta: meta({
      id: "standard-review",
      title: "Code Review 规范",
      type: "standard",
      status: "proposed",
      source: rootSources.length > 0 ? rootSources : ["package.json"],
      tags: ["standard", "review"],
    }),
    body: [
      "# Code Review 规范",
      "",
      "- 先核对是否违反 `AGENT.md` 的契约、依赖边界与唯一写者约束。",
      "- 检查错误处理是否按 `UserError` / `ConfigError` / `SessionFailed` 分级。",
      "- 检查文档与代码是否一致，是否引入未验证的行为声明。",
      "- 检查是否新增了禁止的测试文件、无关改动或未锁版依赖。",
      "- 运行 `pnpm typecheck && pnpm lint && pnpm smoke && pnpm build`。",
    ].join("\n"),
  })

  docs.push({
    path: `${PI_DIR}/decisions/ADR-001.md`,
    meta: meta({
      id: "ADR-001",
      title: "ADR-001：使用仓库内 Markdown + YAML 作为项目知识事实源",
      type: "adr",
      status: "verified",
      adrStatus: "accepted",
      source: ["项目级 AI 工程化.md"],
      tags: ["adr", "knowledge-storage"],
    }),
    body: [
      "# ADR-001：使用仓库内 Markdown + YAML 作为项目知识事实源",
      "",
      "- 状态：Accepted",
      `- 日期：${today}`,
      "",
      "## 背景",
      "",
      "项目知识需要跨 Agent、跨模型、跨 IDE 继承，并且可审阅、可版本管理、可追溯到真实代码。",
      "",
      "## 决策",
      "",
      "采用 `.project-intelligence/` 下的 Markdown + YAML frontmatter 作为项目知识唯一事实源，纳入 Git 版本管理；不引入独立数据库或向量库作为基础存储。",
      "",
      "## 影响",
      "",
      "- 知识变更通过 Git diff 审阅与回滚。",
      "- CLI、MCP、Pi 扩展与 Dashboard 都通过 Core API 读写同一套文件。",
      "- 检索优先使用结构化索引与关键词匹配，语义检索仅作为后续补充。",
    ].join("\n"),
  })

  const workflowSource = await existingSources(scan.root, ["项目级 AI 工程化.md", "AGENTS.md", "AGENT.md"])
  const workflowDefs: readonly { readonly name: string; readonly title: string; readonly lines: readonly string[] }[] = [
    { name: "onboarding", title: "新 Agent 接入", lines: ["1. 读取根目录 `AGENTS.md`。", "2. 读取 `.project-intelligence/README.md` 与 `manifest.yaml`。", "3. 执行 `pii context \"<当前任务>\"` 获取任务上下文。", "4. 只按需读取相关模块知识与代码，不一次加载全部知识。"] },
    { name: "feature-development", title: "功能开发", lines: ["1. 执行 `pii context \"<需求>\" --type feature`。", "2. 核对相关模块知识、规范与 ADR。", "3. 阅读真实代码并确认文档是否过期。", "4. 开发完成后执行 `pii validate`，将有长期价值的变化整理为知识提案。"] },
    { name: "bug-fixing", title: "问题修复", lines: ["1. 执行 `pii context \"<问题>\" --type bugfix` 并检索历史经验。", "2. 复现并定位真实原因，不直接相信未经核实的旧结论。", "3. 修复后补充可复用的经验条目（注明来源与关联文件）。"] },
    { name: "code-review", title: "代码评审", lines: ["1. 执行 `pii context \"<变更范围>\" --type review`。", "2. 对照规范、模块约束与 ADR 检查变更。", "3. 运行项目要求的检查命令。"] },
    { name: "knowledge-update", title: "知识更新", lines: ["1. 执行 `pii validate` 获取过时、冲突与缺失证据。", "2. 生成知识变更提案并展示 Diff。", "3. 经确认后写入；未确认内容保持 `proposed`。", "4. 写入后再次执行 `pii validate`。"] },
  ]
  for (const workflow of workflowDefs) {
    docs.push({
      path: `${PI_DIR}/workflows/${workflow.name}.md`,
      meta: meta({
        id: `workflow-${workflow.name}`,
        title: `工作流：${workflow.title}`,
        type: "workflow",
        status: "verified",
        source: workflowSource.length > 0 ? workflowSource : ["AGENTS.md"],
        tags: ["workflow"],
      }),
      body: [`# 工作流：${workflow.title}`, "", ...workflow.lines].join("\n"),
    })
  }

  docs.push({
    path: `${PI_DIR}/README.md`,
    meta: meta({
      id: "pi-readme",
      title: "Project Intelligence 使用说明",
      type: "project",
      status: "verified",
      source: sourceWithFallback,
      tags: ["readme"],
    }),
    body: [
      "# Project Intelligence",
      "",
      "项目智能认知系统：项目知识、模块认知、工程规范、架构决策与开发经验的统一事实源。",
      "",
      "## 目录",
      "",
      "- `manifest.yaml`：项目画像、模块登记与校验配置。",
      "- `project/`：L1 项目全局知识。",
      "- `standards/`：工程规范与设计偏好。",
      "- `modules/`：L2 模块知识。",
      "- `decisions/`：L3 架构决策（ADR）。",
      "- `experiences/`：L3 开发经验。",
      "- `workflows/`：Agent 工作流。",
      "- `proposals/`：待审核知识变更提案。",
      "",
      "## 常用命令",
      "",
      "```bash",
      "pnpm pii status",
      "pnpm pii scan --json",
      "pnpm pii validate --json",
      "pnpm pii context \"<任务描述>\" --type feature",
      "pnpm pii knowledge list",
      "pnpm pii knowledge search \"<关键词>\"",
      "pnpm pii module list",
      "pnpm pii adr list",
      "```",
      "",
      "## 知识状态",
      "",
      "- `verified`：已核对代码或权威文档，可作为项目事实使用。",
      "- `proposed`：AI 或扫描推断，需人工确认后才能视为事实。",
      "- `deprecated`：已过时，不应作为当前实现依据。",
      "- `superseded`：已被其他知识替代。",
    ].join("\n"),
  })

  return docs
}

export async function initProject(rootInput: string, options: { readonly force?: boolean } = {}): Promise<InitResult> {
  const root = path.resolve(rootInput)
  const store = new ProjectIntelligenceStore(root)
  const scan = await scanProject(root)
  const manifest: Manifest = {
    schema_version: 1,
    project: {
      name: scan.name,
      ...(scan.description === undefined ? {} : { description: scan.description }),
    },
    modules: scan.modules,
    settings: {
      stale_days: 180,
      context_budget_chars: 12000,
    },
  }
  const created: string[] = []
  const skipped: string[] = []
  const manifestPath = `${PI_DIR}/manifest.yaml`
  if (options.force === true || !(await store.exists(manifestPath))) {
    await store.writeManifest(manifest)
    created.push(manifestPath)
  } else {
    skipped.push(manifestPath)
  }

  for (const doc of await generateDocs(scan)) {
    if (!options.force && await store.exists(doc.path)) {
      skipped.push(doc.path)
      continue
    }
    await store.writeKnowledge(doc.path, doc)
    created.push(doc.path)
  }

  return { root, created, skipped, manifest, scan }
}
