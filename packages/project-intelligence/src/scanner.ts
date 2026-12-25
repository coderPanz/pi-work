import { execFileSync } from "node:child_process"
import { readFile, readdir, stat } from "node:fs/promises"
import path from "node:path"
import { parseYamlObject } from "./frontmatter.ts"
import type { ModuleEntry, ModuleKind, ProjectScan } from "./types.ts"

const SKIP = new Set([
  "node_modules", ".git", "dist", "build", "release", "coverage", ".next", ".cache", "out",
  ".pnpm-store", ".project-intelligence", ".data-test",
])

const MODULE_DESCRIPTIONS: Readonly<Record<string, string>> = {
  core: "纯 Node 运行时层：Harness、存储、会话、审批、Git 与 IPC 路由。",
  "shared-types": "IPC、帧协议、领域模型与知识库契约类型。",
  "shared-docs": "app.* 业务文档定义。",
  coding: "本机文件与 shell 工具、工作区路径边界、三档审批与项目上下文注入。",
  kb: "本地文档知识库：原文快照、Wiki、引用、词法检索与 lint。",
  toolsmith: "工具自举扩展（占位）。",
  smartui: "模型生成界面扩展（占位）。",
  desktop: "Electron 主进程、preload、React 渲染进程与 SubApp 平台。",
  cli: "与桌面主进程共用 @pi/core 的终端入口。",
  web: "桌面主对话的网页搜索扩展。",
  intelligence: "Project Intelligence 的 Pi 扩展接入层（工具与 PromptSection）。",
  "project-intelligence": "项目级 AI 工程化与智能认知系统 Core 与本地 Dashboard SubApp 源码。",
}

const readJson = async (file: string): Promise<Record<string, unknown> | undefined> => {
  try {
    const value = JSON.parse(await readFile(file, "utf8")) as unknown
    return typeof value === "object" && value !== null && !Array.isArray(value) ? value as Record<string, unknown> : undefined
  } catch {
    return undefined
  }
}

const isDirectory = async (target: string): Promise<boolean> => {
  try { return (await stat(target)).isDirectory() } catch { return false }
}

const moduleIdFromName = (name: string): string => {
  const withoutScope = name.startsWith("@") ? name.slice(name.indexOf("/") + 1) : name
  return withoutScope.replace(/^ext-/, "").replaceAll("/", "-")
}

const moduleKind = (relativePath: string): ModuleKind => {
  if (relativePath.startsWith("apps/")) return "app"
  if (relativePath.startsWith("packages/extensions/")) return "extension"
  return "package"
}

const workspacePatterns = async (root: string): Promise<readonly string[]> => {
  const file = path.join(root, "pnpm-workspace.yaml")
  try {
    const raw = parseYamlObject(await readFile(file, "utf8"))
    const packages = raw["packages"]
    if (Array.isArray(packages) && packages.every(item => typeof item === "string")) return packages as string[]
  } catch {
    // 非 pnpm 工作区时回退到常见目录。
  }
  return ["apps/*", "packages/*", "packages/extensions/*"]
}

const expandPattern = async (root: string, pattern: string): Promise<readonly string[]> => {
  const normalized = pattern.replace(/\/$/, "")
  if (!normalized.endsWith("/*")) {
    return (await isDirectory(path.join(root, normalized))) ? [normalized] : []
  }
  const base = normalized.slice(0, -2)
  try {
    const entries = await readdir(path.join(root, base), { withFileTypes: true })
    return entries.filter(entry => entry.isDirectory()).map(entry => `${base}/${entry.name}`).sort()
  } catch {
    return []
  }
}

const readTextIfExists = async (file: string): Promise<string | undefined> => {
  try { return await readFile(file, "utf8") } catch { return undefined }
}

const git = (root: string, args: readonly string[]): string | undefined => {
  try {
    return execFileSync("git", args, { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], timeout: 3000 }).trimEnd()
  } catch {
    return undefined
  }
}

