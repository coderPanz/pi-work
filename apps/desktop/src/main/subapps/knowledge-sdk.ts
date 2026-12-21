import { isImageMimeType, isKnowledgeHash, isKnowledgeId, KNOWLEDGE_LIMITS } from "@pi/shared-types"
import type { SubappCapabilityName, SubappInstallation, SubappSdkOperation, SubappSdkRequest } from "@pi/shared-types"
import type { SubappKnowledgeGateway } from "./knowledge-gateway.ts"
import { SubappPackageError } from "./package-store.ts"

export const knowledgeOperations: ReadonlySet<SubappSdkOperation> = new Set([
  "knowledge.list", "knowledge.cards", "knowledge.search", "knowledge.read", "knowledge.saveDocument", "knowledge.deleteDocument",
  "knowledge.folders", "knowledge.createFolder", "knowledge.saveImage", "knowledge.readImage",
  "knowledge.organizer.list", "knowledge.organizer.enable", "knowledge.organizer.onDemand", "knowledge.organizer.configure",
  "knowledge.organizer.enqueue", "knowledge.organizer.apply", "knowledge.organizer.dismiss",
])

const knowledgePayload = (value: unknown, allowed: readonly string[]): Record<string, unknown> => {
  if (typeof value !== "object" || value === null || Array.isArray(value) || Object.keys(value).some(key => !allowed.includes(key)))
    throw new SubappPackageError("知识库请求参数无效。")
  return value as Record<string, unknown>
}

const knowledgeText = (value: unknown, message: string): string => {
  if (typeof value !== "string") throw new SubappPackageError(message)
  return value
}

const knowledgeId = (value: unknown): string => {
  const id = knowledgeText(value, "知识库 ID 无效。")
  if (!isKnowledgeId(id)) throw new SubappPackageError("知识库 ID 无效。")
  return id
}

const knowledgeOffset = (value: unknown): number => {
  if (value === undefined) return 0
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0 || value > KNOWLEDGE_LIMITS.maxOffset) throw new SubappPackageError("知识库分页位置无效。")
  return value
}

