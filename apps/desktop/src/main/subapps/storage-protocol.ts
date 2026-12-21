import type { StorageBrokerQuotas } from "./storage-policy.ts"

/** StorageBroker 的公开方法集合；utility worker 只允许调用这些方法。 */
export const storageBrokerMethods = [
  "configureModels", "getKv", "setKv", "deleteKv", "getRecord", "putRecord",
  "batchRecords", "conditionalBatchRecords", "transactionRecords", "transactionRecordsAndEmit",
  "transactionAndPublish", "pendingAppEvents", "acknowledgeAppEvent", "hasPendingAppEvent",
  "transactionStorage", "transactionStorageAndEmit", "storageRevision",
  "transactionStorageAtRevision", "transactionStorageAtRevisionAndEmit", "queryStorageAtRevision",
  "pendingEvents", "markEventDelivered", "hasPendingEvent", "listRecords", "queryRecords",
  "putBlob", "getBlob", "deleteBlob",
] as const
export type StorageBrokerMethod = (typeof storageBrokerMethods)[number]

export type StorageWorkerRequest =
  | { id: string; type: "open"; dataRoot: string; installationId: string; quotas?: Partial<StorageBrokerQuotas> }
  | { id: string; type: "call"; installationId: string; method: StorageBrokerMethod; args: unknown[] }
  | { id: string; type: "close-installation"; installationId: string }
  | { id: string; type: "delete-installation-data"; dataRoot: string; installationId: string }
  | { id: string; type: "shutdown" }

export type StorageWorkerRequestInput = StorageWorkerRequest extends infer R ? R extends { id: string } ? Omit<R, "id"> : never : never
export type StorageWorkerResponse = { id: string; ok: true; value?: unknown } | { id: string; ok: false; error: { name: string; message: string } }
