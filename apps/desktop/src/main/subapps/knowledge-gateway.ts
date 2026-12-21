import { readKnowledgeDocument, type KnowledgeStore } from "@pi/ext-kb"
import type { SubappKnowledgeClient } from "@pi/shared-types"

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
  return {
    list: async (offset = 0, signal) => await store.list(offset, signal),
    cards: async offset => await store.cards(offset),
    search: async (query, signal) => await store.search(query, signal),
    read: async input => await readKnowledgeDocument(store, input),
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
