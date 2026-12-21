import { RESOURCE_LIMITS } from "@pi/shared-types"

export interface StorageBrokerQuotas {
  maxKvBytesPerScope: number
  maxRecordsPerScope: number
  maxRecordBytesPerScope: number
  maxBlobBytesPerScope: number
}

export class StorageDeniedError extends Error {
  readonly code = "storage_denied"
  constructor(message: string) {
    super(message)
    this.name = "StorageDeniedError"
  }
}

export class StorageQuotaError extends Error {
  readonly code = "storage_quota_exceeded"
  constructor(message: string) {
    super(message)
    this.name = "StorageQuotaError"
  }
}

export const defaultQuotas: StorageBrokerQuotas = {
  maxKvBytesPerScope: RESOURCE_LIMITS.storage.kvBytesPerScope,
  maxRecordsPerScope: RESOURCE_LIMITS.storage.recordsPerScope,
  maxRecordBytesPerScope: RESOURCE_LIMITS.storage.recordBytesPerScope,
  maxBlobBytesPerScope: RESOURCE_LIMITS.storage.blobBytesPerScope,
}

