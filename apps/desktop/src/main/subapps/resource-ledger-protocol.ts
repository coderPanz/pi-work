import type { SubappJobResource } from "./job-resource-governor.ts"

export type ResourceUsage = Record<SubappJobResource, number>
export type ResourceJobRow = ResourceUsage & { installationId: string }
export type ResourceJobKey = { jobId: string; occurrenceId: string; installationId: string }
export type ResourceLimits = { installation?: number; job?: number }

export const resourceLedgerMethods = ["charge", "usage", "jobUsage", "jobKeys", "releaseJob", "removeInstallation", "close"] as const
export type ResourceLedgerMethod = (typeof resourceLedgerMethods)[number]

export type ResourceWorkerRequest =
  | { id: string; type: "call"; method: ResourceLedgerMethod; args: unknown[]; limits?: ResourceLimits }
  | { id: string; type: "shutdown" }

export type ResourceWorkerResponse =
  | { id: string; ok: true; value?: unknown }
  | { id: string; ok: false; error: { name: string; message: string } }
