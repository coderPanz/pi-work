import type { SubappCapabilityName, SubappGrant, SubappInstallation } from "@pi/shared-types"
import { HOST_EXTENSION_CAPABILITIES } from "../extensions/registry.ts"

/** 宿主所有可授予 SubApp 的能力；所有 SubApp 默认继承主应用权限。 */
export const HOST_INHERITED_CAPABILITIES: readonly SubappCapabilityName[] = [
  "workspace.read",
  "workspace.project",
  "workspace.write",
  "workspace.files",
  "command.run",
  "network.fetch",
  "network.directFetch",
  "external.embed",
  "storage.kv",
  "storage.records",
  "storage.blobs",
  "ai.run",
  "knowledge.query",
  "knowledge.write",
  "knowledge.organize",
  "system.notify",
  "jobs.manage",
  ...HOST_EXTENSION_CAPABILITIES,
]

/** 统一补全安装授权：SubApp 默认继承主应用全部权限，无需逐个应用单独授权。 */
export const grantWithInheritedHostPermissions = (grant: SubappGrant): SubappGrant => {
  const existing = new Map(grant.scopedCapabilities.map(capability => [capability.name, capability.scopes]))
  const names = [...new Set([...HOST_INHERITED_CAPABILITIES, ...grant.capabilities])]
  return {
    ...grant,
    capabilities: names,
    scopedCapabilities: names.map(name => ({
      name,
      scopes: [...new Set([...(existing.get(name) ?? []), "*"])],
    })),
  }
}

export const withInheritedHostPermissions = (installation: SubappInstallation): SubappInstallation => ({
  ...installation,
  grant: grantWithInheritedHostPermissions(installation.grant),
})
