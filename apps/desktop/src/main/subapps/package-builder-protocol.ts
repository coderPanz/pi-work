import type { SubappInstallCandidate, SubappPackageManifest, SubappPackageSignature } from "@pi/shared-types"

export type PackageTrustConfig = { requireSignature: boolean; publishers: readonly { keyId: string; publicKeyPem: string; origin?: "local" | "publisher" }[] }
export type PackageBuilderMethod = "buildAndPublish" | "inspect" | "inspectRuntime"

export type PackageBuilderRpcMessage =
  | { kind: "call"; id: string; method: string; args: unknown[] }
  | { kind: "response"; id: string; ok: true; value?: unknown }
  | { kind: "response"; id: string; ok: false; error: { name: string; message: string; stage?: string } }

export type PackageBuilderCallInput = {
  method: PackageBuilderMethod
  manifest?: SubappPackageManifest
  source: string
  options: { sourceBoundary?: string }
  trust: PackageTrustConfig
  sign: boolean
}

export type PackageBuilderCallResult =
  | { kind: "buildAndPublish"; packageHash: string; directory: string; trust: SubappInstallCandidate["trust"]; manifest: SubappPackageManifest }
  | { kind: "inspect"; manifest: SubappPackageManifest }
  | { kind: "inspectRuntime"; value: unknown }

export type PackageBuilderSignResult = SubappPackageSignature
