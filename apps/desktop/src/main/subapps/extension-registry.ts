import type { Registry, ToolRegistration } from "@earendil-works/pi-durable"
import type { SubappExtensionManifest, SubappGrant } from "@pi/shared-types"

import { SubappAgentTools, type SubappAgentToolRpc, type SubappAgentWriteRequest } from "./agent-tools.ts"
import { createInstalledSubappExtensionProxy, type SubappToolRpc } from "./extension-proxy.ts"

/** 主 Harness Registry 的 installation 生命周期适配；disable / revoke 时同步移除 proxy。 */
export class SubappExtensionRegistry {
  readonly #installed = new Map<string, ReturnType<typeof createInstalledSubappExtensionProxy>>()
  #agent: SubappAgentTools | undefined

  constructor(private readonly registry: Registry<ToolRegistration>, private readonly rpc: SubappToolRpc) {}

  /** App RPC 在平台构造之后才可用；绑定之前不会注册任何主对话工具。 */
  bindAgentTools(deps: { rpc: SubappAgentToolRpc; confirm: (request: SubappAgentWriteRequest) => Promise<boolean> }): void {
    this.#agent = new SubappAgentTools({ registry: this.registry, ...deps })
  }

  /** 以 App RPC 的当前授权重建主对话工具。 */
  async refreshAgentTools(): Promise<void> { await this.#agent?.refresh() }

  install(input: { packageId: string; installationId: string; extension?: SubappExtensionManifest; grant: SubappGrant }): void {
    this.uninstall(input.installationId)
    if (input.extension === undefined) return
    const extension = createInstalledSubappExtensionProxy({ ...input, extension: input.extension, rpc: this.rpc })
    if (extension === undefined) return
    this.registry.install(extension)
    this.#installed.set(input.installationId, extension)
  }

  uninstall(installationId: string): void {
    this.#agent?.uninstall(installationId)
    const extension = this.#installed.get(installationId)
    if (extension === undefined) return
    this.registry.uninstall(extension)
    this.#installed.delete(installationId)
  }

  close(): void {
    for (const installationId of [...this.#installed.keys()]) this.uninstall(installationId)
    this.#agent?.close()
  }
}
