export class SubappResourceQuotaError extends Error {
  readonly code = "resource_quota_exceeded"
  constructor(message: string) {
    super(message)
    this.name = "SubappResourceQuotaError"
  }
}
