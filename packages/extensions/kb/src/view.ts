import type { KnowledgeDocument, KnowledgeRelated } from "@pi/shared-types"
import type { KnowledgeStore } from "./store.ts"

/** 宿主对 SubApp/其他读取方暴露的统一知识视图；所有来源、Wiki、文档的拼装都留在宿主侧。 */
export async function readKnowledgeDocument(
  store: KnowledgeStore,
  input: { kind: "source" | "wiki" | "document"; id: string; hash?: string },
): Promise<KnowledgeDocument> {
  if (input.kind === "source") {
    const { source, content, hash } = await store.readSource(input.id, input.hash)
    return {
      kind: input.kind,
      id: input.id,
      title: source.title,
      content,
      sourcePath: source.path,
      hash,
      updatedAt: source.updatedAt,
      stale: source.removed || source.hash !== hash,
      citations: [],
    }
  }
  if (input.kind === "document") {
    const [document, links] = await Promise.all([store.document(input.id), store.related("document", input.id)])
    return { kind: input.kind, ...document, stale: false, citations: [], related: links.related, relatedTruncated: links.truncated }
  }
  const page = await store.page(input.id)
  const citations = await Promise.all(page.citations.map(async citation => {
    try {
      const source = await store.source(citation.sourceId)
      return { ...citation, title: source.title, path: source.path }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error
      return { ...citation, title: "来源已缺失", path: "" }
    }
  }))
  const links: { related: KnowledgeRelated[]; truncated: boolean } = await store.related("wiki", input.id)
  return {
    kind: input.kind,
    id: input.id,
    title: page.title,
    content: page.content,
    updatedAt: page.updatedAt,
    stale: await store.isStale(page.citations),
    citations,
    related: links.related,
    relatedTruncated: links.truncated,
  }
}
