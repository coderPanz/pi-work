import { lstat, readFile, readdir, realpath } from "node:fs/promises"
import path from "node:path"

import type { BrowserWindow } from "electron"
import type { SubappDiagnosticEvent, SubappPackageManifest } from "@pi/shared-types"
import { verifySubappPackage } from "./package-store.ts"
import type { SubappPackageTrustStore } from "./package-trust.ts"

/** 子应用只占据右侧 Agent 工作区；尺寸与 renderer 侧栏状态保持一致。 */
const compactSidebarWidth = 64
const expandedSidebarWidth = 264
export const subappWorkspaceBounds = (window: BrowserWindow, sidebarCollapsed: boolean, browserVisible = false): { x: number; y: number; width: number; height: number } => {
  const { width, height } = window.getContentBounds()
  const x = sidebarCollapsed ? compactSidebarWidth : expandedSidebarWidth
  const y = 0
  const inset = 8
  return {
    x: x + inset,
    y: y + inset,
    width: Math.max(1, (browserVisible ? Math.floor((width - x) / 2) : width - x) - inset * 2),
    height: Math.max(1, height - y - inset * 2),
  }
}

/** 审计记录保留写入时的真实来源，主窗口不能把它们统一改写为 host。 */
export const isDiagnosticSource = (value: unknown): value is NonNullable<SubappDiagnosticEvent["source"]> =>
  value === "host" || value === "subapp" || value === "agent" || value === "ui" || value === "service"

export const compareSemver = (left: string, right: string): number => {
  const parse = (value: string): readonly number[] => value.split("-")[0]!.split(".").map(Number)
  const [a, b] = [parse(left), parse(right)]
  for (let index = 0; index < 3; index += 1) { const delta = (a[index] ?? 0) - (b[index] ?? 0); if (delta !== 0) return delta }
  return 0
}

export const resolvePackage = async (dataRoot: string, reference: { packageId: string; packageVersion: string; packageHash: string }, trust: SubappPackageTrustStore): Promise<{ directory: string; manifest: SubappPackageManifest }> => {
  const directory = path.join(path.resolve(dataRoot), "subapps", "packages", reference.packageId, "versions", reference.packageVersion)
  const { manifest } = await verifySubappPackage(directory, reference, trust)
  return { directory, manifest }
}

export const sourceDirectoryInWorkspace = async (workspaceRoot: string, sourceDirectory: string): Promise<string | undefined> => {
  try {
    const workspace = await realpath(workspaceRoot)
    const sourceRoot = path.join(workspace, "subapps")
    const rootInfo = await lstat(sourceRoot)
    if (!rootInfo.isDirectory() || rootInfo.isSymbolicLink() || await realpath(sourceRoot) !== sourceRoot) return undefined
    const source = await realpath(sourceDirectory)
    const sourceInfo = await lstat(source)
    if (!sourceInfo.isDirectory()) return undefined
    const relative = path.relative(sourceRoot, source)
    if (relative === "" || relative === ".." || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) return undefined
    return path.join("subapps", relative).split(path.sep).join("/")
  } catch {
    return undefined
  }
}

export const resolveWorkspaceSubappSource = async (workspaceRoot: string, sourceDirectory: string, packageId: string): Promise<string | undefined> => {
  const parts = sourceDirectory.split("/")
  if (!sourceDirectory.startsWith("subapps/") || sourceDirectory.includes("\\") || parts.length < 2 || parts.some(part => part === "" || part === "." || part === "..")) return undefined
  try {
    const workspace = await realpath(workspaceRoot)
    const sourceRoot = path.join(workspace, "subapps")
    const rootInfo = await lstat(sourceRoot)
    if (!rootInfo.isDirectory() || rootInfo.isSymbolicLink() || await realpath(sourceRoot) !== sourceRoot) return undefined
    const source = path.resolve(workspace, ...parts)
    const relative = path.relative(sourceRoot, source)
    if (relative === "" || relative === ".." || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) return undefined
    const sourceInfo = await lstat(source)
    if (!sourceInfo.isDirectory() || sourceInfo.isSymbolicLink() || await realpath(source) !== source) return undefined
    const manifest = await readFile(path.join(source, "manifest.json"), "utf8").then(value => JSON.parse(value) as { packageId?: unknown }).catch(() => undefined)
    return manifest?.packageId === packageId ? source : undefined
  } catch {
    return undefined
  }
}

export const findWorkspaceSubappSources = async (workspaceRoot: string, packageId: string): Promise<string[]> => {
  const workspace = await realpath(workspaceRoot).catch(() => undefined)
  if (workspace === undefined) return []
  const root = path.join(workspace, "subapps")
  const rootInfo = await lstat(root).catch(() => undefined)
  if (rootInfo === undefined || !rootInfo.isDirectory() || rootInfo.isSymbolicLink() || await realpath(root).catch(() => undefined) !== root) return []

  const matches: string[] = []
  const visit = async (directory: string, relativeParts: readonly string[], depth: number): Promise<void> => {
    if (matches.length > 1 || depth > 16) return
    const entries = await readdir(directory, { withFileTypes: true }).catch(() => undefined)
    if (entries === undefined) return
    const manifestEntry = entries.find(entry => entry.name === "manifest.json" && entry.isFile())
    if (manifestEntry !== undefined) {
      const manifest = await readFile(path.join(directory, manifestEntry.name), "utf8").then(value => JSON.parse(value) as { packageId?: unknown }).catch(() => undefined)
      if (manifest?.packageId === packageId) matches.push(path.posix.join("subapps", ...relativeParts))
      return
    }
    for (const entry of entries) {
      if (!entry.isDirectory() || [".git", "node_modules", "dist", "build"].includes(entry.name)) continue
      await visit(path.join(directory, entry.name), [...relativeParts, entry.name], depth + 1)
      if (matches.length > 1) return
    }
  }
  await visit(root, [], 0)
  return matches
}
