import { stat } from "node:fs/promises"
import path from "node:path"
import { parseKnowledgeDocument } from "./frontmatter.ts"
import { PI_DIR, ProjectIntelligenceStore } from "./store.ts"
import type { KnowledgeDoc, Manifest, ValidationIssue, ValidationReport } from "./types.ts"

const today = (): string => new Date().toISOString().slice(0, 10)

const daysBetween = (from: string, to: string): number | undefined => {
  const start = Date.parse(from)
  const end = Date.parse(to)
  if (Number.isNaN(start) || Number.isNaN(end)) return undefined
  return Math.floor((end - start) / 86_400_000)
}

export async function validateProject(root: string): Promise<ValidationReport> {
  const store = new ProjectIntelligenceStore(root)
  const issues: ValidationIssue[] = []
  const add = (issue: ValidationIssue): void => { issues.push(issue) }

  let manifest: Manifest | undefined
  try {
    manifest = await store.readManifest()
  } catch (error) {
    add({
      severity: "error",
      code: "manifest.invalid",
      path: `${PI_DIR}/manifest.yaml`,
      message: error instanceof Error ? error.message : "manifest 读取失败。",
      suggestion: "运行 pii init 重新生成 manifest。",
    })
  }

  const moduleIds = new Set(manifest?.modules.map(module => module.id) ?? [])
  if (manifest !== undefined) {
    const seenModules = new Set<string>()
    for (const module of manifest.modules) {
      if (seenModules.has(module.id)) {
        add({ severity: "error", code: "manifest.duplicate_module", path: `${PI_DIR}/manifest.yaml`, message: `模块 id 重复：${module.id}`, suggestion: "删除或合并重复模块条目。" })
      }
      seenModules.add(module.id)
      if (!(await store.exists(module.path))) {
        add({
          severity: "error",
          code: "module.path_missing",
          path: `${PI_DIR}/manifest.yaml`,
          message: `模块 ${module.id} 声明的路径不存在：${module.path}`,
          evidence: `stat(${module.path}) 失败`,
          suggestion: "更新 manifest 中的模块路径，或移除已废弃模块。",
        })
      }
    }
  }

  const files = await store.listKnowledgeFiles()
  const docs: KnowledgeDoc[] = []
  for (const file of files) {
    try {
      const parsed = parseKnowledgeDocument(await store.readText(file), path.basename(file, ".md"))
      docs.push({ meta: parsed.meta, body: parsed.body, path: file })
    } catch (error) {
      add({
        severity: "error",
        code: "document.invalid",
        path: file,
        message: error instanceof Error ? error.message : "知识文档解析失败。",
        suggestion: "按模板补齐 YAML frontmatter，并确认字段类型正确。",
      })
    }
  }

  const ids = new Map<string, string>()
  const titles = new Map<string, string>()
  for (const doc of docs) {
    const { meta, path: docPath, body } = doc
    const previousId = ids.get(meta.id)
    if (previousId !== undefined) {
      add({
        severity: "error",
        code: "knowledge.duplicate_id",
        path: docPath,
        message: `知识 id 重复：${meta.id}（已存在于 ${previousId}）`,
        evidence: `${previousId} ↔ ${docPath}`,
        suggestion: "合并重复知识或重新分配 id。",
      })
    }
    ids.set(meta.id, docPath)

    const previousTitle = titles.get(meta.title)
    if (previousTitle !== undefined) {
      add({
        severity: "warning",
        code: "knowledge.duplicate_title",
        path: docPath,
        message: `知识标题重复：${meta.title}`,
        evidence: `${previousTitle} ↔ ${docPath}`,
        suggestion: "确认是否重复建档；若主题不同请改标题。",
      })
    }
    titles.set(meta.title, docPath)

    if (body.trim() === "") {
      add({ severity: "warning", code: "knowledge.empty_body", path: docPath, message: "知识正文为空。", suggestion: "补充正文或删除该文档。" })
    }

    if (meta.type !== "adr" && meta.source.length === 0) {
      add({
        severity: "warning",
        code: "knowledge.missing_source",
        path: docPath,
        message: "关键知识缺少 source 来源。",
        suggestion: "补充 source 中的真实文件路径或明确标记为待补充。",
      })
    }

    for (const source of meta.source) {
      if (!(await store.exists(source))) {
        add({
          severity: "error",
          code: "knowledge.source_missing",
          path: docPath,
          message: `来源文件不存在：${source}`,
          evidence: `stat(${source}) 失败`,
          suggestion: "更新 source 路径，或将该知识标记为 deprecated/superseded。",
        })
      }
    }

    for (const file of meta.related_files ?? []) {
      if (!(await store.exists(file))) {
        add({
          severity: "error",
          code: "knowledge.related_file_missing",
          path: docPath,
          message: `关联代码文件不存在：${file}`,
          evidence: `stat(${file}) 失败`,
          suggestion: "更新 related_files，或重新验证该知识是否仍然成立。",
        })
      }
    }

    for (const moduleId of meta.related_modules ?? []) {
      if (!moduleIds.has(moduleId)) {
        add({
          severity: "warning",
          code: "knowledge.unknown_module",
          path: docPath,
          message: `关联模块未在 manifest 中登记：${moduleId}`,
          suggestion: "在 manifest.modules 中登记模块，或修正 related_modules。",
        })
      }
    }

    if (meta.type === "adr" && meta.adr_status === undefined) {
      add({
        severity: "warning",
        code: "adr.missing_status",
        path: docPath,
        message: "ADR 缺少 adr_status。",
        suggestion: "补充 adr_status：proposed / accepted / rejected / deprecated / superseded。",
      })
    }

    if (meta.status === "verified" && meta.verified_at !== undefined) {
      for (const source of meta.source) {
        try {
          const info = await stat(store.pathOf(source))
          const modified = info.mtime.toISOString().slice(0, 10)
          if (modified > meta.verified_at) {
            add({
              severity: "warning",
              code: "knowledge.source_newer",
              path: docPath,
              message: `来源文件在知识验证之后被修改：${source}`,
              evidence: `source mtime=${modified} > verified_at=${meta.verified_at}`,
              suggestion: "重新核对来源与知识内容，确认后更新 verified_at 或修订知识。",
            })
          }
        } catch {
          // 来源缺失由上面的 source_missing 检查报告。
        }
      }
    }

    if (meta.status === "verified" && manifest !== undefined) {
      if (meta.verified_at === undefined) {
        add({
          severity: "warning",
          code: "knowledge.verified_missing_date",
          path: docPath,
          message: "状态为 verified 但缺少 verified_at。",
          suggestion: "补充最后验证日期。",
        })
      } else {
        const age = daysBetween(meta.verified_at, today())
        if (age !== undefined && age > manifest.settings.stale_days) {
          add({
            severity: "warning",
            code: "knowledge.stale",
            path: docPath,
            message: `知识已 ${age} 天未验证，超过阈值 ${manifest.settings.stale_days} 天。`,
            evidence: `verified_at=${meta.verified_at}`,
            suggestion: "重新核对代码与来源，确认后更新 verified_at；若已失效则标记 deprecated。",
          })
        }
      }
    }

    if (meta.status === "superseded") {
      if (meta.superseded_by === undefined) {
        add({
          severity: "error",
          code: "knowledge.superseded_without_target",
          path: docPath,
          message: "状态为 superseded 但缺少 superseded_by。",
          suggestion: "填写替代该知识的 id。",
        })
      } else if (!ids.has(meta.superseded_by) && !(await store.listKnowledge()).some(item => item.meta.id === meta.superseded_by)) {
        add({
          severity: "error",
          code: "knowledge.superseded_target_missing",
          path: docPath,
          message: `superseded_by 指向不存在的知识：${meta.superseded_by}`,
          suggestion: "修正 superseded_by 或补充目标知识。",
        })
      }
    }

    for (const superseded of meta.supersedes ?? []) {
      if (!(await store.listKnowledge()).some(item => item.meta.id === superseded)) {
        add({
          severity: "warning",
          code: "knowledge.supersedes_missing",
          path: docPath,
          message: `supersedes 指向不存在的知识：${superseded}`,
          suggestion: "核对被替代知识的 id。",
        })
      }
    }
  }

  const errors = issues.filter(issue => issue.severity === "error").length
  const warnings = issues.filter(issue => issue.severity === "warning").length
  return { ok: errors === 0, checked: docs.length, errors, warnings, issues }
}