export const dispatchSubappKnowledge = async (gateway: SubappKnowledgeGateway | undefined, input: {
  installation: SubappInstallation
  request: SubappSdkRequest
  signal?: AbortSignal
}): Promise<unknown> => {
  const { installation, request } = input
  const operation = request.operation
  const write = operation === "knowledge.saveDocument" || operation === "knowledge.deleteDocument" || operation === "knowledge.createFolder" || operation === "knowledge.saveImage"
  const organizing = operation.startsWith("knowledge.organizer.")
  const capabilities: SubappCapabilityName[] = organizing
    ? operation === "knowledge.organizer.enable" || operation === "knowledge.organizer.onDemand" || operation === "knowledge.organizer.configure"
      ? ["knowledge.organize"]
      : operation === "knowledge.organizer.apply" ? ["knowledge.organize", "knowledge.query", "knowledge.write"] : ["knowledge.organize", "knowledge.query"]
    : write ? ["knowledge.write"] : ["knowledge.query"]
  if (capabilities.some(capability => !installation.grant.capabilities.includes(capability)))
    throw new SubappPackageError(`用户未授予 ${capabilities.find(capability => !installation.grant.capabilities.includes(capability))} capability。`)
  if (gateway === undefined) throw new SubappPackageError("当前运行模式不支持知识库。")
  input.signal?.throwIfAborted()
  const payload = request.payload
  let result: unknown
  switch (operation) {
    case "knowledge.list": {
      const args = knowledgePayload(payload, ["offset"])
      result = await gateway.list(knowledgeOffset(args["offset"]), input.signal)
      break
    }
    case "knowledge.cards": {
      const args = knowledgePayload(payload, ["offset"])
      result = await gateway.cards(knowledgeOffset(args["offset"]))
      break
    }
    case "knowledge.search": {
      const args = knowledgePayload(payload, ["query"])
      const query = knowledgeText(args["query"], "知识库查询无效。")
      if (!query.trim() || query.length > KNOWLEDGE_LIMITS.maxQueryChars) throw new SubappPackageError("请输入不超过 200 字的查询。")
      result = await gateway.search(query, input.signal)
      break
    }
    case "knowledge.read": {
      const args = knowledgePayload(payload, ["kind", "id", "hash"])
      const kind = args["kind"]
      if (kind !== "source" && kind !== "wiki" && kind !== "document") throw new SubappPackageError("无效的知识类型。")
      const hash = args["hash"]
      if (hash !== undefined && !isKnowledgeHash(hash)) throw new SubappPackageError("资料版本无效。")
      result = await gateway.read({ kind, id: knowledgeId(args["id"]), ...(typeof hash === "string" ? { hash } : {}) })
      break
    }
    case "knowledge.saveDocument": {
      const args = knowledgePayload(payload, ["id", "revision", "title", "content", "folderId"])
      const id = args["id"] === undefined ? undefined : knowledgeId(args["id"])
      const revision = args["revision"] === undefined ? undefined : knowledgeId(args["revision"])
      const folderId = args["folderId"]
      if (folderId !== undefined && folderId !== null) knowledgeId(folderId)
      const title = knowledgeText(args["title"], "文档标题必须是字符串。")
      const content = knowledgeText(args["content"], "文档正文必须是字符串。")
      if (Buffer.byteLength(content, "utf8") > KNOWLEDGE_LIMITS.documentBytes) throw new SubappPackageError("文档正文不能超过 128 KiB。")
      result = await gateway.saveDocument({ title, content, ...(id === undefined ? {} : { id }), ...(revision === undefined ? {} : { revision }), ...(folderId === undefined ? {} : { folderId: folderId as string | null }) })
      break
    }
    case "knowledge.deleteDocument": {
      const args = knowledgePayload(payload, ["id", "revision"])
      await gateway.deleteDocument(knowledgeId(args["id"]), knowledgeId(args["revision"]))
      result = undefined
      break
    }
    case "knowledge.folders":
      knowledgePayload(payload, [])
      result = await gateway.folders()
      break
    case "knowledge.createFolder": {
      const args = knowledgePayload(payload, ["name"])
      const name = knowledgeText(args["name"], "文件夹名称必须是字符串。")
      if (!name.trim() || name.length > KNOWLEDGE_LIMITS.maxFolderNameChars) throw new SubappPackageError("文件夹名称须为 1–100 字。")
      result = await gateway.createFolder(name)
      break
    }
    case "knowledge.saveImage": {
      const args = knowledgePayload(payload, ["image"])
      const image = knowledgePayload(args["image"], ["type", "mimeType", "data"])
      if (image["type"] !== "image" || !isImageMimeType(image["mimeType"]) || typeof image["data"] !== "string" || image["data"].length > Math.ceil(KNOWLEDGE_LIMITS.maxImageBytes / 3) * 4)
        throw new SubappPackageError("图片格式无效或超过 5 MiB。")
      result = await gateway.saveImage({ type: "image", mimeType: image["mimeType"], data: image["data"] })
      break
    }
    case "knowledge.readImage": {
      const args = knowledgePayload(payload, ["path"])
      result = await gateway.readImage(knowledgeText(args["path"], "图片引用无效。"))
      break
    }
    case "knowledge.organizer.list":
      knowledgePayload(payload, [])
      result = await gateway.organizer.list()
      break
    case "knowledge.organizer.enable":
    case "knowledge.organizer.onDemand": {
      const args = knowledgePayload(payload, ["enabled"])
      if (typeof args["enabled"] !== "boolean") throw new SubappPackageError("整理设置无效。")
      if (operation === "knowledge.organizer.enable") await gateway.organizer.enable(args["enabled"])
      else await gateway.organizer.onDemand(args["enabled"])
      result = undefined
      break
    }
    case "knowledge.organizer.configure": {
      const args = knowledgePayload(payload, ["modelId", "dailyTokenLimit"])
      const modelId = args["modelId"]
      const limit = args["dailyTokenLimit"]
      if (modelId !== undefined && (typeof modelId !== "string" || !modelId.trim() || modelId.length > 200)) throw new SubappPackageError("整理模型无效。")
      if (typeof limit !== "number" || !Number.isSafeInteger(limit) || limit < 0 || limit > KNOWLEDGE_LIMITS.maxOrganizerDailyTokens) throw new SubappPackageError("每日 Token 限额无效。")
      await gateway.organizer.configure(typeof modelId === "string" ? modelId : undefined, limit)
      result = undefined
      break
    }
    case "knowledge.organizer.enqueue":
    case "knowledge.organizer.apply":
    case "knowledge.organizer.dismiss": {
      const args = knowledgePayload(payload, ["id"])
      const id = knowledgeId(args["id"])
      if (operation === "knowledge.organizer.enqueue") await gateway.organizer.enqueue(id)
      else if (operation === "knowledge.organizer.apply") await gateway.organizer.apply(id)
      else await gateway.organizer.dismiss(id)
      result = undefined
      break
    }
    default:
      throw new SubappPackageError("该知识库 SDK 操作尚未启用。")
  }
  input.signal?.throwIfAborted()
  return result
}