export async function scanProject(rootInput: string): Promise<ProjectScan> {
  const root = path.resolve(rootInput)
  const pkg = await readJson(path.join(root, "package.json"))
  const name = typeof pkg?.["name"] === "string" ? pkg["name"] : path.basename(root)
  const description = typeof pkg?.["description"] === "string" ? pkg["description"] : undefined
  const version = typeof pkg?.["version"] === "string" ? pkg["version"] : undefined
  const packageManager = typeof pkg?.["packageManager"] === "string" ? pkg["packageManager"] : undefined
  const scriptsRaw = pkg?.["scripts"]
  const scripts: Record<string, string> = {}
  if (typeof scriptsRaw === "object" && scriptsRaw !== null && !Array.isArray(scriptsRaw)) {
    for (const [key, value] of Object.entries(scriptsRaw as Record<string, unknown>)) {
      if (typeof value === "string") scripts[key] = value
    }
  }

  let topLevel: string[] = []
  try {
    const entries = await readdir(root, { withFileTypes: true })
    topLevel = entries
      .filter(entry => !SKIP.has(entry.name))
      .map(entry => entry.isDirectory() ? `${entry.name}/` : entry.name)
      .sort()
  } catch {
    topLevel = []
  }

  const patterns = await workspacePatterns(root)
  const modulePaths = new Set<string>()
  for (const pattern of patterns) for (const item of await expandPattern(root, pattern)) modulePaths.add(item)

  const modules: ModuleEntry[] = []
  const packageNameToId = new Map<string, string>()
  const dependencyEdges: { readonly from: string; readonly to: string }[] = []
  const rawDependencies: { readonly fromId: string; readonly names: readonly string[] }[] = []

  for (const relativePath of [...modulePaths].sort()) {
    const modulePackage = await readJson(path.join(root, relativePath, "package.json"))
    if (modulePackage === undefined) continue
    const packageName = typeof modulePackage["name"] === "string" ? modulePackage["name"] : relativePath
    const id = moduleIdFromName(packageName)
    const moduleDescription = typeof modulePackage["description"] === "string"
      ? modulePackage["description"]
      : MODULE_DESCRIPTIONS[id]
    modules.push({
      id,
      name: packageName,
      path: relativePath,
      kind: moduleKind(relativePath),
      ...(moduleDescription === undefined ? {} : { description: moduleDescription }),
    })
    packageNameToId.set(packageName, id)
    const deps = modulePackage["dependencies"]
    if (typeof deps === "object" && deps !== null && !Array.isArray(deps)) {
      rawDependencies.push({ fromId: id, names: Object.keys(deps as Record<string, unknown>) })
    }
  }

  for (const { fromId, names } of rawDependencies) {
    for (const dependencyName of names) {
      const to = packageNameToId.get(dependencyName)
      if (to !== undefined && to !== fromId) dependencyEdges.push({ from: fromId, to })
    }
  }

  const agentsFiles: string[] = []
  for (const candidate of ["AGENTS.md", "AGENT.md", "CLAUDE.md"]) {
    if ((await readTextIfExists(path.join(root, candidate))) !== undefined) agentsFiles.push(candidate)
  }

  const readme = await readTextIfExists(path.join(root, "README.md"))
  const readmeTitle = readme?.split("\n").find(line => line.startsWith("# "))?.replace(/^#\s+/, "").trim()

  const branch = git(root, ["rev-parse", "--abbrev-ref", "HEAD"])
  const statusText = git(root, ["status", "--porcelain"])
  const changedFiles = statusText === undefined
    ? []
    : statusText.split("\n").filter(Boolean).map(line => line.slice(3).trim()).filter(Boolean)
  const logText = git(root, ["log", "-5", "--pretty=format:%h%x09%s"])
  const lastCommits = logText === undefined
    ? []
    : logText.split("\n").filter(Boolean).map(line => {
        const [hash = "", ...rest] = line.split("\t")
        return { hash, subject: rest.join("\t") }
      })

  return {
    root,
    name,
    ...(version === undefined ? {} : { version }),
    ...(description === undefined ? {} : { description }),
    ...(packageManager === undefined ? {} : { packageManager }),
    scripts,
    topLevel,
    modules,
    dependencies: dependencyEdges,
    agentsFiles,
    ...(readmeTitle === undefined ? {} : { readmeTitle }),
    git: {
      available: branch !== undefined,
      ...(branch === undefined ? {} : { branch }),
      changedFiles,
      lastCommits,
    },
    scannedAt: new Date().toISOString(),
  }
}
