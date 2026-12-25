import { scanProject } from "./scanner.ts"
import { ProjectIntelligenceStore } from "./store.ts"

export type ImpactReport = {
  readonly changedFiles: readonly string[]
  readonly modules: readonly string[]
  readonly affected: readonly {
    readonly id: string
    readonly title: string
    readonly path: string
    readonly status: string
    readonly reason: string
  }[]
}

/** 根据当前 Git 工作区变更，列出可能受影响、需要重新核对的项目知识。 */
export async function analyzeImpact(root: string): Promise<ImpactReport> {
  const store = new ProjectIntelligenceStore(root)
  const scan = await scanProject(root)
  const manifest = await store.readManifest()
  const docs = await store.listKnowledge()
  const changed = scan.git.changedFiles.filter(file => !file.startsWith(".project-intelligence/"))
  const modules = new Set<string>()
  for (const module of manifest.modules) {
    if (changed.some(file => file === module.path || file.startsWith(`${module.path}/`))) modules.add(module.id)
  }
  const affected: ImpactReport["affected"][number][] = []
  for (const doc of docs) {
    const reasons: string[] = []
    const related = new Set([...(doc.meta.related_files ?? []), ...doc.meta.source])
    const directFiles = changed.filter(file => related.has(file))
    const directoryFiles = changed.filter(file => !related.has(file) && [...related].some(item => item.endsWith("/") && file.startsWith(item)))
    if (directFiles.length > 0) reasons.push(`直接关联文件变更：${directFiles.join(", ")}`)
    if (directoryFiles.length > 0) reasons.push(`关联目录变更：${directoryFiles.join(", ")}`)
    const docModules = doc.meta.related_modules ?? []
    const touchedModules = docModules.filter(module => modules.has(module))
    if (touchedModules.length > 0) reasons.push(`关联模块变更：${touchedModules.join(", ")}`)
    if (reasons.length === 0) continue
    affected.push({ id: doc.meta.id, title: doc.meta.title, path: doc.path, status: doc.meta.status, reason: reasons.join("；") })
  }
  return { changedFiles: changed, modules: [...modules].sort(), affected: affected.sort((a, b) => a.path.localeCompare(b.path)) }
}
