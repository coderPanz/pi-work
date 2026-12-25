import { parseDocument, stringify } from "yaml"
import type { AdrStatus, KnowledgeMeta, KnowledgeStatus, KnowledgeType } from "./types.ts"
import { ADR_STATUSES, KNOWLEDGE_STATUSES, KNOWLEDGE_TYPES } from "./types.ts"

const FRONTMATTER = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?/

const stringArray = (value: unknown, field: string): readonly string[] => {
  if (!Array.isArray(value) || value.some(item => typeof item !== "string")) throw new Error(`${field} 必须是字符串数组。`)
  return value as string[]
}

const optionalStringArray = (value: unknown, field: string): readonly string[] | undefined => {
  if (value === undefined || value === null) return undefined
  return stringArray(value, field)
}

const requiredString = (value: unknown, field: string): string => {
  if (typeof value !== "string" || value.trim() === "") throw new Error(`${field} 必须是非空字符串。`)
  return value
}

export function parseFrontmatter(text: string): { readonly data: Record<string, unknown>; readonly body: string } {
  const match = FRONTMATTER.exec(text)
  if (match === null) throw new Error("缺少 YAML frontmatter。")
  const document = parseDocument(match[1] ?? "")
  if (document.errors.length > 0) throw new Error(`frontmatter 解析失败：${document.errors[0]?.message ?? "未知错误"}`)
  const data = document.toJS() as unknown
  if (typeof data !== "object" || data === null || Array.isArray(data)) throw new Error("frontmatter 必须是对象。")
  return { data: data as Record<string, unknown>, body: text.slice(match[0].length).replace(/^\s+/, "") }
}

export function parseKnowledgeMeta(data: Record<string, unknown>, fallbackId?: string): KnowledgeMeta {
  const id = typeof data["id"] === "string" && data["id"].trim() !== "" ? data["id"] : fallbackId
  if (id === undefined) throw new Error("缺少 id。")
  const type = requiredString(data["type"], "type")
  if (!(KNOWLEDGE_TYPES as readonly string[]).includes(type)) throw new Error(`无效的 type：${type}`)
  const status = requiredString(data["status"], "status")
  if (!(KNOWLEDGE_STATUSES as readonly string[]).includes(status)) throw new Error(`无效的 status：${status}`)
  const source = data["source"] === undefined ? [] : stringArray(data["source"], "source")
  const created = requiredString(data["created_at"], "created_at")
  const updated = requiredString(data["updated_at"], "updated_at")
  const adrStatusRaw = data["adr_status"]
  if (adrStatusRaw !== undefined && (typeof adrStatusRaw !== "string" || !(ADR_STATUSES as readonly string[]).includes(adrStatusRaw))) throw new Error(`无效的 adr_status：${String(adrStatusRaw)}`)
  const meta: KnowledgeMeta = {
    id,
    title: requiredString(data["title"], "title"),
    type: type as KnowledgeType,
    status: status as KnowledgeStatus,
    ...(typeof adrStatusRaw === "string" ? { adr_status: adrStatusRaw as AdrStatus } : {}),
    source,
    created_at: created,
    updated_at: updated,
    ...(typeof data["verified_at"] === "string" ? { verified_at: data["verified_at"] } : {}),
    ...(typeof data["superseded_by"] === "string" ? { superseded_by: data["superseded_by"] } : {}),
  }
  const relatedModules = optionalStringArray(data["related_modules"], "related_modules")
  const relatedFiles = optionalStringArray(data["related_files"], "related_files")
  const supersedes = optionalStringArray(data["supersedes"], "supersedes")
  const tags = optionalStringArray(data["tags"], "tags")
  return {
    ...meta,
    ...(relatedModules === undefined ? {} : { related_modules: relatedModules }),
    ...(relatedFiles === undefined ? {} : { related_files: relatedFiles }),
    ...(supersedes === undefined ? {} : { supersedes }),
    ...(tags === undefined ? {} : { tags }),
  }
}

export function parseKnowledgeDocument(text: string, fallbackId?: string): { readonly meta: KnowledgeMeta; readonly body: string } {
  const { data, body } = parseFrontmatter(text)
  return { meta: parseKnowledgeMeta(data, fallbackId), body }
}

export function serializeKnowledgeDocument(meta: KnowledgeMeta, body: string): string {
  const ordered: Record<string, unknown> = {
    id: meta.id,
    title: meta.title,
    type: meta.type,
    status: meta.status,
    ...(meta.adr_status === undefined ? {} : { adr_status: meta.adr_status }),
    source: [...meta.source],
    ...(meta.related_modules === undefined ? {} : { related_modules: [...meta.related_modules] }),
    ...(meta.related_files === undefined ? {} : { related_files: [...meta.related_files] }),
    created_at: meta.created_at,
    updated_at: meta.updated_at,
    ...(meta.verified_at === undefined ? {} : { verified_at: meta.verified_at }),
    ...(meta.supersedes === undefined ? {} : { supersedes: [...meta.supersedes] }),
    ...(meta.superseded_by === undefined ? {} : { superseded_by: meta.superseded_by }),
    ...(meta.tags === undefined ? {} : { tags: [...meta.tags] }),
  }
  const yaml = stringify(ordered, { lineWidth: 0 }).trimEnd()
  return `---\n${yaml}\n---\n\n${body.trim()}\n`
}

export function parseYamlObject(text: string): Record<string, unknown> {
  const document = parseDocument(text)
  if (document.errors.length > 0) throw new Error(`YAML 解析失败：${document.errors[0]?.message ?? "未知错误"}`)
  const value = document.toJS() as unknown
  if (typeof value !== "object" || value === null || Array.isArray(value)) throw new Error("YAML 顶层必须是对象。")
  return value as Record<string, unknown>
}
