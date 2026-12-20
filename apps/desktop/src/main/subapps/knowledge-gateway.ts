import type { KnowledgeStore } from "@pi/ext-kb"
import type { KnowledgeDocument, SubappKnowledgeClient, SubappKnowledgeReadInput } from "@pi/shared-types"

import type { KnowledgeOrganizer } from "../knowledge-organizer.ts"

export interface SubappKnowledgeGateway extends Omit<SubappKnowledgeClient, "list" | "search"> {
  list(offset?: number, signal?: AbortSignal): Promise<Awaited<ReturnType<KnowledgeStore["list"]>>>
  search(query: string, signal?: AbortSignal): Promise<Awaited<ReturnType<KnowledgeStore["search"]>>>
}

/** The SubApp SDK and Agent extension share the same store and organizer instance. */
export function createSubappKnowledgeGateway(
  store: KnowledgeStore,
  organizer: KnowledgeOrganizer,
  log: (line: string, detail?: Record<string, unknown>) => void,
): SubappKnowledgeGateway {
  const read = async ({ kind, id, hash }: SubappKnowledgeReadInput): Promise<KnowledgeDocument> => {
    if (kind === "source") {
      const { source, content, hash: version } = await store.readSource(id, hash)
      return {
        kind,
        id,
        title: source.title,
        content,
        sourcePath: source.path,
        hash: version,
        updatedAt: source.updatedAt,
        stale: source.removed || source.hash !== version,
        citations: [],
      }
    }
    if (kind === "document") {
      const [document, links] = await Promise.all([store.document(id), store.related("document", id)])
      return { kind, ...document, stale: false, citations: [], related: links.related, relatedTruncated: links.truncated }
    }
    const page = await store.page(id)
    const citations = await Promise.all(page.citations.map(async citation => {
      try {
        const source = await store.source(citation.sourceId)
        return { ...citation, title: source.title, path: source.path }
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error
        return { ...citation, title: "来源已缺失", path: "" }
      }
    }))
    const links = await store.related("wiki", id)
    return {
      kind,
      id,
      title: page.title,
      content: page.content,
      updatedAt: page.updatedAt,
      stale: await store.isStale(page.citations),
      citations,
      related: links.related,
      relatedTruncated: links.truncated,
    }
  }

  return {
    list: async (offset = 0, signal) => await store.list(offset, signal),
    cards: async offset => await store.cards(offset),
    search: async (query, signal) => await store.search(query, signal),
    read,
    saveDocument: async input => {
      const document = await store.saveDocument(input)
      await organizer.documentSaved(document.id).catch(error => log("knowledge enqueue failed", { error: String(error) }))
      return { kind: "document", ...document, stale: false, citations: [] }
    },
    deleteDocument: async (id, revision) => {
      await store.deleteDocument(id, revision)
      await organizer.documentDeleted(id).catch(error => log("knowledge cleanup failed", { error: String(error) }))
    },
    folders: async () => ({ folders: await store.folders() }),
    createFolder: async name => await store.createFolder(name),
    saveImage: async image => await store.saveImage(image),
    readImage: async imagePath => await store.readImage(imagePath),
    organizer: {
      list: async () => await organizer.list(),
      enable: async enabled => await organizer.setEnabled(enabled),
      onDemand: async enabled => await organizer.setOnDemand(enabled),
      configure: async (modelId, dailyTokenLimit) => await organizer.configure(modelId, dailyTokenLimit),
      enqueue: async id => await organizer.enqueue(id),
      apply: async id => await organizer.apply(id),
      dismiss: async id => await organizer.dismiss(id),
    },
  }
}
